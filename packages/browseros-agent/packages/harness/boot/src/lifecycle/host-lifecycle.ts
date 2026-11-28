import type { CoreShutdownOptions } from '@browseros/harness-core/core-owner'
import {
  type BootstrapShutdownResult,
  type CoreBootstrap,
  type CoreBootstrapOptions,
  createCoreBootstrap,
} from '../core-bootstrap'
import {
  createPluginBootstrap,
  type PluginBootstrapExtensions,
} from '../plugin-bootstrap'
import { createShutdownTask } from './shutdown-task'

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

export type HostLifecycleOptions = {
  readonly bootstrap: CoreBootstrapOptions
  readonly controlPlane: HostControlPlane
  readonly startupRollbackTimeoutMs: number
} & (
  | { readonly composition?: 'static'; readonly plugins?: never }
  | {
      readonly composition: 'cordis'
      readonly plugins?: PluginBootstrapExtensions
    }
)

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

/** 已停止的业务面同时保留独立诊断收尾结果。 */
export type HostShutdownResult =
  | BootstrapShutdownResult
  | ControlPlaneIncomplete

export interface HostLifecycle {
  readonly phase: () => HostPhase
  readonly start: () => Promise<void>
  readonly shutdown: (
    options: CoreShutdownOptions,
  ) => Promise<HostShutdownResult>
}

/** Host 持有 Boot 和传输，控制面就绪只取决于恢复与挂载。 */
export async function createHostLifecycle({
  bootstrap,
  controlPlane,
  startupRollbackTimeoutMs,
  composition = 'static',
  plugins,
}: HostLifecycleOptions): Promise<HostLifecycle> {
  if (
    !Number.isSafeInteger(startupRollbackTimeoutMs) ||
    startupRollbackTimeoutMs <= 0
  )
    throw new Error('Host 启动回滚期限必须是正整数毫秒')

  const now = bootstrap.core.clock.now.bind(bootstrap.core.clock)
  if (composition !== 'static' && composition !== 'cordis')
    throw new Error('未知 Host 装配方式')
  const boot =
    composition === 'cordis'
      ? await createPluginBootstrap(bootstrap, plugins)
      : await createCoreBootstrap(bootstrap)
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
  const closeControlPlane = createShutdownTask(async () => {
    await mountTask?.catch(() => {})
    await controlPlane.close()
  }, now)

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
      const closed = await closeControlPlane(options)
      if (closed.status === 'incomplete')
        return { ...closed, stage: 'control-plane' }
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
