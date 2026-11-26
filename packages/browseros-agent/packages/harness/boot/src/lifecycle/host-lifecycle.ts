import { addAbortListener } from 'node:events'
import type {
  CoreShutdownOptions,
  CoreShutdownResult,
} from '@browseros/harness-core/core-owner'
import {
  type CoreBootstrap,
  type CoreBootstrapOptions,
  createCoreBootstrap,
} from '../core-bootstrap'

export type HostPhase =
  | 'created'
  | 'starting'
  | 'ready'
  | 'stopping'
  | 'stopped'

export type HostControlPlaneServices = Readonly<
  Pick<
    CoreBootstrap,
    'facade' | 'approvals' | 'respondApproval' | 'driverDescriptors'
  >
>

export interface HostControlPlaneContext {
  readonly signal: AbortSignal
  /** 每次接纳 RPC、订阅或审批答复时重新读取。 */
  readonly getServices: () => HostControlPlaneServices | null
}

export interface HostControlPlane {
  /** 挂载鉴权和传输入口，绑定完成即可返回；挂载期间接纳保持关闭。 */
  readonly start: (context: HostControlPlaneContext) => Promise<void>
  /** 可回收部分挂载，确认在途操作退出后才返回。关闭失败后必须可重试。 */
  readonly close: () => Promise<void>
}

export interface HostLifecycleOptions {
  readonly bootstrap: CoreBootstrapOptions
  readonly controlPlane: HostControlPlane
  readonly startupRollbackTimeoutMs: number
}

type ControlPlaneIncomplete =
  | {
      readonly status: 'incomplete'
      readonly stage: 'control-plane'
      readonly reason: 'deadline' | 'cancelled' | 'clock-failed'
    }
  | {
      readonly status: 'incomplete'
      readonly stage: 'control-plane'
      readonly reason: 'close-failed'
      readonly cause: unknown
    }

export type HostShutdownResult = CoreShutdownResult | ControlPlaneIncomplete

export interface HostLifecycle {
  readonly phase: () => HostPhase
  readonly start: () => Promise<void>
  readonly shutdown: (
    options: CoreShutdownOptions,
  ) => Promise<HostShutdownResult>
}

type CloseResult = { readonly status: 'closed' } | ControlPlaneIncomplete
type CloseAttempt = {
  result: CloseResult | null
  readonly observers: Set<(result: CloseResult) => void>
}

/** Host 持有 Boot 和传输，控制面就绪只取决于恢复与挂载。 */
export async function createHostLifecycle({
  bootstrap,
  controlPlane,
  startupRollbackTimeoutMs,
}: HostLifecycleOptions): Promise<HostLifecycle> {
  if (
    !Number.isSafeInteger(startupRollbackTimeoutMs) ||
    startupRollbackTimeoutMs <= 0
  )
    throw new Error('Host 启动回滚期限必须是正整数毫秒')

  const now = bootstrap.core.clock.now.bind(bootstrap.core.clock)
  const boot = await createCoreBootstrap(bootstrap)
  const services = Object.freeze({
    facade: boot.facade,
    driverDescriptors: boot.driverDescriptors,
    approvals: boot.approvals,
    respondApproval: boot.respondApproval,
  })
  const startup = new AbortController()
  const context = Object.freeze<HostControlPlaneContext>({
    signal: startup.signal,
    getServices: () => (phase === 'ready' ? services : null),
  })
  let phase: HostPhase = 'created'
  let startTask: Promise<void> | undefined
  let mountTask: Promise<void> | undefined
  let closing: CloseAttempt | undefined

  function observeClose(
    attempt: CloseAttempt,
    { signal, deadlineAt }: CoreShutdownOptions,
  ): Promise<CloseResult> {
    if (attempt.result) return Promise.resolve(attempt.result)
    function remaining(): number | ControlPlaneIncomplete {
      if (signal.aborted)
        return {
          status: 'incomplete',
          stage: 'control-plane',
          reason: 'cancelled',
        }
      try {
        const time = now()
        if (Number.isSafeInteger(time) && time >= 0) {
          if (time < deadlineAt) return deadlineAt - time
          return {
            status: 'incomplete',
            stage: 'control-plane',
            reason: 'deadline',
          }
        }
      } catch {
        // 时钟故障仍保留原关闭任务，当前观察者可以结束。
      }
      return {
        status: 'incomplete',
        stage: 'control-plane',
        reason: 'clock-failed',
      }
    }

    const delay = remaining()
    if (typeof delay !== 'number') return Promise.resolve(delay)

    // 观察超时只移除当前等待，原挂载和关闭任务仍由 Host 持有。
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>
      const abort = addAbortListener(signal, () => check())
      function finish(result: CloseResult) {
        if (!attempt.observers.delete(check)) return
        clearTimeout(timer)
        abort[Symbol.dispose]()
        resolve(result)
      }
      function check(result?: CloseResult) {
        const left = remaining()
        if (typeof left !== 'number') finish(left)
        else if (result) finish(result)
        else timer = setTimeout(check, Math.min(left, 2_147_483_647))
      }
      attempt.observers.add(check)
      timer = setTimeout(check, Math.min(delay, 2_147_483_647))
    })
  }

  function closeControlPlane(
    mount: Promise<void>,
    options: CoreShutdownOptions,
  ) {
    if (!closing || closing.result?.status === 'incomplete') {
      const attempt: CloseAttempt = { result: null, observers: new Set() }
      closing = attempt
      function finish(result: CloseResult) {
        attempt.result = result
        for (const observe of attempt.observers) observe(result)
      }
      // 挂载可能已取得部分资源，等待原任务退出后再回收。
      void mount
        .catch(() => {})
        .then(() => controlPlane.close())
        .then(
          () => finish({ status: 'closed' }),
          (cause: unknown) =>
            finish({
              status: 'incomplete',
              stage: 'control-plane',
              reason: 'close-failed',
              cause,
            }),
        )
    }
    return observeClose(closing, options)
  }

  async function shutdown({
    signal,
    deadlineAt,
  }: CoreShutdownOptions): Promise<HostShutdownResult> {
    if (
      !(signal instanceof AbortSignal) ||
      !Number.isSafeInteger(deadlineAt) ||
      deadlineAt < 0
    )
      throw new Error('Host 关闭需要原生 signal 与有效期限')
    if (phase !== 'stopping' && phase !== 'stopped') {
      phase = 'stopping'
      try {
        // 先关传输接纳并中断 Core，已接纳请求才有机会随 Core 一起退出。
        boot.stop()
      } catch {
        // Core owner 保留停止失败，shutdown 会报告该状态。
      }
      startup.abort(new Error('Host 已请求停止'))
    }

    const options = { signal, deadlineAt }
    if (mountTask) {
      const closed = await closeControlPlane(mountTask, options)
      if (closed.status === 'incomplete') return closed
    }
    const result = await boot.shutdown(options)
    if (result.status === 'stopped') phase = 'stopped'
    return result
  }

  function start(): Promise<void> {
    if (phase === 'stopping' || phase === 'stopped')
      return Promise.reject(new Error('Host 已请求停止'))
    if (startTask) return startTask
    phase = 'starting'
    startTask = Promise.resolve().then(async () => {
      try {
        startup.signal.throwIfAborted()
        await boot.start()
        startup.signal.throwIfAborted()
        mountTask = Promise.resolve().then(() => {
          startup.signal.throwIfAborted()
          return controlPlane.start(context)
        })
        await mountTask
        startup.signal.throwIfAborted()
        phase = 'ready'
      } catch (cause) {
        if (!startup.signal.aborted) {
          try {
            const result = await shutdown({
              signal: new AbortController().signal,
              deadlineAt: Math.min(
                now() + startupRollbackTimeoutMs,
                Number.MAX_SAFE_INTEGER,
              ),
            })
            if (result.status === 'incomplete')
              throw new Error(`Host 启动回滚未完成 (${result.reason})`, {
                cause: result,
              })
          } catch (cleanup) {
            throw new AggregateError(
              [cause, cleanup],
              'Host 启动失败且回滚未完成',
              { cause },
            )
          }
        }
        throw cause
      }
    })
    return startTask
  }

  return Object.freeze({ phase: () => phase, start, shutdown })
}
