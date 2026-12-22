import { write } from 'node:fs'
import { type Readable, Writable } from 'node:stream'
import type {
  HostLifecycle,
  HostRuntimeOptions,
} from '@browseros/harness-boot/lifecycle/host-runtime'
import {
  HostIpcHandshakeResultSchema,
  type HostIpcLaunchIdentity,
  HostIpcLaunchIdentitySchema,
} from '@browseros/harness-protocol/native/host-ipc'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import {
  createNativeAgentList,
  createNativeAgentWatch,
  type ObserveNativeExperts,
} from './native-agent-list'
import {
  createNativeBrowserTurn,
  type NativeBrowserTurn,
} from './native-browser-turn'
import {
  createNativeControlPlane,
  type NativeClientControlOptions,
} from './native-control-plane'
import {
  createNativeExpertRefresh,
  type NativeExpertRefresh,
} from './native-expert-refresh'
import {
  createNativeExpertRegistration,
  type NativeExpertRegistration,
} from './native-expert-registration'
import {
  createNativeExpertSettings,
  type NativeExpertSettings,
} from './native-expert-settings'
import { createNativeExpertSkills } from './native-expert-skills'
import {
  createNativeStdio,
  type NativeBrowserGatewayOptions,
} from './native-stdio'
import type { NativeWorkspace } from './native-workspace'
import type {
  NativeWorkspaceTask,
  NativeWorkspaceTaskFactory,
} from './native-workspace-task'

/** Bun 的标准输出流在 Windows 上同步阻塞，fd 写入交给后台 I/O。 */
function nativeStdout() {
  return new Writable({
    write(this: Writable, chunk: Buffer, _encoding, done) {
      const writeRemaining = (offset: number) => {
        write(
          1,
          chunk,
          offset,
          chunk.length - offset,
          null,
          (error, written) => {
            if (this.destroyed) done()
            else if (error) done(error)
            else if (written === 0)
              done(new Error('Native stdout made no progress'))
            else if (offset + written === chunk.length) done()
            else writeRemaining(offset + written)
          },
        )
      }
      writeRemaining(0)
    },
  })
}

/** 只传递本代目录和启动信号，配置与凭据留在可信装配内。 */
export interface NativeExpertDiscovery extends NativeExpertRefresh {
  readonly registration?: NativeExpertRegistration
  readonly settings: NativeExpertSettings
  readonly principal: NativeProfileBinding
  readonly experts: NonNullable<HostRuntimeOptions['bootstrap']['experts']>
  readonly observe: ObserveNativeExperts
  readonly start: (signal: AbortSignal) => void
}

/** 启动和 EOF 收尾沿用 Boot，协议 I/O 仅持有本次启动的身份。 */
export async function runNativeHost({
  identity,
  bootstrap,
  createHost,
  input = process.stdin,
  output,
  onReady,
  writeTimeoutMs,
  browserGateway,
  clientControl,
  expertDiscovery,
  workspace,
  workspaceTask,
  onWorkspaceTaskReady,
  onBrowserTurnReady,
}: {
  identity: HostIpcLaunchIdentity
  bootstrap: HostRuntimeOptions['bootstrap']
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>
  input?: Readable
  output?: Writable
  onReady?: () => void
  writeTimeoutMs?: number
  /** 由可信装配启用，只在私有握手接受 Chromium 授予。 */
  browserGateway?: NativeBrowserGatewayOptions
  /** 可选 Client 入口，与私有管道共用原 Host 生命周期。 */
  clientControl?: NativeClientControlOptions
  expertDiscovery?: NativeExpertDiscovery
  workspace?: NativeWorkspace
  workspaceTask?: NativeWorkspaceTaskFactory
  /** 原 Boot 就绪后只把固定读取入口交给可信进程内调用方。 */
  onWorkspaceTaskReady?: (task: NativeWorkspaceTask) => void
  /** Browser Turn 仍由可信 Host 调用方显式提交。 */
  onBrowserTurnReady?: (browser: NativeBrowserTurn) => void
}): Promise<void> {
  const launch = HostIpcLaunchIdentitySchema.parse(identity)
  const principal = launch.profileBinding
  const { storage } = bootstrap
  const hostEpoch = HostIpcHandshakeResultSchema.shape.hostEpoch.parse(
    bootstrap.hostEpoch,
  )
  if (
    expertDiscovery &&
    (expertDiscovery.experts !== bootstrap.experts ||
      expertDiscovery.experts.hostEpoch !== hostEpoch ||
      !sameNativeProfileBinding(principal, expertDiscovery.principal))
  )
    throw new Error('专家目录与启动 Host 不匹配')
  let control: ReturnType<typeof createNativeControlPlane> | undefined
  let listAgents: ReturnType<typeof createNativeAgentList> | undefined
  let readExpertSkills: ReturnType<typeof createNativeExpertSkills> | undefined
  let watchAgents: ReturnType<typeof createNativeAgentWatch> | undefined
  let discoveryControls:
    | (ReturnType<typeof createNativeExpertRefresh> &
        ReturnType<typeof createNativeExpertSettings> & {
          expertRegistration?: ReturnType<typeof createNativeExpertRegistration>
        })
    | undefined
  let boundWorkspaceTask: NativeWorkspaceTask | undefined
  let boundBrowserTurn: NativeBrowserTurn | undefined
  let readThreadTurn: typeof host.readThreadTurn | undefined
  let readAgentExecution: typeof host.readAgentExecution | undefined
  let locateThreadTurn: typeof host.locateThreadTurn | undefined
  let inspection: typeof host.inspection | undefined
  let background: typeof host.background | undefined
  let serviceCatalog: typeof host.serviceCatalog | undefined
  let watchThreadList: typeof host.watchThreadList | undefined
  let watchHistory: typeof host.watchHistory | undefined
  let boundChat: typeof host.chatTurn | undefined
  let boundExpertTurn: typeof host.expertTurn | undefined
  const transport = createNativeStdio(
    { ...launch, hostEpoch },
    input,
    output ?? nativeStdout(),
    writeTimeoutMs,
    browserGateway && { bootstrap, ...browserGateway },
    clientControl?.extensionId === undefined
      ? undefined
      : (extensionId) => control?.issueTicket(extensionId) ?? null,
    workspace,
    expertDiscovery?.start,
  )
  if (clientControl)
    control = createNativeControlPlane(
      transport.controlPlane,
      hostEpoch,
      principal,
      clientControl,
      // 只向本代已兑换签名票的连接交付已就绪入口。
      () => ({
        ...(listAgents && { listAgents }),
        ...(readExpertSkills && { readExpertSkills }),
        ...(watchAgents && { watchAgents }),
        ...(watchHistory && { watchHistory }),
        ...(readThreadTurn && { readThreadTurn }),
        ...(readAgentExecution && { readAgentExecution }),
        ...(locateThreadTurn && { locateThreadTurn }),
        ...(inspection && { inspection }),
        ...(background && { background }),
        ...(serviceCatalog && { serviceCatalog }),
        ...(watchThreadList && { watchThreadList }),
        ...discoveryControls,
        ...(boundWorkspaceTask && {
          workspaceRead: workspace
            ? {
                ...boundWorkspaceTask,
                watchGrantChanges: workspace.watchChanges,
              }
            : boundWorkspaceTask,
        }),
        ...(boundChat && { chatTurn: boundChat }),
        ...(boundExpertTurn && { expertTurn: boundExpertTurn }),
        ...(boundBrowserTurn && { browserTurn: boundBrowserTurn }),
      }),
    )
  const host = await createHost({
    bootstrap: {
      ...bootstrap,
      ...(principal && {
        storage: {
          ...storage,
          // 启动绑定收紧原 Storage 授权，合法主体仍须通过原策略。
          async resolveAccess(scope, options) {
            if (!sameNativeProfileBinding(principal, scope.principal))
              throw new Error('Native Host storage principal mismatch')
            return storage.resolveAccess(scope, options)
          },
        },
      }),
      ...(transport.browser && { browser: transport.browser }),
    },
    controlPlane: control?.controlPlane ?? transport.controlPlane,
    startupRollbackTimeoutMs: 5_000,
  })
  let failure: { cause: unknown } | undefined
  try {
    await host.start()
    // 签名扩展和可信进程内调用都使用本次 Boot 的同一个入口。
    if (workspaceTask) {
      boundWorkspaceTask = workspaceTask(
        transport.getFacade,
        () => host.toolTasks,
        () => host.readWorkspaceResult,
        () => host.readWorkspaceAdmission,
      )
      onWorkspaceTaskReady?.(boundWorkspaceTask)
    }
    if (principal && browserGateway && host.startBrowserTurn) {
      boundBrowserTurn = createNativeBrowserTurn(
        { type: 'internal', hostEpoch, principal },
        transport.getFacade,
        host,
        transport.readBrowserTab,
      )
      onBrowserTurnReady?.(boundBrowserTurn)
    }
    if (principal && clientControl?.extensionId) {
      watchHistory = host.watchHistory
      readThreadTurn = host.readThreadTurn
      readAgentExecution = host.readAgentExecution
      locateThreadTurn = host.locateThreadTurn
      inspection = host.inspection
      background = host.background
      serviceCatalog = host.serviceCatalog
      watchThreadList = host.watchThreadList
      if (bootstrap.chatTurn) boundChat = host.chatTurn
      if (bootstrap.expertTasks?.singleSendOnly && expertDiscovery)
        boundExpertTurn = host.expertTurn
      listAgents = createNativeAgentList(bootstrap, principal, {
        workspace: !!boundWorkspaceTask,
        orchestrator: !!boundBrowserTurn,
        expertTextTasks: !!boundExpertTurn,
      })
      if (bootstrap.experts)
        readExpertSkills = createNativeExpertSkills(bootstrap, principal)
      watchAgents = createNativeAgentWatch(
        bootstrap,
        principal,
        expertDiscovery?.observe,
      )
      if (expertDiscovery)
        discoveryControls = {
          ...createNativeExpertRefresh(bootstrap, principal, expertDiscovery),
          ...(expertDiscovery.registration && {
            expertRegistration: createNativeExpertRegistration(
              bootstrap,
              principal,
              expertDiscovery.registration,
            ),
          }),
          ...createNativeExpertSettings(
            bootstrap,
            principal,
            expertDiscovery.settings,
          ),
        }
    }
    onReady?.()
    control?.publishEndpoint()
    await transport.run()
  } catch (cause) {
    failure = { cause }
  } finally {
    control?.closeTickets()
  }
  const result = await host.shutdown({
    signal: AbortSignal.timeout(5_000),
    deadlineAt: bootstrap.core.clock.now() + 5_000,
  })
  if (result.status !== 'stopped')
    throw new Error(
      `Native Host shutdown incomplete: ${result.reason}`,
      failure,
    )
  if (failure) throw failure.cause
}
