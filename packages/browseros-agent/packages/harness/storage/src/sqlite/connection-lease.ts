import { AsyncLocalStorage } from 'node:async_hooks'
import type { PersistenceOperationOptions } from '@browseros/harness-core-api/ports/persistence'
import type { SqliteStorageLimits } from '../api'
import type { SqliteConnection } from './connection'

const CONTROL_QUEUE_CAPACITY = 2
const MAX_CONSECUTIVE_CONTROL = 4

/** 只表示回调尚未执行时的调度拒绝，由事务入口映射为持久化结果。 */
export class SqliteLeaseRejectedError extends Error {
  constructor(readonly reason: 'capacity' | 'closed') {
    super(
      reason === 'capacity'
        ? 'SQLite 连接等待队列已满'
        : 'SQLite 连接租用已停止',
    )
    this.name = 'SqliteLeaseRejectedError'
  }
}

/** 事务协调层借用 SQL 能力，连接的关闭方法留给 owner。 */
export type LeasedDatabase = Pick<
  SqliteConnection['db'],
  'inTransaction' | 'prepare' | 'query'
>

export interface SqliteConnectionLease {
  /**
   * 按同类 FIFO 借用一条连接。取消和审批优先，连续处理四笔控制后让普通队列继续。work 必须等待事务和已发起的操作收尾，且不得再次等待本租用器。
   * 排队可取消。work 开始后，其结果与事务的取消点由调用方负责。
   */
  readonly run: <T>(
    work: (db: LeasedDatabase) => T | Promise<T>,
    options?: PersistenceOperationOptions,
  ) => Promise<T>
  /** 立即拒绝新操作和等待者，等待在途回调收尾后通知 owner。 */
  readonly stopAndDrain: () => Promise<void>
}

interface Waiter {
  readonly grant: () => void
  readonly reject: (cause: unknown) => void
}

/** 工厂在创建文件前校验，单独装配租用器时沿用同一边界。 */
export function checkPendingCapacity(maxPendingOperations: number): number {
  if (!Number.isSafeInteger(maxPendingOperations) || maxPendingOperations < 0)
    throw new RangeError('SQLite 连接排队容量必须为非负安全整数')
  return maxPendingOperations
}

/** 供同一连接的所有 read/write 入口共用，容量只计算等候者。 */
export function createConnectionLease(
  { db }: Pick<SqliteConnection, 'db'>,
  maxPendingOperations: SqliteStorageLimits['maxPendingOperations'],
): SqliteConnectionLease {
  checkPendingCapacity(maxPendingOperations)

  const pending = new Set<Waiter>()
  const control = new Set<Waiter>()
  let controlBurst = 0
  const borrower = new AsyncLocalStorage<symbol>()
  let activeBorrower: symbol | undefined
  let reserved = false
  let draining: Promise<void> | undefined
  let finishDrain: (() => void) | undefined

  function acquire(
    signal: AbortSignal | undefined,
    priority: boolean,
  ): Promise<void> {
    if (draining) throw new SqliteLeaseRejectedError('closed')
    signal?.throwIfAborted()
    if (!reserved) {
      reserved = true
      return Promise.resolve()
    }
    // 普通队列已满时，保留两笔控制操作的等待位置。
    const queue = priority ? control : pending
    if (
      queue.size >= (priority ? CONTROL_QUEUE_CAPACITY : maxPendingOperations)
    )
      throw new SqliteLeaseRejectedError('capacity')

    return new Promise((resolve, reject) => {
      // 使用独立信号观察真实取消，避免源信号上的其他监听器阻止本次通知。
      const queuedSignal = signal && AbortSignal.any([signal])
      const waiter: Waiter = {
        grant() {
          queuedSignal?.removeEventListener('abort', onAbort)
          resolve()
        },
        reject(cause) {
          queuedSignal?.removeEventListener('abort', onAbort)
          reject(cause)
        },
      }
      function onAbort() {
        if (queue.delete(waiter)) waiter.reject(queuedSignal?.reason)
      }
      queue.add(waiter)
      queuedSignal?.addEventListener('abort', onAbort, { once: true })
      if (queuedSignal?.aborted) onAbort()
    })
  }

  /** 直接转交预留名额，新请求不能越过排队者。 */
  function release(): void {
    const preferred =
      control.size > 0 &&
      (!pending.size || controlBurst < MAX_CONSECUTIVE_CONTROL)
    const queue = preferred ? control : pending
    const first = queue.values().next()
    if (!first.done) {
      controlBurst = preferred && pending.size > 0 ? controlBurst + 1 : 0
      queue.delete(first.value)
      first.value.grant()
      return
    }
    controlBurst = 0
    reserved = false
    finishDrain?.()
    finishDrain = undefined
  }

  async function run<T>(
    work: (db: LeasedDatabase) => T | Promise<T>,
    options?: PersistenceOperationOptions,
  ): Promise<T> {
    const signal = options?.signal
    // 同一异步调用链不能排队等待自己；已归还的旧租约不会妨碍后续任务。
    if (activeBorrower !== undefined && borrower.getStore() === activeBorrower)
      throw new Error('SQLite 连接租用不能重入')
    await acquire(signal, options?.priority === 'control')
    try {
      // 预留和开始回调之间有微任务窗口，两项资格都须复查。
      if (draining) throw new SqliteLeaseRejectedError('closed')
      signal?.throwIfAborted()
      if (db.inTransaction) throw new Error('SQLite 连接仍有未结束的事务')
      activeBorrower = Symbol()
      return await borrower.run(activeBorrower, work, db)
    } finally {
      activeBorrower = undefined
      release()
    }
  }

  function stopAndDrain(): Promise<void> {
    if (draining) return draining
    draining = reserved
      ? new Promise<void>((resolve) => {
          finishDrain = resolve
        })
      : Promise.resolve()
    for (const queue of [pending, control]) {
      for (const waiter of queue)
        waiter.reject(new SqliteLeaseRejectedError('closed'))
      queue.clear()
    }
    return draining
  }

  return { run, stopAndDrain }
}
