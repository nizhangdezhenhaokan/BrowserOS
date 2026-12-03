import { PaginationLimitSchema } from '@browseros/harness-protocol/app/common'
import type { SqliteStorage, SqliteStorageOptions } from './api'
import {
  captureSqliteScope,
  resolveSqliteAccessScope,
  sqliteIdentity,
} from './sqlite/access-scope'
import {
  openSqliteConnection,
  type SqliteConnection,
} from './sqlite/connection'
import {
  checkPendingCapacity,
  createConnectionLease,
} from './sqlite/connection-lease'
import {
  acquireSqliteHostOwnership,
  type SqliteHostOwnership,
} from './sqlite/host-ownership'
import { migrateSqliteStorage } from './sqlite/migrate'
import { rebuildSqliteItemProjections } from './sqlite/projection-rebuild'
import { captureSqliteCheckpointProjector } from './sqlite/repositories/checkpoint-repository'
import { selectSqliteJob } from './sqlite/repositories/job-repository'
import { scanSqliteStartupTurns } from './sqlite/repositories/turn-repository'
import {
  selectSqliteWorkflowContinuation,
  selectSqliteWorkflowToolNode,
} from './sqlite/repositories/workflow-repository'
import { createSqliteRepositoryViews } from './sqlite/repository-views'
import { createSqliteUnitOfWork } from './sqlite/unit-of-work'
import { createSqliteCommitValidator } from './sqlite/validate-commit'

/** 启动时固定可信方法和原接收者，逐次调用时仍重新解析授权。 */
function bindMethod<A extends unknown[], R>(
  method: (...args: A) => R,
  receiver: object,
  name: string,
): (...args: A) => R {
  if (typeof method !== 'function')
    throw new TypeError(`SQLite 配置 ${name} 必须为函数`)
  return method.bind(receiver)
}

/** 仅在尚未发布或租约已排空时调用。释放资格失败也要尝试关闭连接。 */
function releaseConnection(
  connection: SqliteConnection,
  host?: SqliteHostOwnership,
): void {
  const errors: unknown[] = []
  try {
    if (connection.db.inTransaction) connection.db.query('ROLLBACK').run()
    host?.release()
  } catch (error) {
    errors.push(error)
  }
  try {
    connection.close()
  } catch (error) {
    errors.push(error)
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'SQLite 资源收尾失败')
}

/** boot 完成迁移和 Host 授予后取得 owner，只将 persistence 交给 Core。 */
export async function createSqliteStorage(
  options: SqliteStorageOptions,
): Promise<SqliteStorage> {
  const { projector: source, limits: capacity, verifyPreviousHost } = options
  const hostEpoch = sqliteIdentity(options.hostEpoch)
  const rebuildScopes =
    options.rebuildItemProjections?.map(captureSqliteScope) ?? []
  const verify =
    verifyPreviousHost === undefined
      ? undefined
      : bindMethod(verifyPreviousHost, options, 'verifyPreviousHost')
  const resolveAccess = bindMethod(
    options.resolveAccess,
    options,
    'resolveAccess',
  )
  const projector = {
    ...captureSqliteCheckpointProjector(source),
    projectItemEvent: bindMethod(
      source.projectItemEvent,
      source,
      'projectItemEvent',
    ),
  }
  const limits = {
    maxPendingOperations: checkPendingCapacity(capacity.maxPendingOperations),
    maxEventsPerWrite: PaginationLimitSchema.parse(capacity.maxEventsPerWrite),
    maxPageSize: PaginationLimitSchema.parse(capacity.maxPageSize),
  }
  const views = createSqliteRepositoryViews(
    {
      projector,
      limits,
      now: bindMethod(options.now, options, 'now'),
      nextEventId: bindMethod(options.nextEventId, options, 'nextEventId'),
    },
    createSqliteCommitValidator,
  )

  const connection = await openSqliteConnection(options, 'after-ownership')
  let host: SqliteHostOwnership | undefined
  try {
    migrateSqliteStorage(connection)
    const ownership = await acquireSqliteHostOwnership(
      connection,
      hostEpoch,
      verify,
    )
    host = ownership
    connection.applyJournalMode()
    if (rebuildScopes.length) {
      const scopes = []
      for (const request of rebuildScopes) {
        if (request.access !== 'write' || request.hostEpoch !== hostEpoch)
          throw new Error('投影恢复需要当前 Host 的写范围')
        scopes.push(await resolveSqliteAccessScope(resolveAccess, request))
      }
      // 发布连接前持有同一写锁；任何范围失败时外层收尾回滚整批。
      ownership.beginWrite(connection.db, { access: 'write', hostEpoch })
      for (const scope of scopes)
        rebuildSqliteItemProjections(
          connection.db,
          scope,
          projector,
          limits.maxPageSize,
        )
      connection.db.query('COMMIT').run()
    }
    const lease = createConnectionLease(connection, limits.maxPendingOperations)
    const persistence = createSqliteUnitOfWork({
      lease,
      hostOwnership: host,
      resolveAccess,
      ...views,
    })
    let closing: Promise<void> | undefined
    const owner = Object.freeze<SqliteStorage['owner']>({
      selectWorkflowContinuation: (after) =>
        lease.run((db) => selectSqliteWorkflowContinuation(db, after)),
      selectWorkflowToolNode: (after) =>
        lease.run((db) => selectSqliteWorkflowToolNode(db, after)),
      selectJob: (now, includeQueued, after) =>
        lease.run((db) => selectSqliteJob(db, now, includeQueued, after)),
      async scanStartupTurns({ after, limit }, options) {
        const pageSize = Math.min(
          PaginationLimitSchema.parse(limit),
          limits.maxPageSize,
        )
        const cursor = after && {
          profileId: after.profileId,
          threadId: after.threadId,
        }
        const signal = options?.signal
        return lease.run(
          (db) => {
            // 短事务内核对本次 Host 授予与定位页，释放后才交给 Boot 解析授权。
            ownership.beginWrite(db, { access: 'write', hostEpoch })
            try {
              return scanSqliteStartupTurns(db, cursor, pageSize)
            } finally {
              db.query('ROLLBACK').run()
            }
          },
          signal ? { signal } : undefined,
        )
      },
      close() {
        // 同步停止接纳；并发调用共享排空、释放和关闭的同一结果。
        closing ??= lease
          .stopAndDrain()
          .then(() => releaseConnection(connection, host))
        return closing
      },
    })
    return Object.freeze({ persistence, owner })
  } catch (error) {
    try {
      releaseConnection(connection, host)
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'SQLite 工厂启动失败且资源收尾失败',
      )
    }
    throw error
  }
}
