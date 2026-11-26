import { isPromise } from 'node:util/types'

/** 同步钩子误返 Promise 时立即拒绝本次操作，同时接住稍后到达的拒绝。 */
export function requireSqliteSync<T>(value: T, message: string): T {
  if (isPromise(value)) {
    void Promise.prototype.then.call(value, undefined, () => {})
    throw new TypeError(message)
  }
  return value
}

/** 同一读写回调的仓储共用此入口。参数校验、SQL 和结果物化都属于一次操作。 */
export interface SqliteTransactionContext {
  readonly run: <T>(operation: () => T | Promise<T>) => Promise<T>
}

/** 在仓储操作的同步部分登记写入，以便提交检查取得该 Thread 的前态。 */
export interface SqliteWriteTransactionContext
  extends SqliteTransactionContext {
  readonly recordWrite: (threadId: string, checkpointSeq?: number) => void
  /** 在首次修改或追加相关事实前捕获这些行的原值。 */
  readonly recordRows: (
    threadId: string,
    turnId?: string | null,
    itemId?: string,
  ) => void
  /** 登记私有状态变更，以便提交前从同一快照核对对应的展示事实。 */
  readonly recordToolInvocation: (
    threadId: string,
    invocationId: string,
  ) => void
}

/**
 * 事务协调层在租用连接期间调用一次。work 将受控仓储交给 Core，并直接返回回调的 Promise。
 * 仓储须返回其全部在途工作的结果；本函数排空后，协调层才能检查提交或执行回滚。
 */
export async function withSqliteTransactionContext<T>(
  work: (context: SqliteTransactionContext) => Promise<T>,
): Promise<T> {
  let open = true
  let callback: Promise<T> | undefined
  let failure: { cause: unknown } | undefined
  const pending = new Set<Promise<unknown>>()

  async function perform<Value>(operation: () => Value | Promise<Value>) {
    if (failure) throw failure.cause
    try {
      // 立即执行同步部分，仓储可在首次 await 前捕获输入；同步抛错也立即生效。
      return await operation()
    } catch (cause) {
      failure ??= { cause }
      throw cause
    }
  }

  function run<Value>(operation: () => Value | Promise<Value>): Promise<Value> {
    // 回调 Promise 可能已落定，而外层 finally 尚在微任务队列中；这个间隙也要拒绝旧句柄。
    if (!open || (callback && Bun.peek.status(callback) !== 'pending'))
      return Promise.reject(new Error('SQLite 事务回调已结束'))
    const result = perform(operation)
    pending.add(result)
    const remove = () => {
      pending.delete(result)
    }
    // 独立观察已接纳操作，调用方即使忘记 await，失败仍会传给事务协调层。
    void result.then(remove, remove)
    return result
  }

  let value: T
  try {
    callback = work({ run })
    value = await callback
  } finally {
    open = false
    callback = undefined
    await Promise.allSettled(pending)
  }
  if (failure) throw failure.cause
  return value
}
