import type {
  CoreOwner,
  CoreShutdownOptions,
  CoreShutdownResult,
} from '@browseros/harness-core/core-owner'
import {
  createHarnessCore,
  type HarnessCore,
  type HarnessCoreDependencies,
  type HarnessCoreStartupContext,
} from '@browseros/harness-core/create-harness-core'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import { createToolTaskDriver } from '@browseros/harness-core/drivers/tool-task-driver'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '@browseros/harness-core/events/project-event'
import { projectItemEvent } from '@browseros/harness-core/events/projectors/item-projector'
import {
  type ApprovalRejection,
  type ApprovalTargetGuard,
  createToolExecutionLedger,
  type ToolExecutionLedgerDependencies,
} from '@browseros/harness-core/persistence/tool-execution-ledger'
import { createPolicyService } from '@browseros/harness-core/policy/policy-service'
import type { DelegateAgentOptions } from '@browseros/harness-core/tools/delegate-agent'
import {
  createToolExecutor,
  type ToolExecutorDependencies,
} from '@browseros/harness-core/tools/tool-executor'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type {
  Observability,
  ObservabilityController,
  ObservabilityDrainResult,
} from '@browseros/harness-core-api/ports/observability'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolExecutionLimits,
  ToolExecutor,
} from '@browseros/harness-core-api/ports/tool-executor'
import type {
  DiagnosticsExportQuery,
  DiagnosticsReadQuery,
  ModelListQuery,
  PluginsSnapshotQuery,
  RolloutExportQuery,
  RuntimeFacade,
} from '@browseros/harness-core-api/runtime-facade'
import type { ExpertTaskClientOptions } from '@browseros/harness-experts/a2a-client/task'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import type { GoalService } from '@browseros/harness-goal/api'
import type { InteractionService } from '@browseros/harness-interaction/api'
import type { JobsOptions, JobsService } from '@browseros/harness-jobs/api'
import type { ModelCatalog } from '@browseros/harness-models/catalog/registry'
import {
  createObservabilityController,
  type ObservabilityOptions,
} from '@browseros/harness-observability/controller'
import {
  createDiagnosticExportStore,
  type DiagnosticExportStoreOptions,
} from '@browseros/harness-observability/diagnostics/export-store'
import type { PlanService } from '@browseros/harness-plan/api'
import type { PresetRegistry } from '@browseros/harness-preset/registry'
import {
  type ApprovalRespondParams,
  ApprovalRespondParamsSchema,
} from '@browseros/harness-protocol/app/approval'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { SandboxService } from '@browseros/harness-sandbox/api'
import type {
  ScanStartupTurns,
  SqliteStorageOptions,
} from '@browseros/harness-storage/api'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import type { SubprocessService } from '@browseros/harness-subprocess/api'
import type { WorkflowService } from '@browseros/harness-workflow/api'
import type { PluginCatalog } from './catalog/plugin-catalog'
import { type AcpOptions, bindAcpDriver } from './factories/acp'
import {
  type ArtifactDownload,
  combineArtifactDownloads,
} from './factories/artifact-export'
import type { BackgroundPolicy } from './factories/background-control'
import { type BrowserOptions, bindBrowser } from './factories/browser'
import { bindBrowserTurnAdmission } from './factories/browser-turn-admission'
import { bindBrowserTurnApprovalRead } from './factories/browser-turn-approval'
import { bindBrowserTurnApprovalReceiptRead } from './factories/browser-turn-approval-receipt'
import { bindBrowserTurnApprovalResponse } from './factories/browser-turn-approval-response'
import { bindBrowserTurnDelegation } from './factories/browser-turn-delegation'
import { bindBrowserTurnInterrupt } from './factories/browser-turn-interrupt'
import { bindBrowserOutlineRead } from './factories/browser-turn-outline'
import { bindBrowserTurnResultRead } from './factories/browser-turn-result'
import {
  bindChatTurnControls,
  type ChatTurnControls,
} from './factories/chat-turn'
import {
  bindDelegateAgent,
  isDelegateRegistry,
  type RegisterDelegateAgent,
} from './factories/delegate-agent'
import { bindDiagnosticsExport } from './factories/diagnostics-export'
import { bindDiagnosticsRead } from './factories/diagnostics-read'
import type { bindExpertCatalog } from './factories/expert-catalog'
import type {
  BindExpertTaskSetup,
  bindExpertTasks,
} from './factories/expert-tasks'
import {
  bindExpertTurnControls,
  type ExpertTurnControls,
} from './factories/expert-turn'
import {
  createExternalMcpToolAccess,
  type ExternalMcpAuthority,
} from './factories/external-mcp-tool-access'
import { bindInspection } from './factories/inspection'
import type { InspectionPolicy } from './factories/inspection-target'
import {
  bindInteraction,
  type InteractionOptions,
} from './factories/interaction'
import { bindJobDirectory } from './factories/job-directory'
import { bindJobs } from './factories/jobs'
import type { createOutboundMcpTools } from './factories/mcp-tools'
import {
  bindModelCatalog,
  type CatalogPlanResolver,
} from './factories/model-catalog'
import { bindPluginSnapshot } from './factories/plugin-snapshot'
import { bindPresetRegistry } from './factories/preset'
import { bindChatDirectory, chatDirectory } from './factories/preset-directory'
import {
  createResolveToolPolicy,
  type ResolveToolPolicyDependencies,
} from './factories/resolve-tool-policy'
import {
  bindRolloutExport,
  type RolloutExportOptions,
} from './factories/rollout-export'
import {
  bindServiceCatalog,
  type ServiceSources,
} from './factories/service-catalog'
import type { bindSkillCatalog } from './factories/skill-catalog'
import { bindThreadHistoryWatch } from './factories/thread-history-watch'
import { bindThreadListWatch } from './factories/thread-list-watch'
import {
  bindAgentExecutionRead,
  bindThreadTurnLocator,
  bindThreadTurnRead,
} from './factories/thread-turn-read'
import {
  createToolApprovalWaiter,
  type NotifyToolApproval,
  type ToolApprovalLedger,
} from './factories/tool-approval-waiter'
import { bindWorkspaceReadAdmission } from './factories/workspace-read-admission'
import {
  bindWorkspaceReadResult,
  type WorkspaceReadResultOptions,
} from './factories/workspace-read-result'
import { createShutdownTask } from './lifecycle/shutdown-task'

type Drivers = HarnessCoreDependencies['drivers']
type WaitForApproval = ToolExecutorDependencies['waitForApproval']

export type { ExternalMcpAuthority } from './factories/external-mcp-tool-access'

export type CoreBootstrapApprovals = ToolApprovalLedger

export type CoreBootstrapTools = {
  /** 显式开放可信 Host 的单工具任务，借用同一 Executor。 */
  readonly toolTaskLimits?: ToolExecutionLimits
  /** 与 Preset 共用 Boot 时，仅保留 Host 显式声明的根 ToolTask。 */
  readonly fixedToolTaskAgentDefinitionId?: string | readonly string[]
  readonly externalMcp?: ExternalMcpAuthority
  /** 必须由当前 Host 提供权威查询，准备与最终派发共用这一个来源。 */
  readonly readCurrent: ResolveToolPolicyDependencies['readCurrent']
  readonly ledger: Omit<ToolExecutionLedgerDependencies, 'persistence' | 'now'>
  readonly executor: Omit<
    ToolExecutorDependencies,
    | 'clock'
    | 'scheduleDeadline'
    | 'policy'
    | 'ledger'
    | 'waitForApproval'
    | 'hooks'
    | 'observability'
  > & {
    readonly registry: ToolExecutorDependencies['registry'] &
      Partial<ToolRegistry>
  }
  /** Driver 借用同一 SQLite 持久化端口与 Executor，收尾纳入 DriverRun.finished。 */
  readonly createDrivers: (
    executor: ToolExecutor,
    persistence: HarnessPersistence,
    observability: Observability,
    /** Native Loop 借用本 Turn 已固定的步骤 Hook 集合。 */
    stepHooks?: Pick<
      NonNullable<HarnessCoreDependencies['hooks']>,
      'assembleContext' | 'prepareModelRequest'
    >,
    bindExpertTaskSetup?: BindExpertTaskSetup,
    resolvePreset?: NativeLoopDriverDependencies['resolvePreset'],
  ) => Drivers
} & (
  | {
      readonly notifyApproval: NotifyToolApproval
      readonly waitForApproval?: never
    }
  | {
      readonly notifyApproval?: never
      /** 既有 Host 可继续接入自主管理的等待服务。 */
      readonly waitForApproval: (
        approvals: Pick<CoreBootstrapApprovals, 'readApproval'>,
        ...args: Parameters<WaitForApproval>
      ) => ReturnType<WaitForApproval>
    }
)

export type CoreBootstrapOptions = {
  /** 可信 Host 的内部 Agent Job 接纳与维护授权。 */
  readonly jobs?: JobsOptions
  readonly inspection?: InspectionPolicy
  readonly background?: BackgroundPolicy
  /** 显式装配可信 Host 的单选问答工具及访问授权。 */
  readonly interaction?: InteractionOptions
  /** 可选的 Host 租约 owner。静态和 Cordis 工具借用这一实例。 */
  readonly sandbox?: Pick<SandboxService, 'stop' | 'drain'>
  /** 可选的 Host 进程 owner。装配闭包中的工具借用这一实例。 */
  readonly subprocess?: Pick<SubprocessService, 'stop' | 'drain'> &
    Partial<Pick<SubprocessService, 'openStdio'>>
  /** 可选的单轮 ACP Driver 借用同一受控进程服务。 */
  readonly acp?: AcpOptions
  /** 可选技能绑定，Native Loop 与 ToolExecutor 借用同一工具装配。 */
  readonly skills?: Pick<
    ReturnType<typeof bindSkillCatalog>,
    'hostEpoch' | 'bindAdmission'
  >
  /** Profile Preset 的发布权由可信 Host 持有。 */
  readonly presets?: PresetRegistry
  /** 显式配置前台 Browser 委派及其子额度。 */
  readonly delegateAgent?: DelegateAgentOptions
  /** 前台 Browser 懒实例与只读 Tab 授予，静态和 Cordis 共享。 */
  readonly browser?: BrowserOptions
  /** 出站 MCP 由同一 Host 管理接纳、派发和物理 I/O 收尾。 */
  readonly outboundMcp?: ReturnType<typeof createOutboundMcpTools>
  /** 可选的只读专家目录及原工具作用域。 */
  readonly experts?: ReturnType<typeof bindExpertCatalog>
  /** 仅由可信产品配置启用，实际请求仍需逐方法授权。 */
  readonly chatTurn?: true
  readonly serviceSources?: ServiceSources
  readonly expertTasks?: ExpertTaskClientOptions & {
    readonly signedRead?: boolean
    readonly signedCancel?: ExpertAccess['authorization']
    readonly singleSendOnly?: true
  }
  /** 受信 Host 发布的独立只读目录。 */
  readonly pluginCatalog?: PluginCatalog
  /** Boot 为当前 Host 创建一个 controller，并负责其最终排空。 */
  readonly observability?: ObservabilityOptions
  /** 显式启用 Host 内诊断包导出与下载。 */
  readonly diagnosticsExport?: DiagnosticExportStoreOptions
  /** 显式启用公开会话日志导出。 */
  readonly rolloutExport?: RolloutExportOptions
  /** 可选的固定工作区查询，借用本次 Boot 的 SQLite。 */
  readonly workspaceReadResult?: WorkspaceReadResultOptions
  readonly hostEpoch: HarnessCoreDependencies['hostEpoch']
  readonly storage: Omit<
    SqliteStorageOptions,
    'hostEpoch' | 'projector' | 'now'
  >
  readonly core: Omit<
    HarnessCoreDependencies,
    | 'hostEpoch'
    | 'persistence'
    | 'drivers'
    | 'checkStartup'
    | 'observability'
    | 'resolveAdmissionPlan'
  > & {
    /** 借用同一持久化端口检查资格、恢复，退出后 Core 才开放门面。 */
    readonly checkStartup: (
      context: HarnessCoreStartupContext,
      persistence: HarnessPersistence,
      scanStartupTurns: ScanStartupTurns,
    ) => Promise<void>
  } & (
      | {
          readonly modelCatalog: ModelCatalog
          readonly resolveAdmissionPlan: CatalogPlanResolver
        }
      | ({ readonly modelCatalog?: never } & Pick<
          HarnessCoreDependencies,
          'resolveAdmissionPlan'
        >)
    )
} & (
  | { readonly drivers: Drivers; readonly tools?: never }
  | { readonly drivers?: never; readonly tools: CoreBootstrapTools }
)

export type BootstrapShutdownResult =
  | Extract<CoreShutdownResult, { status: 'incomplete' }>
  | (Extract<CoreShutdownResult, { status: 'stopped' }> & {
      readonly diagnostics: ObservabilityDrainResult
    })

export interface CoreBootstrap {
  readonly readAgentExecution: ReturnType<typeof bindAgentExecutionRead> | null
  readonly locateThreadTurn: ReturnType<typeof bindThreadTurnLocator> | null
  readonly readThreadTurn: ReturnType<typeof bindThreadTurnRead> | null
  readonly serviceCatalog: ReturnType<typeof bindServiceCatalog>['controls']
  readonly watchThreadList: ReturnType<typeof bindThreadListWatch>
  readonly watchHistory: ReturnType<typeof bindThreadHistoryWatch>
  readonly readWorkspaceResult: ReturnType<typeof bindWorkspaceReadResult>
  readonly readWorkspaceAdmission: ReturnType<typeof bindWorkspaceReadAdmission>
  readonly readBrowserTurnAdmission: ReturnType<typeof bindBrowserTurnAdmission>
  readonly interruptBrowserTurn: ReturnType<
    typeof bindBrowserTurnInterrupt
  > | null
  readonly readBrowserTurnApproval: ReturnType<
    typeof bindBrowserTurnApprovalRead
  >
  readonly readBrowserTurnApprovalReceipt: ReturnType<
    typeof bindBrowserTurnApprovalReceiptRead
  >
  readonly respondBrowserTurnApproval: ReturnType<
    typeof bindBrowserTurnApprovalResponse
  >
  readonly readBrowserTurnDelegation: ReturnType<
    typeof bindBrowserTurnDelegation
  >['readBrowserTurnDelegation']
  readonly watchBrowserTurnDelegation: ReturnType<
    typeof bindBrowserTurnDelegation
  >['watchBrowserTurnDelegation']
  readonly readBrowserTurnResult: ReturnType<typeof bindBrowserTurnResultRead>
  readonly readBrowserTurnOutline: ReturnType<typeof bindBrowserOutlineRead>
  /** 仅可信 Host 借用。公开 App Server 不发布此入口。 */
  readonly jobs: JobsService | null
  readonly inspection: ReturnType<typeof bindInspection> | null
  readonly background: ReturnType<typeof bindJobDirectory>
  readonly workflows: WorkflowService | null
  /** 与 Jobs 一同装配的可信 Host Goal 入口。 */
  readonly goals: GoalService | null
  /** 可信 Host 通过现有 Workflow 和 Jobs 确认计划。 */
  readonly plans: PlanService | null
  readonly interaction: InteractionService | null
  readonly toolTasks: HarnessCore['owner']['toolTasks'] | null
  readonly chatTurn: ChatTurnControls | null
  readonly expertTurn: ExpertTurnControls | null
  readonly startBrowserTurn: HarnessCore['owner']['startBrowserTurn'] | null
  /** 仅由可信工具装配及 Host 查询借用。 */
  readonly admitLocalDelegation: HarnessCore['owner']['admitLocalDelegation']
  readonly reconcileLocalDelegation: HarnessCore['owner']['reconcileLocalDelegation']
  /** 仅可信连接适配器可取得此独立工具入口。 */
  readonly externalMcp:
    | ReturnType<typeof createExternalMcpToolAccess>['access']
    | null
  /** 已授权的目录只读入口，由 Host 生命周期发布。 */
  readonly listModels: ModelListQuery | null
  readonly readPlugins: PluginsSnapshotQuery | null
  readonly readDiagnostics: DiagnosticsReadQuery | null
  readonly exportDiagnostics: DiagnosticsExportQuery | null
  readonly exportRollout: RolloutExportQuery | null
  readonly downloadArtifact: ArtifactDownload | null
  readonly readStats: ObservabilityController['readStats']
  /** Core 实际装配的静态 Driver 描述。 */
  readonly driverDescriptors: HarnessCore['driverDescriptors']
  readonly facade: HarnessCore['facade']
  /** 仅给可信 Host 的审批服务。Host 在启动后发布此入口，并在关闭前停止接纳。 */
  readonly approvals: CoreBootstrapApprovals | null
  /** 将审批的持久事务收据转换为可交给 App Server 的业务结果。 */
  readonly respondApproval: RuntimeFacade['respondApproval'] | null
  /** Core 保留启动失败和收尾证据，Host 仍持有同一关闭句柄。 */
  readonly start: HarnessCore['start']
  /** 同步关闭 Core 接纳并请求中断，供 Host 在排空传输前调用。 */
  readonly stop: CoreOwner['stop']
  /** Core 确认排空后才关闭 SQLite。未排空时保留原实例供再次核对。 */
  readonly shutdown: (
    options: CoreShutdownOptions,
  ) => Promise<BootstrapShutdownResult>
}

function composeTools(
  tools: CoreBootstrapTools,
  hostEpoch: CoreBootstrapOptions['hostEpoch'],
  persistence: HarnessPersistence,
  clock: HarnessCoreDependencies['clock'],
  scheduleDeadline: HarnessCoreDependencies['scheduleDeadline'],
  ids: HarnessCoreDependencies['ids'],
  hooks: HarnessCoreDependencies['hooks'],
  observability: Observability,
  outboundMcp: CoreBootstrapOptions['outboundMcp'],
  experts: CoreBootstrapOptions['experts'],
  expertTasks: ReturnType<typeof bindExpertTasks> | undefined,
  resolvePreset: NativeLoopDriverDependencies['resolvePreset'],
  delegateAgent: ReturnType<typeof bindDelegateAgent> | undefined,
  browser: ReturnType<typeof bindBrowser> | undefined,
  interaction: ReturnType<typeof bindInteraction> | undefined,
) {
  const access = tools.ledger
  const external = tools.externalMcp
  const ledger = createToolExecutionLedger({
    persistence,
    now: clock.now,
    resolveAccess: access.resolveAccess.bind(access),
    verifyDispatchClaim: (tx, snapshot) =>
      snapshot.origin.source === 'external-mcp'
        ? (external?.verifyDispatchClaim(tx, snapshot) ??
          Promise.resolve(false))
        : access.verifyDispatchClaim(tx, snapshot),
  })
  const executor = tools.executor
  const registry = {
    resolve: executor.registry.resolve.bind(executor.registry),
  }
  const policy = createPolicyService({
    clock,
    registry,
    persistence,
    resolvePolicy: createResolveToolPolicy({
      hostEpoch,
      now: clock.now,
      readCurrent: (request) =>
        request.binding.origin.source === 'external-mcp'
          ? (external?.readCurrent(request) ?? Promise.resolve(null))
          : browser
            ? browser.readCurrent(request)
            : tools.readCurrent(request),
    }),
  })
  const { waitForApproval, approvals } = tools.notifyApproval
    ? createToolApprovalWaiter(
        ledger,
        clock.now,
        tools.notifyApproval.bind(tools),
      )
    : {
        waitForApproval: tools.waitForApproval.bind(
          tools,
          Object.freeze({ readApproval: ledger.readApproval }),
        ),
        approvals: Object.freeze({
          readApproval: ledger.readApproval,
          respondApproval: ledger.respondApproval,
        }),
      }
  const toolExecutor = createToolExecutor({
    registry,
    clock,
    ledger,
    policy,
    scheduleDeadline,
    resolveScope: (...args) => {
      if (interaction?.matches(args[2]))
        return interaction.resolveScope(args[0], args[1])
      if (expertTasks?.matches(args[2]))
        return expertTasks.resolveScope(...args)
      if (browser?.matches(args[2])) return browser.resolveScope(...args)
      if (delegateAgent?.matches(args[2]))
        return delegateAgent.resolveScope(...args)
      return (
        outboundMcp?.resolveScope(...args) ??
        experts?.resolveScope(...args) ??
        executor.resolveScope(...args)
      )
    },
    resolveAction: (...args) => {
      const { reference } = args[0]
      if (interaction?.matches(reference))
        return interaction.resolveAction(...args)
      if (expertTasks?.matches(reference))
        return expertTasks.resolveAction(...args)
      if (browser?.matches(reference)) return browser.resolveAction(...args)
      if (delegateAgent?.matches(reference))
        return delegateAgent.resolveAction(...args)
      return (
        outboundMcp?.resolveAction(...args) ??
        experts?.resolveAction(...args) ??
        executor.resolveAction(...args)
      )
    },
    waitForApproval,
    observability,
    ...(hooks ? { hooks } : {}),
    ...(executor.transformArguments === undefined
      ? {}
      : { transformArguments: executor.transformArguments.bind(executor) }),
    ...(executor.onSettled === undefined
      ? {}
      : { onSettled: executor.onSettled.bind(executor) }),
  })
  const delegatedPreset =
    delegateAgent?.resolvePreset(resolvePreset) ?? resolvePreset
  return {
    toolTask:
      tools.toolTaskLimits &&
      createToolTaskDriver({
        executor: toolExecutor,
        limits: tools.toolTaskLimits,
        nextItemId: ids.nextItemId.bind(ids),
      }),
    mcp: external
      ? createExternalMcpToolAccess(
          hostEpoch,
          external,
          toolExecutor,
          ledger.readAudit,
        )
      : null,
    drivers: tools.createDrivers(
      toolExecutor,
      persistence,
      observability,
      hooks && {
        assembleContext: hooks.assembleContext.bind(hooks),
        prepareModelRequest: hooks.prepareModelRequest.bind(hooks),
      },
      interaction
        ? (base) =>
            interaction.bindTurnSetup(expertTasks?.bindTurnSetup(base) ?? base)
        : expertTasks?.bindTurnSetup,
      browser?.bindPreset(delegatedPreset) ?? delegatedPreset,
    ),
    approvals,
  }
}

function validateCapabilityOwners(options: CoreBootstrapOptions) {
  const { hostEpoch, experts, outboundMcp, skills, pluginCatalog } = options
  if (
    options.serviceSources?.plugins &&
    options.serviceSources.plugins.catalog !== pluginCatalog
  )
    throw new Error('插件目录必须与 Boot 共用同一实例')
  if (
    pluginCatalog &&
    (pluginCatalog.hostEpoch !== hostEpoch ||
      pluginCatalog.registry !== options.tools?.executor.registry)
  )
    throw new Error('插件目录需要同一 Host 的工具注册表')
  if (options.expertTasks && !experts)
    throw new Error('远端任务需要同一 Host 的专家目录')
  if (
    experts &&
    (experts.hostEpoch !== hostEpoch ||
      experts.registry !== options.tools?.executor.registry)
  )
    throw new Error('专家目录需要同一 Host 的工具注册表')
  if (
    outboundMcp &&
    (outboundMcp.hostEpoch !== hostEpoch ||
      outboundMcp.registry !== options.tools?.executor.registry)
  )
    throw new Error('出站 MCP 需要同一 Host 的工具注册表')
  if (skills && (skills.hostEpoch !== hostEpoch || !options.tools))
    throw new Error('技能目录需要同一 Host 的工具装配')
}

/** Preset 接纳和 Driver 借用同一个 Host 的实际模型与工具装配。 */
function configurePresets(
  { presets, hostEpoch, core, tools }: CoreBootstrapOptions,
  acp?: ReturnType<typeof bindAcpDriver>,
) {
  if (!presets)
    return {
      bindThread: () => core.resolveBinding.bind(core),
      bindPlan: undefined,
      resolvePreset: undefined,
    }
  const registry = tools?.executor.registry
  if (
    presets.hostEpoch !== hostEpoch ||
    core.modelCatalog?.hostEpoch !== hostEpoch ||
    !registry?.describe
  )
    throw new Error('Preset 需要同一 Host 的模型目录与实际工具注册表')
  const fixedAgent = tools?.fixedToolTaskAgentDefinitionId
  const fixedIds = typeof fixedAgent === 'string' ? [fixedAgent] : fixedAgent
  if (
    fixedIds &&
    (!fixedIds.length || fixedIds.some((id) => !id) || !tools?.toolTaskLimits)
  )
    throw new Error('固定 ToolTask 需要显式 Agent 和 ToolTask Driver')
  return bindPresetRegistry(
    presets,
    registry.describe.bind(registry),
    acp,
    fixedIds === undefined
      ? undefined
      : {
          agentDefinitionIds: fixedIds,
          resolveBinding: core.resolveBinding.bind(core),
        },
  )
}

/** 模型目录与默认解析共用同一个 Core 接纳入口。 */
function configureModels(
  core: CoreBootstrapOptions['core'],
  bindPlan: Parameters<typeof bindModelCatalog>[3],
  { chatTurn, presets }: CoreBootstrapOptions,
) {
  if (chatTurn && (!presets || !core.modelCatalog))
    throw new Error('普通对话需要本代受信配置目录')
  const chatPresets = chatTurn && presets
  const directory =
    chatPresets && core.modelCatalog
      ? bindChatDirectory(chatPresets, core.modelCatalog)
      : undefined
  const services = core.modelCatalog
    ? bindModelCatalog(
        core.modelCatalog,
        core.callerAccess,
        core.resolveAdmissionPlan.bind(core),
        bindPlan,
        chatPresets
          ? (principal, catalog) =>
              chatDirectory(chatPresets, principal.profileId, catalog).models
          : undefined,
      )
    : {
        listModels: null,
        resolveAdmissionPlan: core.resolveAdmissionPlan.bind(core),
      }
  return { ...services, directory }
}

/** ACP 只在配置了当前 Host 的精确 Preset 与受控双向进程时注册。 */
function configureAcp({
  acp,
  presets,
  subprocess,
  hostEpoch,
  core,
}: CoreBootstrapOptions) {
  if (!acp) return
  if (presets?.hostEpoch !== hostEpoch || !subprocess?.openStdio)
    throw new Error('ACP 需要当前 Host 的 Preset 和受控 stdio 进程')
  return bindAcpDriver(
    acp,
    presets,
    { openStdio: subprocess.openStdio.bind(subprocess) },
    core.ids.nextItemId.bind(core.ids),
    core.limits.maxAssistantTextLength,
  )
}

/** 注册晚于 SQLite 建立，构造失败仍由同一 Boot 回收。 */
function configureDelegateAgent(
  { delegateAgent, presets, tools }: CoreBootstrapOptions,
  register?: RegisterDelegateAgent,
) {
  if (!delegateAgent) return
  const registry = tools?.executor.registry
  if (!presets || !isDelegateRegistry(registry))
    throw new Error('前台委派需要同一 Host 的 Preset 和完整工具注册表')
  const registerTool = register ?? registry.register.bind(registry)
  return {
    registerTool,
    bind: () => bindDelegateAgent(presets, delegateAgent, registerTool),
  }
}

/** Browser 与前台委派借用同一 Host 的注册器与真实资源作用域。 */
function configureBrowser(
  { browser, core, hostEpoch, tools, serviceSources }: CoreBootstrapOptions,
  delegation: ReturnType<typeof configureDelegateAgent>,
) {
  if (!browser) return
  if (
    !delegation ||
    !tools ||
    browser.service.hostEpoch !== hostEpoch ||
    browser.service.scopes !== core.scopeRegistry
  )
    throw new Error('Browser 需要同一 Host 的前台委派和 ScopeRegistry')
  const readCurrent = tools.readCurrent.bind(tools)
  return (
    delegate: ReturnType<typeof bindDelegateAgent> | undefined,
    now: () => number,
  ) => {
    if (!delegate) throw new Error('缺少已登记的前台委派工具')
    return bindBrowser(
      browser,
      delegate,
      delegation.registerTool,
      readCurrent,
      now,
      serviceSources?.plugins?.browserRead,
    )
  }
}

function configureInteraction(
  { interaction, core, hostEpoch, tools }: CoreBootstrapOptions,
  now: () => number,
  scheduleDeadline: HarnessCoreDependencies['scheduleDeadline'],
) {
  if (!interaction) return
  const registry = tools?.executor.registry
  if (!registry?.register) throw new Error('Interaction 需要实际工具注册表')
  if (interaction.scopes !== core.scopeRegistry)
    throw new Error('Interaction 必须与 Core 共用执行作用域注册表')
  const register = registry.register.bind(registry)
  return (persistence: HarnessPersistence) =>
    bindInteraction(interaction, {
      hostEpoch,
      persistence,
      registry: { register },
      now,
      scheduleDeadline,
    })
}

/** Job 启动恢复依赖 Core 已结算所有遗留 Turn。 */
async function assertTurnsRecovered(
  scanStartupTurns: ScanStartupTurns,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const remaining = await scanStartupTurns({ limit: 1 }, { signal })
  if (remaining.targets.length !== 0)
    throw new Error('启动检查后仍有非终态 Turn 待恢复')
}

/** 两类审批入口共用授权和持久回执，连接退出不能中止已经开始的决定事务。 */
function bindApprovalResponse(
  approvals: ReturnType<typeof composeTools>['approvals'] | null,
  callerAccess: HarnessCoreDependencies['callerAccess'],
) {
  const approvalSignal = new AbortController().signal
  return approvals
    ? async (
        caller: Parameters<RuntimeFacade['respondApproval']>[0],
        input: ApprovalRespondParams,
        guard?: ApprovalTargetGuard,
      ): ReturnType<RuntimeFacade['respondApproval']> => {
        const params = ApprovalRespondParamsSchema.parse(input)
        const access = await callerAccess.resolve(caller, {
          method: 'approval/respond',
          params,
        })
        if (!access.ok) return access
        let rejection: ApprovalRejection = HARNESS_ERROR_CODES.STALE_RESOURCE
        const receipt = await approvals.respondApproval(
          access.value.caller,
          params,
          approvalSignal,
          (code) => {
            rejection = code
          },
          guard,
        )
        if (receipt.value) return { ok: true, value: receipt.value }
        if (receipt.status === 'failed') throw new Error('审批持久化失败')
        return {
          ok: false,
          error: {
            message: '审批决定未确认记录',
            data: {
              code:
                receipt.status === 'indeterminate'
                  ? HARNESS_ERROR_CODES.RESULT_INDETERMINATE
                  : rejection,
              retryable: false,
              threadId: params.threadId,
              turnId: params.turnId,
              invocationId: params.invocationId,
              approvalId: params.approvalId,
            },
          },
        }
      }
    : null
}

/** 所有签名 Browser 根入口共用同一份运行时、委派和持久化边界。 */
function bindBrowserTurnControls(
  access: HarnessCoreDependencies['callerAccess'],
  persistence: HarnessPersistence,
  runtime: HarnessCore,
  browser: ReturnType<typeof bindBrowser> | undefined,
  delegateAgent: ReturnType<typeof bindDelegateAgent> | undefined,
  respondApproval: Parameters<typeof bindBrowserTurnApprovalResponse>[0],
  now: () => number,
) {
  return {
    startBrowserTurn: browser
      ? (((principal, params, target) => {
          const { extraction } = target
          if (!extraction)
            return runtime.owner.startBrowserTurn(principal, params, target)
          return runtime.owner.startBrowserTurn(principal, params, {
            ...target,
            readTab: (grant) =>
              browser.accepts(extraction) ? target.readTab(grant) : null,
          })
        }) satisfies HarnessCore['owner']['startBrowserTurn'])
      : null,
    interruptBrowserTurn:
      browser && delegateAgent
        ? bindBrowserTurnInterrupt(
            access,
            persistence,
            runtime.facade.interruptTurn,
          )
        : null,
    readBrowserTurnAdmission: bindBrowserTurnAdmission(
      access,
      persistence,
      browser,
    ),
    readBrowserTurnApproval: bindBrowserTurnApprovalRead(
      access,
      persistence,
      browser,
      delegateAgent,
      now,
    ),
    readBrowserTurnApprovalReceipt: bindBrowserTurnApprovalReceiptRead(
      access,
      persistence,
      browser ? delegateAgent : undefined,
    ),
    respondBrowserTurnApproval: bindBrowserTurnApprovalResponse(
      respondApproval,
      browser,
      delegateAgent,
    ),
    ...bindBrowserTurnDelegation(access, persistence, browser, delegateAgent),
    readBrowserTurnOutline: bindBrowserOutlineRead(
      access,
      persistence,
      browser,
      delegateAgent,
    ),
    readBrowserTurnResult: bindBrowserTurnResultRead(
      access,
      persistence,
      browser,
      delegateAgent,
    ),
  }
}

/** 启用签名检查时禁用原通用 Runtime 和 HTTP 下载旁路。 */
function publicDiagnostics(
  signed: boolean,
  readDiagnostics: DiagnosticsReadQuery | null,
  exportDiagnostics: DiagnosticsExportQuery | null,
  exportRollout: RolloutExportQuery | null,
  downloadArtifact: ArtifactDownload | null,
) {
  return signed
    ? {
        readDiagnostics: null,
        exportDiagnostics: null,
        exportRollout: null,
        downloadArtifact: null,
      }
    : { readDiagnostics, exportDiagnostics, exportRollout, downloadArtifact }
}

/** 只在 Host 装配处持有 SQLite 的关闭权。运行依赖借用同一持久化实例。 */
export async function createCoreBootstrap(
  options: CoreBootstrapOptions,
  /** 插件装配在 Core 排空后撤销注册，SQLite 随后释放。 */
  beforeStorageClose?: () => Promise<void>,
  registerDelegateAgent?: RegisterDelegateAgent,
  mount?: import('./catalog/plugin-lifecycle').OptionalMount,
): Promise<CoreBootstrap> {
  const { hostEpoch, core, sandbox, subprocess, storage: settings } = options
  const serviceDirectory = bindServiceCatalog(
    options.core.callerAccess,
    options.serviceSources,
  )
  const { outboundMcp, experts, skills, pluginCatalog } = options
  const browserService = options.browser?.service
  validateCapabilityOwners(options)
  const acp = configureAcp(options)
  const preset = configurePresets(options, acp)
  const prepareDelegateAgent = configureDelegateAgent(
    options,
    registerDelegateAgent,
  )
  const prepareBrowser = configureBrowser(options, prepareDelegateAgent)
  const readPlugins = pluginCatalog
    ? bindPluginSnapshot(pluginCatalog, core.callerAccess)
    : null
  const clock = { now: core.clock.now.bind(core.clock) }
  const scheduleDeadline = core.scheduleDeadline.bind(core)
  const prepareInteraction = configureInteraction(
    options,
    clock.now,
    scheduleDeadline,
  )
  const storage = await createSqliteStorage({
    ...settings,
    hostEpoch,
    projector: {
      version: CORE_PROJECTOR_VERSION,
      projectEvent,
      projectItemEvent,
    },
    now: () => new Date(clock.now()).toISOString(),
    resolveAccess: settings.resolveAccess.bind(settings),
    nextEventId: settings.nextEventId.bind(settings),
    ...(settings.verifyPreviousHost === undefined
      ? {}
      : { verifyPreviousHost: settings.verifyPreviousHost.bind(settings) }),
  })
  const { persistence } = storage
  let controller: ObservabilityController | undefined
  let rolloutExport: ReturnType<typeof bindRolloutExport> | undefined
  let diagnosticExports:
    | ReturnType<typeof createDiagnosticExportStore>
    | undefined
  let interaction: ReturnType<typeof bindInteraction> | undefined
  let expertTasks: ReturnType<typeof bindExpertTasks> | undefined
  let delegateAgent: ReturnType<typeof bindDelegateAgent> | undefined
  let browser: ReturnType<typeof bindBrowser> | undefined
  let jobs: ReturnType<typeof bindJobs>['owner']
  try {
    delegateAgent = prepareDelegateAgent?.bind()
    browser = prepareBrowser?.(delegateAgent, clock.now)
    const diagnostics = createObservabilityController(
      options.observability,
      clock.now,
    )
    controller = diagnostics
    const recent = diagnostics.readRecentDiagnostics
    const readDiagnostics = recent
      ? bindDiagnosticsRead(core.callerAccess, persistence, recent)
      : null
    if (options.diagnosticsExport && !recent)
      throw new Error('诊断导出需要启用本地 Thread 诊断窗口')
    diagnosticExports = options.diagnosticsExport
      ? createDiagnosticExportStore(options.diagnosticsExport, clock.now)
      : undefined
    const diagnosticExport =
      recent && diagnosticExports
        ? bindDiagnosticsExport(
            core.callerAccess,
            persistence,
            recent,
            diagnosticExports,
          )
        : undefined
    if (options.rolloutExport)
      rolloutExport = bindRolloutExport(
        core.callerAccess,
        persistence,
        options.rolloutExport,
        clock.now,
        !!options.inspection,
      )
    const downloadArtifact = combineArtifactDownloads(
      diagnosticExport?.download,
      rolloutExport?.download,
    )
    // 沿用唯一 SQLite owner，恢复原配置后才能启动发现或接纳新请求。
    await experts?.restoreSettings?.(persistence)
    if (options.expertTasks)
      expertTasks = experts?.bindTasks({
        persistence,
        client: options.expertTasks,
        singleSendOnly: options.expertTasks.singleSendOnly === true,
        signedRead: options.expertTasks.signedRead === true,
        signedCancel: options.expertTasks.signedCancel,
        now: clock.now,
      })
    interaction = prepareInteraction?.(persistence)
    const remoteTasks = expertTasks
    const {
      drivers: baseDrivers,
      approvals,
      mcp,
      toolTask,
    } = options.tools
      ? composeTools(
          options.tools,
          hostEpoch,
          persistence,
          clock,
          scheduleDeadline,
          core.ids,
          core.hooks,
          diagnostics.observability,
          outboundMcp,
          experts,
          remoteTasks,
          preset.resolvePreset,
          delegateAgent,
          browser,
          interaction,
        )
      : {
          drivers: options.drivers,
          approvals: null,
          mcp: null,
          toolTask: undefined,
        }
    const drivers = baseDrivers.concat(
      [acp, toolTask].filter((driver) => driver !== undefined),
    )
    const checkStartup = core.checkStartup.bind(core)
    const respondApproval = bindApprovalResponse(approvals, core.callerAccess)
    const { modelCatalog: _modelCatalog, ...runtimeCore } = core
    const resolve = configureModels(core, preset.bindPlan, options)
    const baseAdmission = skills
      ? skills.bindAdmission(resolve.resolveAdmissionPlan)
      : resolve.resolveAdmissionPlan
    const expertAdmission =
      experts?.bindAdmission(baseAdmission) ?? baseAdmission
    const taskAdmission =
      remoteTasks?.bindAdmission(expertAdmission) ?? expertAdmission
    const toolAdmission =
      outboundMcp?.bindAdmission(taskAdmission) ?? taskAdmission
    const runtime = createHarnessCore({
      ...runtimeCore,
      observability: diagnostics.observability,
      hostEpoch,
      clock,
      persistence,
      drivers,
      scheduleDeadline,
      resolveBinding: preset.bindThread(drivers),
      resolveAdmissionPlan:
        browser?.bindAdmission(toolAdmission) ?? toolAdmission,
      resolveOwnerScope: core.resolveOwnerScope.bind(core),
      authorizeDispatch: core.authorizeDispatch.bind(core),
      verifySettlement: core.verifySettlement.bind(core),
      ...(core.verifyWait === undefined
        ? {}
        : { verifyWait: core.verifyWait.bind(core) }),
      async checkStartup(context) {
        const { scanStartupTurns } = storage.owner
        await checkStartup(context, persistence, scanStartupTurns)
        await assertTurnsRecovered(scanStartupTurns, context.signal)
        await jobs?.reconcile(context.signal)
        await options.serviceSources?.plugins?.initialize(
          persistence,
          browserService,
          { ...(mount && { mount }), ...(core.hooks && { hooks: core.hooks }) },
        )
        await serviceDirectory.start()
      },
    })
    const orchestration = bindJobs(
      options.jobs,
      hostEpoch,
      clock.now,
      storage,
      runtime,
      toolTask !== undefined,
      !!options.background,
    )
    jobs = orchestration.owner
    delegateAgent?.attach(runtime.owner)
    const closePlugins = [
      serviceDirectory.controls,
      beforeStorageClose,
      delegateAgent,
      browserService,
      core.hooks,
      mcp,
      outboundMcp,
      experts,
      sandbox,
      subprocess,
      acp,
      jobs,
      interaction,
    ].some(Boolean)
      ? createShutdownTask(async () => {
          await serviceDirectory.drain()
          await jobs?.drain()
          await interaction?.drain()
          // 观察者独立于 Turn 结算，但必须在插件及 SQLite 释放前确认退出。
          await mcp?.drain()
          await outboundMcp?.drain()
          await experts?.drain()
          await remoteTasks?.drain()
          await core.hooks?.drain()
          await sandbox?.drain()
          await acp?.dispose()
          await subprocess?.drain()
          await browserService?.drain()
          browser?.dispose()
          delegateAgent?.dispose()
          await beforeStorageClose?.()
        }, clock.now)
      : null
    return Object.freeze<CoreBootstrap>({
      jobs: orchestration.jobs,
      inspection: bindInspection(
        core.callerAccess,
        persistence,
        options.inspection,
        options.background,
        {
          read: readDiagnostics,
          diagnostic: diagnosticExport,
          rollout: rolloutExport,
        },
        clock.now,
      ),
      background: bindJobDirectory(
        core.callerAccess,
        persistence,
        options.background,
        orchestration.jobs,
        orchestration.workflows,
        clock.now,
      ),
      workflows: orchestration.workflows,
      goals: orchestration.goals,
      plans: orchestration.plans,
      interaction: interaction?.service ?? null,
      toolTasks: toolTask ? runtime.owner.toolTasks : null,
      chatTurn: bindChatTurnControls(
        core.callerAccess,
        persistence,
        runtime,
        resolve.directory,
      ),
      expertTurn: bindExpertTurnControls(
        core.callerAccess,
        persistence,
        runtime,
        expertTasks,
        respondApproval,
        clock.now,
        options.serviceSources?.plugins?.watchPresentation,
      ),
      ...bindBrowserTurnControls(
        core.callerAccess,
        persistence,
        runtime,
        browser,
        delegateAgent,
        respondApproval,
        clock.now,
      ),
      readAgentExecution: bindAgentExecutionRead(
        core.callerAccess,
        persistence,
      ),
      locateThreadTurn: bindThreadTurnLocator(core.callerAccess, persistence),
      readThreadTurn: bindThreadTurnRead(core.callerAccess, persistence),
      serviceCatalog: serviceDirectory.controls,
      watchThreadList: bindThreadListWatch(core.callerAccess, persistence),
      watchHistory: bindThreadHistoryWatch(core.callerAccess, persistence),
      readWorkspaceAdmission: bindWorkspaceReadAdmission(
        core.callerAccess,
        persistence,
        options.workspaceReadResult,
      ),
      readWorkspaceResult: bindWorkspaceReadResult(
        core.callerAccess,
        persistence,
        options.workspaceReadResult,
      ),
      admitLocalDelegation: runtime.owner.admitLocalDelegation,
      reconcileLocalDelegation: runtime.owner.reconcileLocalDelegation,
      listModels: resolve.listModels,
      readPlugins,
      ...publicDiagnostics(
        !!options.inspection,
        readDiagnostics,
        diagnosticExport?.create ?? null,
        rolloutExport?.create ?? null,
        downloadArtifact,
      ),
      externalMcp: mcp?.access ?? null,
      readStats: diagnostics.readStats,
      facade: runtime.facade,
      driverDescriptors: runtime.driverDescriptors,
      approvals,
      respondApproval,
      start() {
        const task = runtime.start()
        void task.then(
          () => {
            jobs?.start()
            interaction?.start()
            mcp?.start()
          },
          () => {},
        )
        return task
      },
      stop() {
        jobs?.stop()
        interaction?.stop()
        rolloutExport?.stop()
        diagnosticExports?.stop()
        serviceDirectory.stop()
        pluginCatalog?.stop()
        mcp?.stop()
        outboundMcp?.stop()
        remoteTasks?.stop()
        experts?.stop()
        sandbox?.stop()
        subprocess?.stop()
        browserService?.stop()
        runtime.owner.stop()
      },
      async shutdown(shutdownOptions) {
        jobs?.stop()
        interaction?.stop()
        rolloutExport?.stop()
        diagnosticExports?.stop()
        serviceDirectory.stop()
        pluginCatalog?.stop()
        mcp?.stop()
        outboundMcp?.stop()
        remoteTasks?.stop()
        experts?.stop()
        sandbox?.stop()
        subprocess?.stop()
        browserService?.stop()
        const result = await runtime.owner.shutdown(shutdownOptions)
        if (result.status === 'stopped') {
          if (closePlugins) {
            const closed = await closePlugins(shutdownOptions)
            if (closed.status === 'incomplete') {
              if (closed.reason === 'close-failed') throw closed.cause
              return {
                status: 'incomplete',
                reason: closed.reason,
                snapshot: result.snapshot,
              }
            }
          }
          await storage.owner.close()
          // 权威事实和 SQLite 已收尾；单列诊断结果，保留后续等待原关闭的能力。
          return {
            ...result,
            diagnostics: await diagnostics.shutdown(shutdownOptions),
          }
        }
        return result
      },
    })
  } catch (cause) {
    jobs?.stop()
    interaction?.stop()
    browser?.dispose()
    delegateAgent?.dispose()
    rolloutExport?.stop()
    diagnosticExports?.stop()
    // 构造阶段还未启动 Core。已取得的 SQLite 资格在这里回收。
    try {
      serviceDirectory.stop()
      pluginCatalog?.stop()
      outboundMcp?.stop()
      expertTasks?.stop()
      experts?.stop()
      browserService?.stop()
      try {
        // 构造失败时没有已接纳 Turn，连接清理故障不占留 SQLite。
        await storage.owner.close()
      } finally {
        await Promise.all([
          serviceDirectory.drain(),
          outboundMcp?.drain(),
          experts?.drain(),
          expertTasks?.drain(),
          browserService?.drain(),
          acp?.dispose(),
        ])
      }
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        'Core 装配和 SQLite 回收均失败',
        {
          cause,
        },
      )
    } finally {
      if (controller) {
        // 使用控制器的时钟计算期限，同时限制异常时钟下的真实等待。
        const rollbackLimit = 30_000
        await controller.shutdown({
          signal: AbortSignal.timeout(rollbackLimit),
          deadlineAt: Math.min(
            Number.MAX_SAFE_INTEGER,
            controller.readStats().observedAt + rollbackLimit,
          ),
        })
      }
    }
    throw cause
  }
}
