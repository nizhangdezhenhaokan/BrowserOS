import { randomUUID } from 'node:crypto'
import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import {
  createMcpDirectory,
  type McpDirectoryOptions,
  mcpDiscoverScope,
  mcpListScope,
} from '@browseros/harness-boot/factories/mcp-directory'
import {
  createPluginDirectory,
  type PluginDirectoryOptions,
} from '@browseros/harness-boot/factories/plugin-directory'
import { createReadCurrentToolPolicy } from '@browseros/harness-boot/factories/read-current-tool-policy'
import {
  createSkillDirectory,
  type SkillDirectoryOptions,
  skillListScope,
  skillReadScope,
} from '@browseros/harness-boot/factories/skill-directory'
import { createVerifyDispatchClaim } from '@browseros/harness-boot/factories/verify-dispatch-claim'
import {
  type CallerAccessMethod,
  type CallerAccessTarget,
  createCallerAccess,
} from '@browseros/harness-core/access/caller-access'
import { TOOL_TASK_CAPABILITIES } from '@browseros/harness-core/drivers/tool-task-driver'
import { CORE_PROJECTOR_VERSION } from '@browseros/harness-core/events/project-event'
import {
  createScopeRegistry,
  type ScopeRegistry,
} from '@browseros/harness-core/scopes/scope-registry'
import { toolBoundaryRejection } from '@browseros/harness-core/tools/tool-executor'
import { createToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { ExecutionResources } from '@browseros/harness-core-api/execution-context'
import {
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_READ_AGENT,
} from '@browseros/harness-core-api/ports/expert-task'
import { createWorkspaceReadService } from '@browseros/harness-fs/service'
import { createWorkspaceReadTool } from '@browseros/harness-fs/tools/read-text'
import { AgentExecutionParamsSchema } from '@browseros/harness-protocol/app/agent-execution'
import { WORKFLOW_TOOL_AGENT } from '@browseros/harness-protocol/app/thread'
import {
  ThreadTurnLocateParamsSchema,
  ThreadTurnReadParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import { sameNativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import type { NativeClientControlOptions } from './native-control-plane'
import {
  configCandidatesAuthorization,
  configChangeReadAuthorization,
  configChangeWriteAuthorization,
} from './native-expert-config-change'
import { refreshAuthorization } from './native-expert-refresh'
import {
  candidateAuthorization,
  registrationReadAuthorization,
  registrationWriteAuthorization,
} from './native-expert-registration'
import {
  settingsReadAuthorization,
  settingsWriteAuthorization,
} from './native-expert-settings'
import {
  registrationListAuthorization,
  unregistrationReadAuthorization,
  unregistrationWriteAuthorization,
} from './native-expert-unregistration'
import type { NativeExpertDiscovery } from './native-host'
import type { NativeLaunchConfig } from './native-launch-config'
import {
  createNativeProductLoop,
  type NativeProductBrowserOptions,
} from './native-product-browser'
import {
  chatAuthorization,
  type NativeProductChatOptions,
} from './native-product-chat-config'
import {
  inspectionGrant,
  inspectionOptions,
  inspectionStorage,
  type NativeInspection,
} from './native-product-diagnostics'
import type { NativeProductExpertOptions } from './native-product-expert-config'
import { expertManagementPolicy } from './native-product-expert-task'
import { expertSendPolicy } from './native-product-expert-turn'
import {
  createNativeProductExperts,
  directoryAuthorization,
  expertCancelAuthorization,
  expertReadAuthorization,
  expertSendAuthorization,
} from './native-product-experts'
import {
  backgroundGrant,
  backgroundStorage,
  jobAuthorization,
  type NativeProductJobs,
  nativeJobs,
} from './native-product-jobs-config'
import {
  allowsStatistics,
  registerStatistics,
  statisticsGrant,
} from './native-product-workflow'
import type { NativeBrowserGatewayOptions } from './native-stdio'
import { createNativeWorkspace, type NativeWorkspace } from './native-workspace'
import {
  createNativeWorkspaceTask,
  isNativeWorkspaceThread,
  NATIVE_WORKSPACE_AGENT,
  type NativeWorkspaceTaskFactory,
  nativeWorkspaceFailure,
} from './native-workspace-task'

const authorization = {
  scopeId: 'native-profile-read',
  policyRevision: 'native-product-v1',
}

const threadDirectory = {
  scopeId: 'native-root-metadata',
  policyRevision: 'native-product-v1',
}

// 用 JSON 编码完整目标，避免 Thread 和 Turn 标识中的分隔符产生歧义。
const executionPrefix = 'native-agent-execution:'
const threadTurnPrefix = 'native-root-turn:'
const threadLocatorPrefix = 'native-root-locator:'

// 正文和目录使用独立的授权引用。一次授权只能解析为原 Thread 的投影读取。
const historyScopes = {
  'history/read': { prefix: 'native-root-history:', type: 'root-history' },
  'history/watch': {
    prefix: 'native-root-history-watch:',
    type: 'root-history-watch',
  },
} as const

/** 状态按原轮次绑定，历史只绑定原 Thread。二者都要求显式引用水位。 */
function threadReadGrant(
  operation: Extract<
    CallerAccessTarget,
    {
      method:
        | 'agent/execution/read'
        | 'thread/turn/read'
        | 'thread/turn/locate'
        | 'history/read'
        | 'history/watch'
    }
  >,
) {
  if (!operation.target.throughSeq) return { allowed: false } as const
  const scopeId =
    operation.method === 'agent/execution/read'
      ? executionPrefix + JSON.stringify(operation.target)
      : operation.method === 'thread/turn/locate'
        ? threadLocatorPrefix + JSON.stringify(operation.target)
        : operation.method === 'thread/turn/read'
          ? threadTurnPrefix + JSON.stringify(operation.target)
          : historyScopes[operation.method].prefix + operation.target.threadId
  return {
    allowed: true,
    authorization: { scopeId, policyRevision: threadDirectory.policyRevision },
  } as const
}

function authorizedThreadRead({
  access,
  authorization: { scopeId, policyRevision },
}: {
  access: 'read' | 'write'
  authorization: typeof threadDirectory
}) {
  if (access !== 'read' || policyRevision !== threadDirectory.policyRevision)
    return
  if (scopeId === threadDirectory.scopeId)
    return { type: 'root-metadata' } as const
  if (scopeId.startsWith(threadLocatorPrefix)) {
    const target = ThreadTurnLocateParamsSchema.parse(
      JSON.parse(scopeId.slice(threadLocatorPrefix.length)),
    )
    return { type: 'root-locator' as const, ...target }
  }
  if (scopeId.startsWith(executionPrefix)) {
    const target = AgentExecutionParamsSchema.parse(
      JSON.parse(scopeId.slice(executionPrefix.length)),
    )
    return { type: 'root-turn' as const, ...target }
  }
  if (scopeId.startsWith(threadTurnPrefix)) {
    const target = ThreadTurnReadParamsSchema.parse(
      JSON.parse(scopeId.slice(threadTurnPrefix.length)),
    )
    return { type: 'root-turn' as const, ...target }
  }
  for (const { prefix, type } of Object.values(historyScopes)) {
    if (!scopeId.startsWith(prefix)) continue
    const threadId = scopeId.slice(prefix.length)
    if (threadId) return { type, threadId }
  }
  return undefined
}

const readDriver = {
  kind: 'tool-task',
  capabilities: TOOL_TASK_CAPABILITIES,
} as const
const allowed = { ok: true, value: null } as const
const denied = () =>
  nativeWorkspaceFailure(
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    '工作区工具任务权限已失效',
  )
const staleWorkspace = () =>
  nativeWorkspaceFailure(HARNESS_ERROR_CODES.STALE_RESOURCE, '工作区授予已失效')

export type { NativeProductBrowserOptions } from './native-product-browser'

/** 显式区分纯文本路由和业务模型。专家执行仍须拥有原来的 Browser 或专家模型。 */
function selectLoopRoutes(
  principal: NativeProductChatOptions['profileBinding'],
  browserOptions: NativeProductBrowserOptions | undefined,
  expertOptions: NativeProductExpertOptions | undefined,
  expertDiscovery: ReturnType<typeof createNativeProductExperts> | undefined,
  expertOnlyModel: NativeProductBrowserOptions | undefined,
  chatOptions: NativeProductChatOptions | undefined,
) {
  const tasks = expertDiscovery?.taskClient
  const chat =
    chatOptions &&
    sameNativeProfileBinding(principal, chatOptions.profileBinding)
      ? chatOptions.model
      : undefined
  const taskModel = browserOptions ?? (tasks && expertOnlyModel)
  const modelOptions = taskModel ?? chat
  const send = tasks && taskModel && expertDiscovery.canSend
  const readSendPolicy = send && expertSendPolicy(send)
  const readExpert =
    send && expertOptions?.taskReadGrants.length
      ? expertManagementPolicy('read', expertDiscovery.canReadTask)
      : undefined
  const cancelExpert =
    send && expertOptions?.taskCancelGrants.length
      ? expertManagementPolicy('cancel', expertDiscovery.canCancelTask)
      : undefined
  const managementAgent = cancelExpert
    ? EXPERT_TASK_CONTROL_AGENT
    : readExpert
      ? EXPERT_TASK_READ_AGENT
      : undefined
  return {
    tasks,
    chat,
    modelOptions,
    send,
    readSendPolicy,
    readExpert,
    cancelExpert,
    managementAgent,
  }
}

function fixedTools(
  managementAgent: string | undefined,
  jobs: NativeProductJobs | undefined,
) {
  return [
    NATIVE_WORKSPACE_AGENT,
    ...(managementAgent ? [managementAgent] : []),
    ...(jobs?.statistics ? [WORKFLOW_TOOL_AGENT] : []),
  ]
}
function taskPlanPermission(flow: boolean, query: boolean, control: boolean) {
  if (flow)
    return { revision: 'native-workflow-statistics-v1', grant: statisticsGrant }
  if (control)
    return {
      revision: 'native-expert-task-control-v1',
      grant: expertCancelAuthorization,
    }
  if (query)
    return {
      revision: 'native-expert-task-read-v1',
      grant: expertReadAuthorization,
    }
  return { revision: 'native-workspace-read-v1', grant: authorization }
}
function jobsScopes(jobs: NativeProductJobs | undefined) {
  return jobs
    ? [jobAuthorization, ...(jobs.statistics ? [statisticsGrant] : [])]
    : []
}
function jobOptions(jobs: NativeProductJobs | undefined, hostEpoch: string) {
  return jobs ? { background: jobs, jobs: nativeJobs(jobs, hostEpoch) } : {}
}
type ProductServices = {
  /** null 表示受信启动方指定了清单，但当前身份未取得可用策略。 */
  plugins?: PluginDirectoryOptions | null
  inspection?: NativeInspection
  jobs?: NativeProductJobs
  skills?: SkillDirectoryOptions
  mcp?: McpDirectoryOptions
}
function createProfileServices(
  principal: SkillDirectoryOptions['principal'],
  owners: Parameters<typeof createMcpDirectory>[0],
  options?: ProductServices,
  presentation?: NonNullable<
    ReturnType<typeof createNativeProductExperts>
  >['presentation'],
) {
  const jobs =
    options?.jobs && sameNativeProfileBinding(principal, options.jobs.principal)
      ? registerStatistics(options.jobs, owners.registry)
      : undefined
  const inspection =
    options?.inspection &&
    sameNativeProfileBinding(principal, options.inspection.principal)
      ? options.inspection
      : undefined
  const skills = options?.skills
  const mcp = options?.mcp
  const plugins = options?.plugins
  return {
    plugins:
      plugins && sameNativeProfileBinding(principal, plugins.principal)
        ? createPluginDirectory(
            owners.hostEpoch,
            owners.registry,
            plugins,
            presentation,
          )
        : plugins === undefined
          ? undefined
          : null,
    inspection,
    jobs,
    skills:
      skills && sameNativeProfileBinding(principal, skills.principal)
        ? createSkillDirectory(owners.hostEpoch, skills)
        : undefined,
    mcp:
      mcp && sameNativeProfileBinding(principal, mcp.principal)
        ? createMcpDirectory(owners, mcp)
        : undefined,
  }
}

function serviceOptions({
  plugins,
  mcp,
  skills,
}: Pick<
  ReturnType<typeof createProfileServices>,
  'plugins' | 'mcp' | 'skills'
>) {
  if (plugins === undefined && !mcp && !skills) return {}
  return {
    ...(plugins && { pluginCatalog: plugins.catalog }),
    serviceSources: {
      ...(plugins !== undefined && { plugins }),
      ...(mcp && { mcp }),
      ...(skills && { skills }),
    },
    ...(mcp && { outboundMcp: mcp.outbound }),
  }
}

/** 业务范围由当前 Profile 固定，SQLite owner 仍走原启动和退出流程。 */
export function createNativeProductOptions(
  { database, identity: { profileBinding }, extensionId }: NativeLaunchConfig,
  browserOptions?: NativeProductBrowserOptions,
  expertOptions?: NativeProductExpertOptions,
  expertOnlyModel?: NativeProductBrowserOptions,
  chatOptions?: NativeProductChatOptions,
  services?: ProductServices,
): {
  bootstrap: CoreBootstrapOptions & {
    core: { scopeRegistry: ScopeRegistry }
  }
  clientControl: NativeClientControlOptions
  workspace: NativeWorkspace
  workspaceTask: NativeWorkspaceTaskFactory
  browserGateway?: NativeBrowserGatewayOptions
  expertDiscovery?: NativeExpertDiscovery
} {
  const principal = Object.freeze({ ...profileBinding })
  const hostEpoch = randomUUID()
  const scopes = createScopeRegistry(hostEpoch)
  const sandbox = createSandboxService({ hostEpoch, scopes })
  const service = createWorkspaceReadService({
    hostEpoch,
    now: Date.now,
    sandbox,
  })
  const workspace = createNativeWorkspace({
    hostEpoch,
    principal,
    authorization,
    service,
  })
  const caller = { type: 'internal', hostEpoch, principal } as const
  const scope = <A extends 'read' | 'write'>(access: A) => ({
    hostEpoch,
    principal,
    authorization,
    access,
  })
  const activeWorkspace = (resource: ExecutionResources['workspace']) =>
    resource?.namespace === 'workspace' &&
    workspace.isCurrent(resource.resourceId)
  const isOwner = (value: { hostEpoch: string; principal: typeof principal }) =>
    value.hostEpoch === hostEpoch &&
    sameNativeProfileBinding(principal, value.principal)
  const scheduleDeadline: CoreBootstrapOptions['core']['scheduleDeadline'] = (
    at,
    due,
  ) => {
    const timer = setTimeout(due, Math.max(0, at - Date.now()))
    return () => clearTimeout(timer)
  }
  const readTool = createWorkspaceReadTool(service, toolBoundaryRejection)
  const registry = createToolRegistry()
  const expertDiscovery =
    expertOptions &&
    createNativeProductExperts(expertOptions, {
      hostEpoch,
      principal,
      registry,
      scopes,
    })
  const { skills, mcp, plugins, jobs, inspection } = createProfileServices(
    principal,
    { hostEpoch, registry, scopes },
    services,
    expertDiscovery?.presentation,
  )
  const {
    tasks,
    chat,
    modelOptions,
    send,
    readSendPolicy,
    readExpert,
    cancelExpert,
    managementAgent,
  } = selectLoopRoutes(
    principal,
    browserOptions,
    expertOptions,
    expertDiscovery,
    expertOnlyModel,
    chatOptions,
  )
  function managementPolicy(scopeId: string) {
    if (scopeId === expertReadAuthorization.scopeId) return readExpert
    if (scopeId === expertCancelAuthorization.scopeId) return cancelExpert
    return undefined
  }
  const taskScopes = [
    ...jobsScopes(jobs),
    ...(chat ? [chatAuthorization] : []),
    ...(send ? [expertSendAuthorization] : []),
    ...(readExpert ? [expertReadAuthorization] : []),
    ...(cancelExpert ? [expertCancelAuthorization] : []),
  ]
  function productTaskScope(scope: Parameters<typeof authorizedThreadRead>[0]) {
    if (
      inspectionStorage(inspection, scope) ||
      backgroundStorage(jobs, scope.authorization)
    )
      return { type: 'profile' } as const
    const threadRead = authorizedThreadRead(scope)
    if (threadRead) return threadRead
    if (
      taskScopes.some(
        ({ scopeId, policyRevision }) =>
          scope.authorization.scopeId === scopeId &&
          scope.authorization.policyRevision === policyRevision,
      )
    )
      return { type: 'profile' } as const

    return undefined
  }
  const primary = modelOptions ?? jobs?.model
  const loop =
    primary &&
    createNativeProductLoop(primary, {
      ...(jobs?.model && { jobs }),
      hostEpoch,
      principal,
      authorization,
      scopes,
      scheduleDeadline,
      ...(send && { canSend: send }),
      browserEnabled: !!browserOptions,
      ...(plugins?.browserRead && {
        browserReadTool: plugins.browserRead.name,
      }),
      ...(chat && {
        chat,
        ...(chatOptions?.alternate && { alternate: chatOptions.alternate }),
      }),
    })
  const browser = browserOptions && loop
  // 仅在核实本次签名连接身份后按方法授予独立范围，管理写许可不用于执行工具。
  function connectionScope(
    method: CallerAccessMethod,
    access: 'read' | 'write',
  ) {
    const inspect = access === 'read' && inspectionGrant(inspection, method)
    if (inspect) return inspect
    const background = backgroundGrant(jobs, method)
    if (background) return background
    switch (method) {
      case 'chat/turn/thread/create':
      case 'chat/turn/start':
        return access === 'write' && chat ? chatAuthorization : undefined
      case 'chat/turn/admission':
        return access === 'read' && chat ? chatAuthorization : undefined
      case 'expert/task/cancel':
      case 'expert/task/cancel/approval/respond':
        return cancelExpert && expertCancelAuthorization
      case 'expert/task/read':
        // 取消可单独授权。只读快照不授予发起 GetTask 的权利。
        return readExpert
          ? expertReadAuthorization
          : cancelExpert && expertCancelAuthorization
      case 'expert/task/refresh':
        return readExpert && expertReadAuthorization
      case 'expert/turn/watch':
        return access === 'read' && send ? expertSendAuthorization : undefined
      case 'expert/turn/capability':
      case 'expert/turn/thread/create':
      case 'expert/turn/start':
      case 'expert/turn/admission':
      case 'expert/turn/read':
      case 'expert/turn/approval/respond':
      case 'expert/turn/interrupt':
        return send ? expertSendAuthorization : undefined
    }
    return (
      plugins?.grant(method, access) ??
      serviceScope(method, access) ??
      directoryScope(method, access)
    )
  }
  function serviceScope(method: CallerAccessMethod, access: 'read' | 'write') {
    if (method === 'mcp/discover')
      return access === 'write' && mcp?.canDiscover()
        ? mcpDiscoverScope
        : undefined
    if (access !== 'read') return
    switch (method) {
      case 'mcp/list':
        return mcp?.enabled() ? mcpListScope : undefined
      case 'skill/list':
        return skills?.enabled() ? skillListScope : undefined
      case 'skill/read':
        return skills?.canRead() ? skillReadScope : undefined
      case 'service/catalog/watch':
        return skills?.enabled() || mcp?.enabled() || plugins?.enabled()
          ? { scopeId: 'native-service-watch', policyRevision: '1' }
          : undefined
      case 'model/list':
      case 'preset/list':
        return chat
          ? { scopeId: 'native-chat-directory', policyRevision: '1' }
          : undefined
    }
    return undefined
  }
  function directoryScope(
    method: CallerAccessMethod,
    access: 'read' | 'write',
  ) {
    if (access === 'read') {
      switch (method) {
        case 'thread/list/watch':
          // 仅凭此许可不能打开任何 SQLite 读写视图。观察者另取原目录元数据范围。
          return {
            scopeId: 'native-root-metadata-watch',
            policyRevision: threadDirectory.policyRevision,
          }
        case 'thread/list':
        case 'thread/read':
          return threadDirectory
        case 'agent/list':
          return expertDiscovery ? directoryAuthorization : authorization
        case 'agent/expert/skills/read':
          return expertDiscovery && directoryAuthorization
        case 'agent/expert/settings/read':
          return expertDiscovery && settingsReadAuthorization
        case 'agent/expert/candidates/read':
          return expertDiscovery?.registration && candidateAuthorization
        case 'agent/expert/registration/read':
          return expertDiscovery?.registration && registrationReadAuthorization
        case 'agent/expert/registration/list':
          return (
            expertDiscovery?.registration?.removal &&
            registrationListAuthorization
          )
        case 'agent/expert/config/candidates/read':
          return (
            expertDiscovery?.registration?.config &&
            configCandidatesAuthorization
          )
        case 'agent/expert/config/change/read':
          return (
            expertDiscovery?.registration?.config &&
            configChangeReadAuthorization
          )
        case 'agent/expert/unregistration/read':
          return (
            expertDiscovery?.registration?.removal &&
            unregistrationReadAuthorization
          )
      }
    } else if (expertDiscovery) {
      switch (method) {
        case 'agent/discovery/refresh':
          return refreshAuthorization
        case 'agent/expert/register':
          return expertDiscovery.registration && registrationWriteAuthorization
        case 'agent/expert/config/change':
          return (
            expertDiscovery.registration?.config &&
            configChangeWriteAuthorization
          )
        case 'agent/expert/unregister':
          return (
            expertDiscovery.registration?.removal &&
            unregistrationWriteAuthorization
          )
        case 'agent/expert/enabled/set':
          return settingsWriteAuthorization
      }
    }
    return undefined
  }
  const registration = registry.register(
    {
      scopeId: NATIVE_WORKSPACE_AGENT,
      ownerId: NATIVE_WORKSPACE_AGENT,
      namespace: 'workspace',
      toolName: readTool.toolName,
      revision: '1',
      schemaVersion: 1,
      description: readTool.description,
      inputSchema: readTool.inputSchema,
      outputSchema: readTool.outputSchema,
      effects: readTool.effects,
      requiredCapabilities: [],
      concurrencyKey: null,
      idempotency: 'none',
      timeoutMs: 5_000,
    },
    readTool,
    NATIVE_WORKSPACE_AGENT,
  )
  const verifyClaim = createVerifyDispatchClaim(scopes)
  return {
    ...(expertDiscovery && { expertDiscovery }),
    ...(browser && { browserGateway: browser.browserGateway }),
    workspace,
    workspaceTask: (
      getFacade,
      getToolTasks,
      getWorkspaceResult,
      getWorkspaceAdmission,
    ) =>
      createNativeWorkspaceTask(
        caller,
        registration.descriptor.reference,
        getFacade,
        getToolTasks,
        getWorkspaceResult,
        getWorkspaceAdmission,
        workspace.readCurrent,
      ),
    bootstrap: {
      hostEpoch,
      ...jobOptions(jobs, hostEpoch),
      ...inspectionOptions(inspection),
      ...serviceOptions({ mcp, skills, plugins }),
      sandbox,
      ...(expertDiscovery && { experts: expertDiscovery.experts }),
      ...(loop && { presets: loop.presets }),
      ...(chat && { chatTurn: true as const }),
      ...(browser && { delegateAgent: browser.delegateAgent }),
      ...(send &&
        tasks && {
          expertTasks: {
            ...tasks,
            singleSendOnly: true,
            signedRead: !!readExpert,
            ...(cancelExpert && { signedCancel: expertCancelAuthorization }),
          },
        }),
      workspaceReadResult: {
        tool: registration.descriptor.reference,
        isWorkspaceThread: isNativeWorkspaceThread,
        isWorkspaceCurrent: workspace.isCurrent,
      },
      storage: {
        path: database,
        journalMode: 'wal',
        busyTimeoutMs: 0,
        async resolveAccess(scope, options) {
          options?.signal?.throwIfAborted()
          if (!isOwner(scope))
            throw new Error('Native Host storage access denied')
          if (plugins?.storage(scope)) return { type: 'plugin-settings' }
          const read = productTaskScope(scope)
          if (read) return read
          const registration =
            scope.access === 'write'
              ? registrationWriteAuthorization
              : registrationReadAuthorization
          if (
            expertDiscovery?.registration &&
            scope.authorization.scopeId === registration.scopeId &&
            scope.authorization.policyRevision === registration.policyRevision
          )
            return { type: 'expert-registration' }
          const change =
            scope.access === 'write'
              ? configChangeWriteAuthorization
              : configChangeReadAuthorization
          if (
            expertDiscovery?.registration?.config &&
            scope.authorization.scopeId === change.scopeId &&
            scope.authorization.policyRevision === change.policyRevision
          )
            return { type: 'expert-config-change' }
          const removal =
            scope.access === 'write'
              ? unregistrationWriteAuthorization
              : unregistrationReadAuthorization
          if (
            expertDiscovery?.registration?.removal &&
            scope.authorization.scopeId === removal.scopeId &&
            scope.authorization.policyRevision === removal.policyRevision
          )
            return { type: 'expert-unregistration' }
          const settings =
            scope.access === 'write'
              ? settingsWriteAuthorization
              : settingsReadAuthorization
          if (
            expertDiscovery &&
            scope.authorization.scopeId === settings.scopeId &&
            scope.authorization.policyRevision === settings.policyRevision
          )
            return { type: 'expert-settings' }
          if (
            scope.authorization.scopeId !== authorization.scopeId ||
            scope.authorization.policyRevision !== authorization.policyRevision
          )
            throw new Error('Native Host storage access denied')
          return { type: 'profile' }
        },
        limits: {
          maxPendingOperations: 8,
          maxEventsPerWrite: 16,
          maxPageSize: 32,
        },
        nextEventId: randomUUID,
      },
      core: {
        scopeRegistry: scopes,
        ...(loop && { modelCatalog: loop.modelCatalog }),
        callerAccess: createCallerAccess(
          hostEpoch,
          async ({ caller, operation, access }) => {
            const { method } = operation
            if (caller.type === 'connection') {
              if (!sameNativeProfileBinding(principal, caller.session))
                return { allowed: false }
              if (
                operation.method === 'agent/execution/read' ||
                operation.method === 'thread/turn/read' ||
                operation.method === 'thread/turn/locate' ||
                operation.method === 'history/read' ||
                operation.method === 'history/watch'
              )
                return access === 'read'
                  ? threadReadGrant(operation)
                  : { allowed: false }
              if (
                operation.method === 'thread/list' &&
                (operation.target.searchHistory ||
                  operation.target.includeInternal)
              )
                return { allowed: false }
              const grant = connectionScope(method, access)
              return grant
                ? { allowed: true, authorization: grant }
                : { allowed: false }
            }
            if (
              caller.type === 'internal' &&
              isOwner(caller) &&
              (method === 'thread/create' ||
                method === 'thread/read' ||
                (method === 'thread/subscribe' && access === 'read') ||
                method === 'turn/start' ||
                method === 'turn/read' ||
                method === 'workspace/read/admission' ||
                method === 'workspace/read/result' ||
                method === 'turn/interrupt' ||
                (send && method === 'approval/respond') ||
                (browser &&
                  (method === 'browser/turn/admission' ||
                    method === 'browser/turn/approval/read' ||
                    method === 'browser/turn/approval/receipt/read' ||
                    method === 'browser/turn/delegation/read' ||
                    method === 'browser/turn/delegation/watch' ||
                    method === 'browser/turn/result/read' ||
                    (method === 'browser/turn/outline/read' &&
                      !!plugins?.readable()) ||
                    method === 'events/read' ||
                    method === 'approval/respond')))
            )
              return { allowed: true, authorization }
            return { allowed: false }
          },
        ),
        clock: { now: Date.now },
        ids: {
          nextThreadId: randomUUID,
          nextTurnId: randomUUID,
          nextItemId: randomUUID,
          nextAgentInstanceId: randomUUID,
        },
        resolveBinding: async (request) =>
          isOwner(request) &&
          request.source === 'root' &&
          (request.agentDefinitionId === NATIVE_WORKSPACE_AGENT ||
            (jobs?.statistics &&
              request.agentDefinitionId === WORKFLOW_TOOL_AGENT) ||
            (managementAgent && request.agentDefinitionId === managementAgent))
            ? {
                ok: true,
                value: {
                  agentDefinitionId: request.agentDefinitionId,
                  driver: readDriver,
                },
              }
            : denied(),
        async resolveAdmissionPlan(request) {
          if (!isOwner(request)) return denied()
          const flow =
            request.thread.thread.agentDefinitionId === WORKFLOW_TOOL_AGENT
          if (
            flow &&
            (!jobs?.statistics ||
              !jobs.canExecute(request.thread.thread.threadId) ||
              request.workspace)
          )
            return denied()
          const query =
            managementAgent &&
            request.thread.thread.agentDefinitionId === managementAgent
          const control = query && managementAgent === EXPERT_TASK_CONTROL_AGENT
          if (
            !flow &&
            !query &&
            !isNativeWorkspaceThread(request.thread.thread)
          ) {
            const plan = loop?.resolveAdmission(request)
            return plan ? { ok: true, value: plan } : denied()
          }
          const { revision, grant } = taskPlanPermission(
            flow,
            !!query,
            !!control,
          )
          const selected = request.workspace
          if (
            flow || query ? !!selected : !selected || !activeWorkspace(selected)
          )
            return staleWorkspace()
          return {
            ok: true,
            value: {
              configuration: {
                revision,
                profileId: principal.profileId,
                agent: {
                  agentDefinitionId: request.thread.thread.agentDefinitionId,
                  revision: '1',
                },
                driver: readDriver,
              },
              authorization: {
                ...grant,
                readOnly: !control,
              },
              budget: {
                accountId: request.execution.turnId,
                limits: {
                  maxSteps: 0,
                  maxModelAttempts: 0,
                  maxToolCalls: 1,
                  maxInputTokens: 0,
                  maxOutputTokens: 0,
                  timeoutMs: control ? 120_000 : 10_000,
                  maxConcurrency: 1,
                  maxArtifactBytes: 0,
                },
              },
              resources: {
                scopeId: request.execution.agentInstanceId,
                workspace: selected ?? null,
                references: [],
              },
              deadlineAt: null,
              parent: null,
            },
          }
        },
        async resolveOwnerScope(target) {
          if (!isOwner(target)) throw new Error('工作区工具任务 owner 已失效')
          return scope('write')
        },
        async authorizeDispatch(check) {
          const { context, configuration } = check
          if (configuration.driver.kind === 'native-loop')
            return loop?.canDispatch(check) ? allowed : denied()
          if (configuration.agent.agentDefinitionId === WORKFLOW_TOOL_AGENT)
            return jobs?.statistics &&
              isOwner(context) &&
              configuration.driver.kind === 'tool-task' &&
              context.lineage.type === 'root' &&
              context.authorization.scopeId === WORKFLOW_TOOL_AGENT &&
              context.authorization.readOnly &&
              !context.resources.workspace &&
              jobs.canExecute(context.execution.threadId)
              ? allowed
              : denied()
          if (
            managementAgent &&
            configuration.agent.agentDefinitionId === managementAgent
          )
            return isOwner(context) &&
              configuration.driver.kind === 'tool-task' &&
              context.lineage.type === 'root' &&
              managementPolicy(context.authorization.scopeId)?.current(context)
              ? allowed
              : denied()
          if (
            !isOwner(context) ||
            context.lineage.type !== 'root' ||
            !context.authorization.readOnly ||
            configuration.driver.kind !== readDriver.kind ||
            configuration.agent.agentDefinitionId !== NATIVE_WORKSPACE_AGENT
          )
            return denied()
          return activeWorkspace(context.resources.workspace)
            ? allowed
            : staleWorkspace()
        },
        // 原 owner 保留写入结算的权限，撤销文件授予只影响文件交付。
        verifySettlement: async ({ target }) =>
          isOwner(target) ? allowed : denied(),
        scheduleDeadline,
        limits: {
          maxControlTasks: 8,
          maxOwnedTurns: loop ? 2 : 1,
          maxAssistantItems: 4,
          maxAssistantTextLength: loop ? 4096 : 100,
        },
        historyLimits: { defaultPageSize: 8, maxPageSize: 32 },
        maxFacadeCalls: 4,
        maxShutdownWaiters: 2,
        // Boot 还会检查全库非终态 Turn，拒绝需要原执行证据的数据库。
        async checkStartup({ signal }, persistence) {
          const version = await persistence.read(
            { hostEpoch, principal, authorization, access: 'read' },
            async (view) => view.projectorVersion,
            { signal },
          )
          if (version !== CORE_PROJECTOR_VERSION)
            throw new Error('Native Host projector version mismatch')
        },
      },
      tools: {
        // 混合装配时仍以固定 Agent 从原产品入口提交工作区 ToolTask。
        fixedToolTaskAgentDefinitionId: fixedTools(managementAgent, jobs),
        toolTaskLimits: {
          maxArgumentsBytes: 8192,
          // 读取上限为 1 MiB，正文和模型投影在 JSON 转义后仍有固定上限。
          maxResultBytes: 13 * 1024 * 1024,
          maxModelContentBytes: 6 * 1024 * 1024 + 1024,
          maxArtifacts: 0,
          maxResourceEffects: 0,
        },
        readCurrent: createReadCurrentToolPolicy({
          hostEpoch,
          scopes,
          now: Date.now,
          async readOwnerPolicy(live, request) {
            const { binding, intent } = request
            if (intent.context.authorization.scopeId === WORKFLOW_TOOL_AGENT)
              return isOwner(live) && allowsStatistics(jobs, intent)
                ? {
                    binding,
                    policyRevision: statisticsGrant.policyRevision,
                    active: true,
                    expiresAt: null,
                    limits: {
                      readOnly: true,
                      effects: ['read'],
                      capabilities: [],
                    },
                    resourceGrants: [],
                    approval: null,
                  }
                : null
            if (
              intent.context.authorization.scopeId === chatAuthorization.scopeId
            )
              return null
            const policy = managementPolicy(
              intent.context.authorization.scopeId,
            )
            if (policy) return isOwner(live) ? policy.read(live, request) : null
            if (
              intent.origin.source === 'model' &&
              intent.context.authorization.scopeId ===
                expertSendAuthorization.scopeId
            )
              return isOwner(live) && readSendPolicy
                ? readSendPolicy(live, request)
                : null
            if (intent.origin.source === 'model')
              return (
                (await browser?.readDelegationPolicy(live, request)) ?? null
              )
            const selected = intent.context.resources.workspace
            if (
              !isOwner(live) ||
              intent.origin.source !== 'tool-task' ||
              intent.descriptor.reference.registrationId !==
                registration.descriptor.reference.registrationId ||
              !selected ||
              !activeWorkspace(selected)
            )
              return null
            return {
              binding,
              policyRevision: authorization.policyRevision,
              active: true,
              expiresAt: null,
              limits: { readOnly: true, effects: ['read'], capabilities: [] },
              resourceGrants: [
                {
                  resource: selected,
                  resourceScopeId: binding.resourceScopeId,
                  active: true,
                  expiresAt: null,
                },
              ],
              approval: null,
            }
          },
        }),
        ledger: {
          async resolveAccess(caller, request, signal) {
            signal.throwIfAborted()
            if (caller.type !== 'internal' || !isOwner(caller))
              throw new Error('工作区工具账本读取权限已失效')
            if (request.method === 'tool/read') return scope('read')
            if (loop) return scope('write')
            throw new Error('Native Loop 审批入口未启用')
          },
          async verifyDispatchClaim(tx, snapshot) {
            if (snapshot.intent.origin.source === 'model')
              return Boolean(loop) && (await verifyClaim(tx, snapshot))
            if (
              snapshot.intent.context.authorization.scopeId ===
              WORKFLOW_TOOL_AGENT
            )
              return (
                allowsStatistics(jobs, snapshot.intent) &&
                (await verifyClaim(tx, snapshot)) &&
                allowsStatistics(jobs, snapshot.intent)
              )
            const policy = managementPolicy(
              snapshot.intent.context.authorization.scopeId,
            )
            if (policy)
              return (
                policy.allowed(snapshot.intent) &&
                (await verifyClaim(tx, snapshot)) &&
                policy.allowed(snapshot.intent)
              )
            const selected = snapshot.intent.context.resources.workspace
            return (
              activeWorkspace(selected) &&
              (await verifyClaim(tx, snapshot)) &&
              activeWorkspace(selected)
            )
          },
        },
        executor: {
          registry,
          resolveScope: (context, origin) =>
            origin.source === 'tool-task'
              ? context.authorization.scopeId === WORKFLOW_TOOL_AGENT
                ? WORKFLOW_TOOL_AGENT
                : NATIVE_WORKSPACE_AGENT
              : undefined,
          resolveAction: (_descriptor, _args, context) =>
            context.authorization.scopeId === WORKFLOW_TOOL_AGENT
              ? { effects: ['read'], resources: [] }
              : readTool.resolveAction(context),
        },
        // 审批事件已提交到原 Thread，Boot 等待该接纳的精确答复。
        ...(loop
          ? {
              notifyApproval: () => undefined,
              createDrivers: loop.createDrivers,
            }
          : { waitForApproval: async () => null, createDrivers: () => [] }),
      },
    },
    clientControl: {
      port: 0,
      advertiseDrivers: false,
      signedHistoryOnly: true,
      extensionId,
      allowedOrigins: [`chrome-extension://${extensionId}`],
      authenticate: () => null,
      // 仅提示新端必须核对展示授权。API 和修订由当前签名连接的只读目录协商。
      serverInfo: {
        name: 'browseros-harness-native',
        version: plugins === null || services?.plugins?.client ? '1+ui.1' : '1',
      },
      maxConnections: 2,
      maxPendingRequests: 4,
      maxMessageBytes: 8_192,
      maxSubscriptionsPerConnection: 2,
      maxBufferedBytes: 65_536,
    },
  }
}
