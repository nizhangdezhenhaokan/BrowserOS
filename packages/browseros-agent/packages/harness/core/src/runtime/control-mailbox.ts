/** 每轮短控制操作的有界 FIFO；从 Controller 原 Promise 尾链提取，不保存权威业务状态。 */

/** 本地调度拒绝；不是事务失败、提交结果或可直接发送的协议错误。 */
export class ControlMailboxRejectedError extends Error {
  constructor(readonly reason: 'capacity' | 'closed') {
    super(reason === 'capacity' ? '控制邮箱容量已满' : '控制邮箱已关闭')
    this.name = 'ControlMailboxRejectedError'
  }
}

/** 只观察调度占用，不包含 Caller、输入、事务、结果或原始异常。 */
export interface ControlMailboxSnapshot {
  readonly closed: boolean
  readonly capacity: number
  /** 正在执行和等待执行合计占用，提交时同步预留名额。 */
  readonly pending: number
}

/** 可信 Controller 持有；不作为 RPC 队列、Job 队列或 Driver 运行器。 */
export interface ControlMailbox {
  /**
   * 接纳后按 FIFO 最多调用一次，失败不阻断后续操作，不重试或清洗结果/cause。
   * 入队前由调用方捕获 DTO；回调只等有限核对/事务，不等待本邮箱后继、idle 或 Driver 退出。
   */
  readonly submit: <T>(work: () => Promise<T>) => Promise<T>
  /** 捕获调用时已接纳操作的屏障；后续新提交不延长本次等待，不证明整个 owner 已退出。 */
  readonly idle: () => Promise<void>
  /** 只拒绝新操作；已有操作继续执行，关闭本身不是退出或取消证明。 */
  readonly close: () => void
  readonly inspect: () => ControlMailboxSnapshot
}

/** 显式正安全整数容量；无计时器、后台任务、隐藏等待提交者或默认容量。 */
export function createControlMailbox(capacity: number): ControlMailbox {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new Error('控制邮箱容量必须为正安全整数')
  let closed = false
  let pending = 0
  let tail: Promise<void> = Promise.resolve()
  return Object.freeze({
    submit: <T>(work: () => Promise<T>): Promise<T> => {
      if (typeof work !== 'function')
        return Promise.reject(new TypeError('控制操作必须可调用'))
      if (closed)
        return Promise.reject(new ControlMailboxRejectedError('closed'))
      if (pending >= capacity)
        return Promise.reject(new ControlMailboxRejectedError('capacity'))
      pending++
      // 延续原队列的微任务入口，避免同步重入；失败后仍允许保存后续取消/结算事实。
      const result = tail.then(work).then(
        (value) => {
          pending--
          return value
        },
        (cause: unknown) => {
          pending--
          throw cause
        },
      )
      tail = result.then(
        () => {},
        () => {},
      )
      return result
    },
    idle: () => tail,
    close: () => {
      closed = true
    },
    inspect: () => Object.freeze({ closed, capacity, pending }),
  })
}
