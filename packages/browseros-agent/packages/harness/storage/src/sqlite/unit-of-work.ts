import type {
  HarnessPersistence,
  PersistenceDecision,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import type { StorageAccessResolver } from '../api'
import {
  captureSqliteScope,
  resolveSqliteAccessScope,
  type SqliteAccessScope,
} from './access-scope'
import type { LeasedDatabase, SqliteConnectionLease } from './connection-lease'
import type { SqliteHostOwnership } from './host-ownership'
import {
  type SqliteTransactionContext,
  withSqliteTransactionContext,
} from './transaction-context'

type CreateView<T> = (
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
) => T

interface SqliteWriteView {
  readonly transaction: PersistenceTransaction
  /** 排空后直接用同一连接核对暂存记录，返回本次实际追加的事实。 */
  readonly validateCommit: () => Extract<
    PersistenceWriteResult<unknown>,
    { status: 'committed' }
  >['events']
}

/** 仓储方法用 context.run 包住完整操作，并在其同步部分完成 SQLite 访问。 */
interface SqliteUnitOfWorkDependencies {
  readonly lease: Pick<SqliteConnectionLease, 'run'>
  readonly resolveAccess: StorageAccessResolver
  readonly hostOwnership: Pick<SqliteHostOwnership, 'beginWrite'>
  readonly createReadView: CreateView<PersistenceReadView>
  readonly createWriteView: CreateView<SqliteWriteView>
}

function assertInTransaction(db: LeasedDatabase): void {
  if (!db.inTransaction) throw new Error('SQLite 事务已提前结束')
}

function rollback(db: LeasedDatabase): void {
  if (!db.inTransaction) return
  db.query('ROLLBACK').run()
  if (db.inTransaction) throw new Error('SQLite 未确认事务已回滚')
}

/** 避免上一个 SQL 错误已自动回滚时，后续操作以自动提交模式执行。 */
function guardOperations(
  db: LeasedDatabase,
  context: SqliteTransactionContext,
  signal: AbortSignal | undefined,
): SqliteTransactionContext {
  return {
    run: (operation) =>
      context.run(() => {
        signal?.throwIfAborted()
        assertInTransaction(db)
        return operation()
      }),
  }
}

/** 捕获显式决定，不执行 getter，也不读取业务值的内部字段。 */
function captureDecision<T>(
  decision: PersistenceDecision<T>,
): PersistenceDecision<T> {
  const action = Object.getOwnPropertyDescriptor(decision, 'action')
  const value = Object.getOwnPropertyDescriptor(decision, 'value')
  if (
    (action?.value !== 'commit' && action?.value !== 'rollback') ||
    !value ||
    !Object.hasOwn(value, 'value')
  )
    throw new TypeError('SQLite 写回调必须返回明确的事务决定')
  return { action: action.value, value: value.value }
}

/** 在共享租约内实现 Core 端口，数据库和事务收尾能力由 Storage 保管。 */
export function createSqliteUnitOfWork({
  lease,
  resolveAccess,
  hostOwnership,
  createReadView,
  createWriteView,
}: SqliteUnitOfWorkDependencies): HarnessPersistence {
  const read: HarnessPersistence['read'] = async (input, work, options) => {
    const request = captureSqliteScope(input)
    const signal = options?.signal
    const operation = signal === undefined ? undefined : { signal }
    return lease.run(async (db) => {
      const scope = await resolveSqliteAccessScope(
        resolveAccess,
        request,
        operation,
      )
      signal?.throwIfAborted()
      // DEFERRED 提供稳定快照，query_only 同时阻止只读仓储中误放的 DML。
      try {
        db.query('PRAGMA query_only = ON').run()
        db.query('BEGIN DEFERRED').run()
        const value = await withSqliteTransactionContext((context) =>
          work(createReadView(db, scope, guardOperations(db, context, signal))),
        )
        assertInTransaction(db)
        signal?.throwIfAborted()
        return value
      } finally {
        try {
          rollback(db)
        } finally {
          db.query('PRAGMA query_only = OFF').run()
        }
      }
    }, operation)
  }

  async function write<T>(
    input: Extract<PersistenceScope, { access: 'write' }>,
    work: (
      transaction: PersistenceTransaction,
    ) => Promise<PersistenceDecision<T>>,
    options?: PersistenceOperationOptions,
  ): Promise<PersistenceWriteResult<T>> {
    let commitAttempted = false
    try {
      const request = captureSqliteScope(input)
      if (request.access !== 'write')
        throw new Error('SQLite 写事务需要写入范围')
      const signal = options?.signal
      const operation = signal === undefined ? undefined : { signal }
      return await lease.run<PersistenceWriteResult<T>>(async (db) => {
        const scope = await resolveSqliteAccessScope(
          resolveAccess,
          request,
          operation,
        )
        signal?.throwIfAborted()
        try {
          hostOwnership.beginWrite(db, scope.scope)
          assertInTransaction(db)
          let validateCommit!: SqliteWriteView['validateCommit']
          const returned = await withSqliteTransactionContext((context) => {
            const view = createWriteView(
              db,
              scope,
              guardOperations(db, context, signal),
            )
            validateCommit = () => view.validateCommit()
            return work(view.transaction)
          })
          const { action, value } = captureDecision(returned)
          assertInTransaction(db)
          if (action === 'rollback') {
            rollback(db)
            return { status: 'rolled-back', value, events: [] }
          }

          signal?.throwIfAborted()
          const events = Object.freeze([...validateCommit()])
          assertInTransaction(db)
          signal?.throwIfAborted()
          // 成功结果在 COMMIT 前物化。收到 SQLite 确认后直接返回。
          const result = { status: 'committed', value, events } as const
          commitAttempted = true
          db.query('COMMIT').run()
          if (db.inTransaction) throw new Error('SQLite 未确认事务已提交')
          return result
        } catch (cause) {
          // 提交报错且已退出事务时，连接状态无法区分已提交与自动回滚。
          const lostCommitConfirmation = commitAttempted && !db.inTransaction
          try {
            rollback(db)
          } catch (cleanupError) {
            return {
              status: 'indeterminate',
              cause: new AggregateError(
                [cause, cleanupError],
                'SQLite 写事务失败且回滚未获确认',
              ),
            }
          }
          return lostCommitConfirmation
            ? { status: 'indeterminate', cause }
            : { status: 'failed', cause }
        }
      }, operation)
    } catch (cause) {
      return commitAttempted
        ? { status: 'indeterminate', cause }
        : { status: 'failed', cause }
    }
  }

  return Object.freeze({ read, write })
}
