import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type { VerifyPreviousSqliteHost } from '../api'
import type { SqliteConnection } from './connection'

export type { VerifyPreviousSqliteHost } from '../api'

type HostEpoch = PersistenceScope['hostEpoch']
type HostDatabase = Pick<SqliteConnection['db'], 'inTransaction' | 'query'>

/** 同一物理连接的写入资格，仅由 Storage 的装配和事务入口持有。 */
export interface SqliteHostOwnership {
  /** 取得写锁后核对持久 owner。成功后事务保持打开，由调用方提交或回滚。 */
  readonly beginWrite: (
    db: HostDatabase,
    scope: Pick<PersistenceScope, 'access' | 'hostEpoch'>,
  ) => void
  /** owner 在排空后调用，仅释放本次授予，返回是否实际释放。 */
  readonly release: () => boolean
}

interface OwnerRow {
  readonly generation: bigint
  readonly host_epoch: HostEpoch | null
}

function readOwner(db: HostDatabase): OwnerRow {
  const row = db
    .query<OwnerRow, []>(
      'SELECT generation, host_epoch FROM main.harness_host_ownership WHERE singleton = 1',
    )
    .get()
  if (row === null) throw new Error('SQLite 缺少 Host 写入资格记录')
  return row
}

function requireIdle(db: HostDatabase): void {
  if (db.inTransaction) throw new Error('SQLite Host 操作需要空闲连接')
}

function rollbackAndThrow(db: HostDatabase, cause: unknown): never {
  if (db.inTransaction) {
    try {
      db.query('ROLLBACK').run()
    } catch (rollbackError) {
      throw new AggregateError(
        [cause, rollbackError],
        'SQLite Host 操作失败且回滚失败',
      )
    }
  }
  throw cause
}

/** 更改资格在独立写事务中完成，确认提交后才交出句柄或报告释放。 */
function changeOwner<T>(db: HostDatabase, change: () => T): T {
  requireIdle(db)
  db.query('BEGIN IMMEDIATE').run()
  try {
    const result = change()
    db.query('COMMIT').run()
    return result
  } catch (cause) {
    rollbackAndThrow(db, cause)
  }
}

/**
 * 仅可信 boot 在迁移后且发布连接前调用。
 * 已有 owner 时，等待外部隔离证明，再比较原 owner 和代次。等待期间不持有写锁。
 */
export async function acquireSqliteHostOwnership(
  { db }: Pick<SqliteConnection, 'db'>,
  hostEpoch: HostEpoch,
  verifyPreviousHost?: VerifyPreviousSqliteHost,
): Promise<SqliteHostOwnership> {
  if (
    typeof hostEpoch !== 'string' ||
    hostEpoch.length === 0 ||
    hostEpoch.includes('\0') ||
    /[\uD800-\uDFFF]/u.test(hostEpoch)
  )
    throw new TypeError('SQLite Host 标识必须可精确绑定且非空')
  requireIdle(db)
  const previous = readOwner(db)
  if (previous.host_epoch !== null) {
    if (!verifyPreviousHost) throw new Error('SQLite 已有 Host 持有写入资格')
    const verified = await verifyPreviousHost(
      Object.freeze({
        hostEpoch: previous.host_epoch,
        generation: previous.generation,
      }),
    )
    if (verified !== true) throw new Error('旧 Host 隔离未获可信确认')
  }

  const generation = changeOwner(db, () => {
    const result = db
      .query(`
        UPDATE main.harness_host_ownership
        SET generation = generation + 1, host_epoch = ?
        WHERE singleton = 1 AND generation = ? AND host_epoch IS ?
      `)
      .run(hostEpoch, previous.generation, previous.host_epoch)
    if (result.changes !== 1) throw new Error('SQLite Host 写入资格已变化')
    // 成功交接的同一事务关闭旧独立调用，原占用及其版本上的效果证据保持可查。
    db.query(`UPDATE harness_tool_invocations SET
      recovered_revision = json_extract(snapshot_json,'$.revision'),
      snapshot_json = json_set(snapshot_json,
        '$.revision', lower(hex(randomblob(16))),
        '$.updatedAt', max(json_extract(snapshot_json,'$.updatedAt'), CAST(unixepoch('subsec') * 1000 AS INTEGER)),
        '$.status', CASE dispatch_claimed WHEN 1 THEN 'indeterminate' ELSE 'cancelled' END,
        '$.dispatch', CASE WHEN dispatch_claimed = 0 THEN 'not-dispatched'
          WHEN json_extract(snapshot_json,'$.status') = 'dispatched' THEN 'dispatched' ELSE 'unknown' END,
        '$.output', NULL,
        '$.error', json_object('code','host-interrupted','message','原 Host 已退出'))
      WHERE source = 'external-mcp'
        AND json_extract(snapshot_json,'$.status') IN ('prepared','authorized','dispatched')`).run()
    return previous.generation + 1n
  })

  return Object.freeze({
    beginWrite(
      writeDb: HostDatabase,
      scope: Pick<PersistenceScope, 'access' | 'hostEpoch'>,
    ) {
      if (writeDb !== db) throw new Error('SQLite 写入资格与连接不匹配')
      if (scope.access !== 'write' || scope.hostEpoch !== hostEpoch)
        throw new Error('SQLite 写入范围与当前 Host 不匹配')

      requireIdle(db)
      // 先取得写锁，再检查本次授予，避免读快照与实际开始写入之间发生交接。
      db.query('BEGIN IMMEDIATE').run()
      try {
        const current = readOwner(db)
        if (
          current.generation !== generation ||
          current.host_epoch !== hostEpoch
        )
          throw new Error('SQLite Host 写入资格已失效')
      } catch (cause) {
        rollbackAndThrow(db, cause)
      }
    },
    release() {
      return changeOwner(db, () => {
        const result = db
          .query(`
            UPDATE main.harness_host_ownership SET host_epoch = NULL
            WHERE singleton = 1 AND generation = ? AND host_epoch = ?
          `)
          .run(generation, hostEpoch)
        return result.changes === 1
      })
    },
  })
}
