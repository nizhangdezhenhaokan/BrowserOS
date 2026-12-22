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

type CommitEvents = Extract<
  PersistenceWriteResult<unknown>,
  { status: 'committed' }
>

type CreateView<T> = (
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
) => T

type WatchBackground = NonNullable<HarnessPersistence['watchBackgroundCommits']>
type NotifyBackground = Parameters<WatchBackground>[1]
interface SqliteWriteView {
  readonly backgroundChanges?: readonly Parameters<NotifyBackground>[0][]
  readonly transaction: PersistenceTransaction
  /** 排空后直接用同一连接核对暂存记录，返回本次实际追加的事实。 */
  readonly validateCommit: (observing?: boolean) => CommitEvents['events']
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
  const check = Object.getOwnPropertyDescriptor(decision, 'checkCommit')
  if (
    (action?.value !== 'commit' && action?.value !== 'rollback') ||
    !value ||
    !Object.hasOwn(value, 'value') ||
    (check && (action.value !== 'commit' || typeof check.value !== 'function'))
  )
    throw new TypeError('SQLite 写回调必须返回明确的事务决定')
  return {
    action: action.value,
    value: value.value,
    ...(check && { checkCommit: check.value }),
  }
}

/** 只捕获取得租约前就已确定的调度和取消信息。 */
function captureOperation(options: PersistenceOperationOptions | undefined) {
  const signal = options?.signal
  if (options?.priority === 'control')
    return { priority: 'control' as const, ...(signal && { signal }) }
  return signal ? { signal } : undefined
}

/** 在共享租约内实现 Core 端口，数据库和事务收尾能力由 Storage 保管。 */
export function createSqliteUnitOfWork({
  lease,
  resolveAccess,
  hostOwnership,
  createReadView,
  createWriteView,
}: SqliteUnitOfWorkDependencies): HarnessPersistence {
  const taskObservers = new Map<string, Set<NotifyBackground>>()
  const watchBackgroundCommits: WatchBackground = (
    { profileId, subjectId },
    notify,
  ) => {
    const key = threadKey(profileId, subjectId)
    const group = taskObservers.get(key) ?? new Set<NotifyBackground>()
    const wake: NotifyBackground = (target) => notify(target)
    group.add(wake)
    taskObservers.set(key, group)
    return () => {
      if (group.delete(wake) && !group.size) taskObservers.delete(key)
    }
  }
  const watchers = new Map<string, Set<() => void>>()
  const threadKey = (profileId: string, threadId: string) =>
    JSON.stringify([profileId, threadId])

  const watchThreadCommits: NonNullable<
    HarnessPersistence['watchThreadCommits']
  > = (profileId, threadId, wake) => {
    const key = threadKey(profileId, threadId)
    const group = watchers.get(key) ?? new Set<() => void>()
    const notify = () => wake()
    watchers.set(key, group)
    group.add(notify)
    return () => {
      if (group.delete(notify) && group.size === 0) watchers.delete(key)
    }
  }

  type NotifyDirectory = Parameters<
    NonNullable<HarnessPersistence['watchThreadDirectoryCommits']>
  >[1]
  const directories = new Map<string, Set<NotifyDirectory>>()
  const watchThreadDirectoryCommits: NonNullable<
    HarnessPersistence['watchThreadDirectoryCommits']
  > = (profileId, wake) => {
    const group = directories.get(profileId) ?? new Set<NotifyDirectory>()
    const notify: NotifyDirectory = (id, seq) => wake(id, seq)
    directories.set(profileId, group)
    group.add(notify)
    return () => {
      if (group.delete(notify) && !group.size) directories.delete(profileId)
    }
  }

  /** 信号只提示读取，监听失败不能改变提交结果。 */
  function wakeThreads(events: CommitEvents['events']) {
    if (!watchers.size && !directories.size) return
    // 同批每条线程内有序。只交接末尾水位，不让回调获得原始事件或跨线程比较 seq。
    const last = new Map<string, CommitEvents['events'][number]>()
    for (const event of events)
      last.set(threadKey(event.profileId, event.threadId), event)
    for (const [key, { profileId, threadId, seq }] of last) {
      for (const notify of [...(watchers.get(key) ?? [])]) {
        try {
          notify()
        } catch {
          // 订阅读取仍须从最后应用的游标重新校验。
        }
      }
      for (const notify of [...(directories.get(profileId) ?? [])]) {
        try {
          notify(threadId, seq)
        } catch {
          // 观察者互不影响，不改变 COMMIT 结果。
        }
      }
    }
  }

  const read: HarnessPersistence['read'] = async (input, work, options) => {
    const request = captureSqliteScope(input)
    const operation = captureOperation(options)
    const signal = operation?.signal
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
      const operation = captureOperation(options)
      const signal = operation?.signal
      let events: CommitEvents['events'] = []
      let tasks: SqliteWriteView['backgroundChanges']
      function wakeCommitted() {
        wakeThreads(events)
        if (!tasks?.length || !taskObservers.size) return
        const { profileId, subjectId } = request.principal
        const observers = taskObservers.get(threadKey(profileId, subjectId))
        if (!observers) return
        for (const target of tasks)
          for (const notify of [...observers]) {
            try {
              notify(Object.freeze(target))
            } catch {
              /* 失效提示不能回滚持久提交。 */
            }
          }
      }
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
            tasks = view.backgroundChanges
            validateCommit = (observing) => view.validateCommit(observing)
            return work(view.transaction)
          })
          const { action, value, checkCommit } = captureDecision(returned)
          assertInTransaction(db)
          if (action === 'rollback') {
            rollback(db)
            return { status: 'rolled-back', value, events: [] }
          }

          signal?.throwIfAborted()
          events = Object.freeze([
            ...validateCommit(
              taskObservers.has(
                threadKey(
                  request.principal.profileId,
                  request.principal.subjectId,
                ),
              ),
            ),
          ])
          assertInTransaction(db)
          const rejected = checkCommit?.()
          if (rejected !== undefined) {
            const value = Object.getOwnPropertyDescriptor(rejected, 'value')
            if (!value || !Object.hasOwn(value, 'value'))
              throw new TypeError('SQLite 提交复核必须同步返回回滚值')
            rollback(db)
            return { status: 'rolled-back', value: value.value, events: [] }
          }
          signal?.throwIfAborted()
          // 成功结果在 COMMIT 前物化。收到 SQLite 确认后直接返回。
          const result = { status: 'committed', value, events } as const
          commitAttempted = true
          db.query('COMMIT').run()
          if (db.inTransaction) throw new Error('SQLite 未确认事务已提交')
          wakeCommitted()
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
          if (lostCommitConfirmation) wakeCommitted()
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

  return Object.freeze({
    read,
    write,
    watchBackgroundCommits,
    watchThreadCommits,
    watchThreadDirectoryCommits,
  })
}
