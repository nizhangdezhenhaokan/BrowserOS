/** 单轮 Driver 的读流与退出监督；只形成观察，不取消执行或提交 Turn 终态。 */
import type {
  DriverEvent,
  DriverResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'
import { captureDriverEvent } from './driver-event'

/** 原契约中的普通进展，排除只能由监督器保存的明确结果。 */
export type DriverProgressEvent = Exclude<DriverEvent, { type: 'settled' }>

/** 按顺序等待可信 Controller 处理进展；不能等待本监督器的 finished 或 Driver 退出。 */
export type DriverProgressHandler = (
  event: DriverProgressEvent,
) => Promise<void>

/** 只保留首项协议异常，不累计无界事件/诊断；cause 是内部不透明诊断。 */
export type DriverRunViolation =
  | { readonly code: 'invalid-event'; readonly cause: unknown }
  | {
      [TCode in 'missing-result' | 'duplicate-result' | 'event-after-result']: {
        readonly code: TCode
      }
    }['missing-result' | 'duplicate-result' | 'event-after-result']

/** 读流尝试的实际结果；EOF、合法结果和 Controller 处理成功分别表达。 */
export type DriverStreamReport = {
  /** 首个合法 settled 的结果，后续非法结算不能覆盖；不是完整调用账本。 */
  readonly result: DriverResult | null
  readonly violation: DriverRunViolation | null
  readonly progress:
    | { readonly status: 'accepted' }
    | { readonly status: 'failed'; readonly cause: unknown }
} & (
  | { readonly status: 'eof' }
  | { readonly status: 'failed'; readonly cause: unknown }
)

/** 仅表示本次 Driver finished 屏障，不等于持久终态或外部副作用回滚。 */
export type DriverExitReport =
  | { readonly status: 'fulfilled' }
  | { readonly status: 'rejected'; readonly cause: unknown }

/** 最早异常的通知；其他通道仍持续监督，其实际结果保存在最终报告。 */
export type DriverRunFault =
  | { readonly source: 'protocol'; readonly violation: DriverRunViolation }
  | {
      [TSource in 'progress' | 'stream' | 'exit']: {
        readonly source: TSource
        readonly cause: unknown
      }
    }['progress' | 'stream' | 'exit']

/** 两个通道均结束后的观察集合；Controller 仍须核对账本/Item、取消及持久结算。 */
export interface DriverRunReport {
  readonly stream: DriverStreamReport
  readonly exit: DriverExitReport
}

/** owner 保留这一个句柄直至监督/收尾完成，限时等待结束不能丢弃它。 */
export interface DriverRunSupervision {
  readonly stream: Promise<DriverStreamReport>
  readonly exit: Promise<DriverExitReport>
  /** 首项异常即返回；无异常时在两个通道均结束后返回 null。 */
  readonly fault: Promise<DriverRunFault | null>
  /** 报告可包含失败/清理未确认；此 Promise fulfill 本身不允许释放活跃槽位。 */
  readonly finished: Promise<DriverRunReport>
}

/**
 * 立即并行观察两条通道；没有 signal、Driver 实例或实例 dispose，也不执行持久写入。
 * owner 从 fault 及时获知异常后执行精确取消/撤销派发，监督器继续处理原句柄。
 */
export function superviseDriverRun(
  run: DriverRun,
  onProgress: DriverProgressHandler,
): DriverRunSupervision {
  let notify!: (fault: DriverRunFault | null) => void
  const fault = new Promise<DriverRunFault | null>((resolve) => {
    notify = resolve
  })
  // Promise 只接受首次通知；后续通道异常分别保留在报告中，避免丢失清理失败。
  const fail = (value: DriverRunFault) => notify(Object.freeze(value))

  // 先安装退出观察，再启动任何读流/回调，立即处理早到的 rejected finished。
  const exit = (async (): Promise<DriverExitReport> => {
    try {
      // 复用原生 Promise 的观察入口：接纳跨 realm 的真实 Promise，不把普通 thenable 当退出证明。
      await new Promise<void>((resolve, reject) => {
        Promise.prototype.then.call(run.finished, () => resolve(), reject)
      })
      return Object.freeze({ status: 'fulfilled' })
    } catch (cause) {
      fail({ source: 'exit', cause })
      return Object.freeze({ status: 'rejected' as const, cause })
    }
  })()

  const stream = (async (): Promise<DriverStreamReport> => {
    let result: DriverResult | null = null
    const state: {
      violation: DriverRunViolation | null
      progress: DriverStreamReport['progress']
    } = { violation: null, progress: Object.freeze({ status: 'accepted' }) }
    /** 首项协议错误固定保存，后续仍读流以便 Driver 解除背压并收尾。 */
    function invalid(value: DriverRunViolation) {
      if (state.violation !== null) return
      state.violation = Object.freeze(value)
      fail({ source: 'protocol', violation: state.violation })
    }
    /** 交付失败后不再调用 Controller；后续数据仍校验/排空并保留首个合法结果。 */
    function deliveryFailed(cause: unknown) {
      if (state.progress.status === 'failed') return
      state.progress = Object.freeze({ status: 'failed', cause })
      fail({ source: 'progress', cause })
    }
    if (typeof onProgress !== 'function')
      deliveryFailed(new Error('必须注入 Controller 进展处理器'))
    try {
      const events = run.events
      const factory = events?.[Symbol.asyncIterator]
      if (typeof factory !== 'function')
        throw new Error('Driver events 必须是 AsyncIterable')
      // 捕获一次迭代入口并保留原 this，不冻结或遍历 Driver 的运行资源图。
      const source: AsyncIterable<unknown> = {
        [Symbol.asyncIterator]: () => Reflect.apply(factory, events, []),
      }
      for await (const raw of source) {
        let event: DriverEvent
        try {
          event = captureDriverEvent(raw)
        } catch (cause) {
          invalid({ code: 'invalid-event', cause })
          continue
        }
        if (event.type === 'settled') {
          if (result !== null) invalid({ code: 'duplicate-result' })
          else result = event.result
          continue
        }
        if (result !== null) {
          invalid({ code: 'event-after-result' })
          continue
        }
        if (state.violation !== null || state.progress.status === 'failed')
          continue
        try {
          await onProgress(event)
        } catch (cause) {
          deliveryFailed(cause)
        }
      }
      if (result === null) invalid({ code: 'missing-result' })
      return Object.freeze({ status: 'eof', result, ...state })
    } catch (cause) {
      fail({ source: 'stream', cause })
      return Object.freeze({
        status: 'failed' as const,
        cause,
        result,
        ...state,
      })
    }
  })()

  // 两个 Promise 已各自归一化，不 fail-fast；一条通道结束不会抛下另一条。
  const finished = Promise.all([stream, exit]).then(
    ([streamReport, exitReport]) => {
      notify(null)
      return Object.freeze({ stream: streamReport, exit: exitReport })
    },
  )
  return Object.freeze({ stream, exit, fault, finished })
}
