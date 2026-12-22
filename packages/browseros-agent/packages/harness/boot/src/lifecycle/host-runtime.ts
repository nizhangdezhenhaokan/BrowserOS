import type { CoreShutdownOptions } from '@browseros/harness-core/core-owner'
import type {
  BootstrapShutdownResult,
  CoreBootstrap,
  CoreBootstrapOptions,
} from '../core-bootstrap'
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
    | 'listModels'
    | 'readPlugins'
    | 'readDiagnostics'
    | 'exportDiagnostics'
    | 'exportRollout'
    | 'downloadArtifact'
    | 'facade'
    | 'approvals'
    | 'respondApproval'
    | 'driverDescriptors'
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

export interface HostRuntimeOptions {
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

/** 已停止的业务面同时保留独立诊断收尾结果。 */
export type HostShutdownResult =
  | BootstrapShutdownResult
  | ControlPlaneIncomplete

export interface HostLifecycle {
  /** 只供持有 Host 生命周期的可信调用方借用。 */
  readonly jobs: CoreBootstrap['jobs']
  readonly workflows: CoreBootstrap['workflows']
  readonly goals: CoreBootstrap['goals']
  readonly plans: CoreBootstrap['plans']
  /** 问答入口只交给持有 Host 生命周期的可信调用方。 */
  readonly interaction: CoreBootstrap['interaction']
  readonly toolTasks: CoreBootstrap['toolTasks']
  readonly chatTurn: CoreBootstrap['chatTurn']
  readonly expertTurn: CoreBootstrap['expertTurn']
  readonly startBrowserTurn: CoreBootstrap['startBrowserTurn']
  /** 只借给就绪的可信产品入口。 */
  readonly readAgentExecution: CoreBootstrap['readAgentExecution']
  readonly locateThreadTurn: CoreBootstrap['locateThreadTurn']
  readonly readThreadTurn: CoreBootstrap['readThreadTurn']
  readonly inspection: CoreBootstrap['inspection']
  readonly background: CoreBootstrap['background']
  readonly serviceCatalog: CoreBootstrap['serviceCatalog']
  readonly watchThreadList: CoreBootstrap['watchThreadList']
  readonly watchHistory: CoreBootstrap['watchHistory']
  readonly readWorkspaceResult: CoreBootstrap['readWorkspaceResult']
  readonly readWorkspaceAdmission: CoreBootstrap['readWorkspaceAdmission']
  readonly readBrowserTurnAdmission: CoreBootstrap['readBrowserTurnAdmission']
  readonly interruptBrowserTurn: CoreBootstrap['interruptBrowserTurn']
  readonly readBrowserTurnApproval: CoreBootstrap['readBrowserTurnApproval']
  readonly readBrowserTurnApprovalReceipt: CoreBootstrap['readBrowserTurnApprovalReceipt']
  readonly respondBrowserTurnApproval: CoreBootstrap['respondBrowserTurnApproval']
  readonly readBrowserTurnDelegation: CoreBootstrap['readBrowserTurnDelegation']
  readonly watchBrowserTurnDelegation: CoreBootstrap['watchBrowserTurnDelegation']
  readonly readBrowserTurnResult: CoreBootstrap['readBrowserTurnResult']
  readonly readBrowserTurnOutline: CoreBootstrap['readBrowserTurnOutline']
  readonly phase: () => HostPhase
  readonly start: () => Promise<void>
  readonly shutdown: (
    options: CoreShutdownOptions,
  ) => Promise<HostShutdownResult>
}

/** Host 持有 Boot 和传输，控制面就绪只取决于恢复与挂载。 */
export async function createHostRuntime(
  { bootstrap, controlPlane, startupRollbackTimeoutMs }: HostRuntimeOptions,
  createBootstrap: (options: CoreBootstrapOptions) => Promise<CoreBootstrap>,
): Promise<HostLifecycle> {
  if (
    !Number.isSafeInteger(startupRollbackTimeoutMs) ||
    startupRollbackTimeoutMs <= 0
  )
    throw new Error('Host 启动回滚期限必须是正整数毫秒')

  const now = bootstrap.core.clock.now.bind(bootstrap.core.clock)
  const boot = await createBootstrap(bootstrap)
  const services = Object.freeze({
    // 两种装配在 Host 就绪后开放同一读取入口。
    listModels: boot.listModels,
    readPlugins: boot.readPlugins,
    readDiagnostics: boot.readDiagnostics,
    exportDiagnostics: boot.exportDiagnostics,
    exportRollout: boot.exportRollout,
    downloadArtifact: boot.downloadArtifact,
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

  return Object.freeze({
    get jobs() {
      return phase === 'ready' ? boot.jobs : null
    },
    // 与其他可信编排入口使用相同的就绪屏障。
    get goals() {
      return phase === 'ready' ? boot.goals : null
    },
    // 就绪及关闭屏障与已有编排入口共用。
    get plans() {
      return phase === 'ready' ? boot.plans : null
    },
    get interaction() {
      return phase === 'ready' ? boot.interaction : null
    },
    get workflows() {
      return phase === 'ready' ? boot.workflows : null
    },
    get toolTasks() {
      return phase === 'ready' ? boot.toolTasks : null
    },
    get chatTurn() {
      return phase === 'ready' ? boot.chatTurn : null
    },
    get expertTurn() {
      return phase === 'ready' ? boot.expertTurn : null
    },
    get startBrowserTurn() {
      return phase === 'ready' ? boot.startBrowserTurn : null
    },
    get readAgentExecution() {
      return phase === 'ready' ? boot.readAgentExecution : null
    },
    get locateThreadTurn() {
      return phase === 'ready' ? boot.locateThreadTurn : null
    },
    get readThreadTurn() {
      return phase === 'ready' ? boot.readThreadTurn : null
    },
    get inspection() {
      return phase === 'ready' ? boot.inspection : null
    },
    get background() {
      return phase === 'ready' ? boot.background : null
    },
    get serviceCatalog() {
      return phase === 'ready' ? boot.serviceCatalog : null
    },
    get watchThreadList() {
      return phase === 'ready' ? boot.watchThreadList : null
    },
    get watchHistory() {
      return phase === 'ready' ? boot.watchHistory : null
    },
    get readWorkspaceResult() {
      return phase === 'ready' ? boot.readWorkspaceResult : null
    },
    get readWorkspaceAdmission() {
      return phase === 'ready' ? boot.readWorkspaceAdmission : null
    },
    get readBrowserTurnAdmission() {
      return phase === 'ready' ? boot.readBrowserTurnAdmission : null
    },
    get interruptBrowserTurn() {
      return phase === 'ready' ? boot.interruptBrowserTurn : null
    },
    get readBrowserTurnApproval() {
      return phase === 'ready' ? boot.readBrowserTurnApproval : null
    },
    get readBrowserTurnApprovalReceipt() {
      return phase === 'ready' ? boot.readBrowserTurnApprovalReceipt : null
    },
    get respondBrowserTurnApproval() {
      return phase === 'ready' ? boot.respondBrowserTurnApproval : null
    },
    get readBrowserTurnDelegation() {
      return phase === 'ready' ? boot.readBrowserTurnDelegation : null
    },
    get watchBrowserTurnDelegation() {
      return phase === 'ready' ? boot.watchBrowserTurnDelegation : null
    },
    get readBrowserTurnOutline() {
      return phase === 'ready' ? boot.readBrowserTurnOutline : null
    },
    get readBrowserTurnResult() {
      return phase === 'ready' ? boot.readBrowserTurnResult : null
    },
    phase: () => phase,
    start,
    shutdown,
  })
}
