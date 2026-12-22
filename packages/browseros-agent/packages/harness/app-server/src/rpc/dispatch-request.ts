import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  DiagnosticsExportQuery,
  DiagnosticsReadQuery,
  ModelListQuery,
  PluginsSnapshotQuery,
  RolloutExportQuery,
  RuntimeFacade,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type { InspectionMethod } from '@browseros/harness-protocol/app/inspection'
import type { JobsMethod } from '@browseros/harness-protocol/app/jobs'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import {
  HarnessRequestMethodSchema,
  HarnessRequestSchema,
  HarnessSuccessResponseSchemas,
} from '@browseros/harness-protocol/app/schema'
import type { WorkflowMethod } from '@browseros/harness-protocol/app/workflow'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import type {
  JsonRpcRequest,
  JsonRpcResponse,
} from '@browseros/harness-protocol/rpc/messages'
import { JsonRpcErrorResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import type {
  ExpertTurnWatchControl,
  ExpertTurnWatchReply,
} from '../subscriptions/expert-turn-subscription'
import type { createThreadSubscriptions } from '../subscriptions/thread-subscriptions'

export type AppRuntime = Pick<
  RuntimeFacade,
  | 'createThread'
  | 'readThread'
  | 'listThreads'
  | 'startTurn'
  | 'readTurn'
  | 'interruptTurn'
  | 'readHistory'
  | 'readEvents'
  | 'openThreadEvents'
> &
  Partial<Pick<RuntimeFacade, 'resumeThread' | 'respondApproval'>> & {
    readonly listModels?: ModelListQuery
    readonly readPlugins?: PluginsSnapshotQuery
    readonly readDiagnostics?: DiagnosticsReadQuery
    readonly exportDiagnostics?: DiagnosticsExportQuery
    readonly exportRollout?: RolloutExportQuery
  }

/** 目录只交给已兑换扩展票的连接，排队写出时仍检查可见性。 */
type BackgroundMethod = WorkflowMethod | Exclude<JobsMethod, 'jobs/watch'>
type InspectionRead =
  | InspectionMethod
  | 'diagnostics/read'
  | 'diagnostics/export'
  | 'rollout/export'
type AgentRead =
  | InspectionRead
  | BackgroundMethod
  | 'ui/contributions/read'
  | 'ui/presentation/set'
  | 'plugins/settings/read'
  | 'plugins/enabled/set'
  | 'plugins/mutation/read'
  | 'plugins/snapshot'
  | 'mcp/list'
  | 'mcp/discover'
  | 'skill/list'
  | 'skill/read'
  | 'preset/list'
  | 'expert/turn/capability'
  | 'expert/task/read'
  | 'expert/turn/read'
  | 'expert/turn/admission'
  | 'agent/list'
  | 'agent/expert/skills/read'
  | 'agent/expert/settings/read'
  | 'agent/expert/candidates/read'
  | 'agent/expert/registration/read'
  | 'agent/expert/registration/list'
  | 'agent/expert/unregistration/read'
  | 'agent/expert/config/candidates/read'
  | 'agent/expert/config/change/read'
type AgentWrite =
  | 'expert/turn/thread/create'
  | 'expert/task/refresh'
  | 'expert/task/cancel'
  | 'expert/task/cancel/approval/respond'
  | 'expert/turn/start'
  | 'expert/turn/approval/respond'
  | 'expert/turn/interrupt'
  | 'agent/discovery/refresh'
  | 'agent/expert/enabled/set'
  | 'agent/expert/register'
  | 'agent/expert/unregister'
  | 'agent/expert/config/change'
/** 已兑换签名连接的专用入口。关闭视图只释放等待资源，已接纳任务的执行周期归 Host。 */
type SignedOperation<
  M extends
    | AgentWrite
    | 'thread/turn/read'
    | 'agent/execution/read'
    | 'thread/turn/locate'
    | 'chat/turn/thread/create'
    | 'chat/turn/start'
    | 'chat/turn/admission',
> = (
  caller: CallerContext,
  params: HarnessRequestParams<M>,
  options: RuntimeReadOptions,
) => Promise<RuntimeResult<HarnessRequestResult<M>>>

export type ThreadTurnReadControl<
  M extends
    | 'thread/turn/read'
    | 'thread/turn/locate'
    | 'agent/execution/read' = 'thread/turn/read',
> = SignedOperation<M>

export type AgentListControl<M extends AgentRead = 'agent/list'> = (
  caller: CallerContext,
  params: HarnessRequestParams<M>,
  options: RuntimeReadOptions,
) => Promise<
  RuntimeResult<{
    readonly data: HarnessRequestResult<M>
    readonly canDeliver: () => boolean
  }>
>

export type AgentRefreshControl<
  M extends AgentWrite = 'agent/discovery/refresh',
> = SignedOperation<M>

export type InspectionControl = { [M in InspectionRead]: AgentListControl<M> }
export type BackgroundControl = { [M in BackgroundMethod]: AgentListControl<M> }
export interface ServiceCatalogControl {
  contributions?: AgentListControl<'ui/contributions/read'>
  presentation?: AgentListControl<'ui/presentation/set'>
  pluginSettings?: AgentListControl<'plugins/settings/read'>
  pluginSet?: AgentListControl<'plugins/enabled/set'>
  pluginReceipt?: AgentListControl<'plugins/mutation/read'>
  pluginSnapshot?: AgentListControl<'plugins/snapshot'>
  listMcp?: AgentListControl<'mcp/list'>
  discoverMcp?: AgentListControl<'mcp/discover'>
  listSkills?: AgentListControl<'skill/list'>
  readSkill?: AgentListControl<'skill/read'>
}

export interface ChatTurnControl {
  canDeliverModels: (
    caller: CallerContext,
    data: HarnessRequestResult<'model/list'>,
  ) => boolean
  presets: AgentListControl<'preset/list'>
  createThread: SignedOperation<'chat/turn/thread/create'>
  start: SignedOperation<'chat/turn/start'>
  admission: SignedOperation<'chat/turn/admission'>
}

/** 单次任务保留原连接 Caller，签名入口与通用 Turn 命令分离。 */
export interface ExpertTurnControl {
  watch?: ExpertTurnWatchControl
  readTask?: AgentListControl<'expert/task/read'>
  refreshTask?: AgentRefreshControl<'expert/task/refresh'>
  cancelTask?: AgentRefreshControl<'expert/task/cancel'>
  respondCancel?: AgentRefreshControl<'expert/task/cancel/approval/respond'>
  capability: AgentListControl<'expert/turn/capability'>
  createThread: AgentRefreshControl<'expert/turn/thread/create'>
  start: AgentRefreshControl<'expert/turn/start'>
  admission: AgentListControl<'expert/turn/admission'>
  read: AgentListControl<'expert/turn/read'>
  respond: AgentRefreshControl<'expert/turn/approval/respond'>
  interrupt: AgentRefreshControl<'expert/turn/interrupt'>
}

export interface ExpertRegistrationControl {
  candidates: AgentListControl<'agent/expert/candidates/read'>
  register: AgentRefreshControl<'agent/expert/register'>
  read: AgentListControl<'agent/expert/registration/read'>
  config?: {
    candidates: AgentListControl<'agent/expert/config/candidates/read'>
    change: AgentRefreshControl<'agent/expert/config/change'>
    read: AgentListControl<'agent/expert/config/change/read'>
  }
  removal?: {
    list: AgentListControl<'agent/expert/registration/list'>
    unregister: AgentRefreshControl<'agent/expert/unregister'>
    read: AgentListControl<'agent/expert/unregistration/read'>
  }
}

/** 签名连接通过 Host 绑定访问固定 Browser Turn。 */
export interface BrowserTurnControl {
  createThread(): Promise<RuntimeResult<HarnessRequestResult<'thread/create'>>>
  start(
    params: HarnessRequestParams<'browser/turn/start'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/start'>>>
  readAdmission?(
    params: HarnessRequestParams<'browser/turn/admission'>,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<HarnessRequestResult<'browser/turn/admission'>>>
  interrupt?(
    params: HarnessRequestParams<'browser/turn/interrupt'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'browser/turn/interrupt'>>>
  readApproval?(
    params: HarnessRequestParams<'browser/turn/approval/read'>,
    options: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<{
      readonly data: HarnessRequestResult<'browser/turn/approval/read'>
      readonly canDeliver: () => boolean
    }>
  >
  respondApproval?(
    params: HarnessRequestParams<'approval/respond'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'approval/respond'>>>
  readApprovalReceipt?(
    params: HarnessRequestParams<'browser/turn/approval/receipt/read'>,
    options: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<HarnessRequestResult<'browser/turn/approval/receipt/read'>>
  >
  readDelegation?(
    params: HarnessRequestParams<'browser/turn/delegation/read'>,
    options: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<HarnessRequestResult<'browser/turn/delegation/read'>>
  >
  watchDelegation?(
    params: HarnessRequestParams<'browser/turn/delegation/watch'>,
    changed: (
      hint: HarnessRequestResult<'browser/turn/delegation/watch'>,
    ) => void,
    fail: () => void,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<{ close(): Promise<void> } | null>>
  readOutline?(
    params: HarnessRequestParams<'browser/turn/outline/read'>,
    options: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<{
      readonly data: HarnessRequestResult<'browser/turn/outline/read'>
      readonly canDeliver: () => boolean
    }>
  >
  readResult?(
    params: HarnessRequestParams<'browser/turn/result/read'>,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<HarnessRequestResult<'browser/turn/result/read'>>>
}

/** 宿主按已认证连接提供该固定入口，RPC 不能传入内部身份。 */
export interface WorkspaceReadControl {
  readonly watchGrantChanges?: (onChange: () => void) => () => void
  readonly openThreadEvents?: (
    params: Readonly<HarnessRequestParams<'thread/subscribe'>>,
    options?: RuntimeReadOptions,
  ) => ReturnType<RuntimeFacade['openThreadEvents']>
  readCurrentGrant(): RuntimeResult<{
    readonly grant: HarnessRequestResult<'workspace/read/grant/current'>
    readonly canDeliver: () => boolean
  }>
  createThread(): Promise<RuntimeResult<HarnessRequestResult<'thread/create'>>>
  start(
    params: HarnessRequestParams<'workspace/read/start'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/start'>>>
  readAdmission(
    params: HarnessRequestParams<'workspace/read/admission'>,
    options: { readonly signal: AbortSignal },
  ): Promise<RuntimeResult<HarnessRequestResult<'workspace/read/admission'>>>
  readResult(
    params: HarnessRequestParams<'workspace/read/result'>,
    options: { readonly signal: AbortSignal },
  ): Promise<
    RuntimeResult<{
      readonly preview: HarnessRequestResult<'workspace/read/result'>
      readonly canDeliver: () => boolean
    }>
  >
  readTurn(
    params: HarnessRequestParams<'turn/read'>,
    options: { readonly signal: AbortSignal },
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/read'>>>
  interruptTurn(
    params: HarnessRequestParams<'turn/interrupt'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/interrupt'>>>
}

type GuardedWorkspaceRead =
  | ReturnType<WorkspaceReadControl['readCurrentGrant']>
  | Awaited<ReturnType<WorkspaceReadControl['readResult']>>

/** 单写入者在发送首帧前核对，撤权时以同一 RPC ID 替换响应。 */
export type ReplaceRevokedResponse = () => JsonRpcResponse | undefined

interface RequestContext {
  readonly runtime: AppRuntime
  readonly caller: CallerContext
  readonly signal: AbortSignal
  readonly initialization: InitializeResult
  readonly subscriptions: ReturnType<typeof createThreadSubscriptions>
  readonly refreshAgents?: AgentRefreshControl
  readonly expertRegistration?: ExpertRegistrationControl
  readonly readExpertSettings?: AgentListControl<'agent/expert/settings/read'>
  readonly setExpertEnabled?: AgentRefreshControl<'agent/expert/enabled/set'>
  readonly watchDiscovery?: (
    params: HarnessRequestParams<'agent/discovery/watch'>,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'agent/discovery/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly inspection?: InspectionControl
  readonly background?: BackgroundControl
  readonly watchJobs?: (
    params: HarnessRequestParams<'jobs/watch'>,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'jobs/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly serviceCatalog?: ServiceCatalogControl
  readonly watchServices?: (
    params: HarnessRequestParams<'service/catalog/watch'>,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'service/catalog/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly watchThreadList?: (
    params: HarnessRequestParams<'thread/list/watch'>,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'thread/list/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly watchHistory?: (
    params: HarnessRequestParams<'history/watch'>,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'history/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly watchAgents?: (
    params: HarnessRequestParams<'agent/list/watch'>,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'agent/list/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly watchExpertTurn?: (
    params: HarnessRequestParams<'expert/turn/watch'>,
    reply: ExpertTurnWatchReply,
  ) => Promise<void>
  readonly unwatchExpertTurn?: (
    params: HarnessRequestParams<'expert/turn/unwatch'>,
  ) => Promise<HarnessRequestResult<'expert/turn/unwatch'>>
  readonly unwatchBrowserDelegation?: (
    params: HarnessRequestParams<'browser/turn/delegation/unwatch'>,
  ) => Promise<HarnessRequestResult<'browser/turn/delegation/unwatch'>>
  readonly watchBrowserDelegation?: (
    params: HarnessRequestParams<'browser/turn/delegation/watch'>,
    reply: (
      result: RuntimeResult<
        HarnessRequestResult<'browser/turn/delegation/watch'>
      >,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly unwatchWorkspaceGrant?: (
    watchId: string,
  ) => Promise<HarnessRequestResult<'workspace/read/grant/unwatch'>>
  readonly watchWorkspaceGrant?: (
    releasable: boolean,
    reply: (
      result: RuntimeResult<HarnessRequestResult<'workspace/read/grant/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly listAgents?: AgentListControl
  readonly readExpertSkills?: AgentListControl<'agent/expert/skills/read'>
  readonly readAgentExecution?: ThreadTurnReadControl<'agent/execution/read'>
  readonly locateThreadTurn?: ThreadTurnReadControl<'thread/turn/locate'>
  readonly readThreadTurn?: ThreadTurnReadControl
  readonly workspaceRead?: WorkspaceReadControl
  readonly chatTurn?: ChatTurnControl
  readonly expertTurn?: ExpertTurnControl
  readonly browserTurn?: BrowserTurnControl
  readonly send: (
    response: JsonRpcResponse,
    replaceRevoked?: ReplaceRevokedResponse,
  ) => Promise<boolean>
}

const unsupported = {
  ok: false,
  error: {
    message: 'Capability unavailable',
    data: {
      code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
      retryable: false,
    },
  },
} as const

type BrowserApprovalRead = Awaited<
  ReturnType<NonNullable<BrowserTurnControl['readApproval']>>
>

/** 授予、预览和目录在同一写出边界复核，以原 RPC ID 报告失效。 */
function replaceStaleRead(
  id: JsonRpcRequest['id'],
  canDeliver: () => boolean,
  message: string,
): ReplaceRevokedResponse {
  return () =>
    canDeliver()
      ? undefined
      : {
          jsonrpc: JSON_RPC_VERSION,
          id,
          error: {
            code: HARNESS_RPC_ERROR_CODE,
            message,
            data: {
              code: HARNESS_ERROR_CODES.STALE_RESOURCE,
              retryable: false,
            },
          },
        }
}

/** 复用协议表校验方法与完整响应；原始异常在连接入口统一脱敏。 */
export async function dispatchRequest(
  request: JsonRpcRequest,
  {
    runtime,
    caller,
    signal,
    initialization,
    subscriptions,
    refreshAgents,
    expertRegistration,
    readExpertSettings,
    setExpertEnabled,
    watchDiscovery = async (_params, reply) => {
      await reply(unsupported)
    },
    inspection,
    background,
    watchJobs,
    serviceCatalog,
    watchServices = async (_params, reply) => {
      await reply(unsupported)
    },
    watchThreadList = async (_params, reply) => {
      await reply(unsupported)
    },
    watchHistory = async (_params, reply) => {
      await reply(unsupported)
    },
    watchAgents = async (_params, reply) => {
      await reply(unsupported)
    },
    watchExpertTurn = async (_params, reply) => {
      await reply(unsupported)
    },
    unwatchExpertTurn,
    unwatchBrowserDelegation,
    watchBrowserDelegation = async (_params, reply) => {
      await reply(unsupported)
    },
    unwatchWorkspaceGrant,
    watchWorkspaceGrant = async (_releasable, reply) => {
      await reply(unsupported)
    },
    listAgents,
    readExpertSkills,
    readAgentExecution,
    locateThreadTurn,
    readThreadTurn = async () => unsupported,
    workspaceRead,
    browserTurn,
    chatTurn,
    expertTurn,
    send,
  }: RequestContext,
) {
  const { id } = request
  const envelope = { jsonrpc: JSON_RPC_VERSION, id }
  if (!HarnessRequestMethodSchema.safeParse(request.method).success) {
    await send({
      ...envelope,
      error: {
        code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        message: 'Method not found',
      },
    })
    return
  }
  const parsed = HarnessRequestSchema.safeParse(request)
  if (!parsed.success) {
    await send({
      ...envelope,
      error: {
        code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        message: 'Invalid params',
      },
    })
    return
  }
  const { method, params } = parsed.data
  const options = { signal }
  function reply(
    result: RuntimeResult<unknown>,
    replaceRevoked?: ReplaceRevokedResponse,
  ): Promise<boolean> {
    return result.ok
      ? send(
          HarnessSuccessResponseSchemas[method].parse({
            ...envelope,
            result: result.value,
          }),
          replaceRevoked,
        )
      : send(
          JsonRpcErrorResponseSchema.parse({
            ...envelope,
            error: { code: HARNESS_RPC_ERROR_CODE, ...result.error },
          }),
        )
  }

  function replyWorkspaceRead(result: GuardedWorkspaceRead, message: string) {
    if (!result.ok) return reply(result)
    const { value } = result
    return reply(
      { ok: true, value: 'grant' in value ? value.grant : value.preview },
      replaceStaleRead(id, value.canDeliver, message),
    )
  }

  async function replyRelease(result: Promise<unknown> | undefined) {
    return reply(result ? { ok: true, value: await result } : unsupported)
  }

  async function replyControl(
    result: Promise<RuntimeResult<unknown>> | undefined,
  ) {
    return reply(await (result ?? unsupported))
  }

  async function replyModels(params: HarnessRequestParams<'model/list'>) {
    if (!runtime.listModels) return reply(unsupported)
    const result = await runtime.listModels(caller, params, options)
    if (!chatTurn || !result.ok) return reply(result)
    const data = { ...result.value, models: [...result.value.models] }
    return reply(
      result,
      replaceStaleRead(
        id,
        () => !signal.aborted && chatTurn.canDeliverModels(caller, data),
        'Model directory changed',
      ),
    )
  }

  async function replyAgents<M extends AgentRead>(
    control: AgentListControl<M> | undefined,
    params: HarnessRequestParams<M>,
  ) {
    if (!control) return reply(unsupported)
    const result = await control(caller, params, options)
    if (!result.ok) return reply(result)
    const { data, canDeliver } = result.value
    return reply(
      { ok: true, value: data },
      replaceStaleRead(id, canDeliver, 'Agent directory changed'),
    )
  }

  function replyInspection<
    M extends 'diagnostics/read' | 'diagnostics/export' | 'rollout/export',
  >(
    control: AgentListControl<M> | undefined,
    input: HarnessRequestParams<M>,
    fallback:
      | ((
          caller: CallerContext,
          params: HarnessRequestParams<M>,
          options: RuntimeReadOptions,
        ) => Promise<RuntimeResult<unknown>>)
      | undefined,
  ) {
    if (control) return replyAgents(control, input)
    return fallback
      ? fallback(caller, input, options).then((value) => reply(value))
      : reply(unsupported)
  }
  function replyBrowserApproval(result: BrowserApprovalRead) {
    if (!result.ok) return reply(result)
    const { data, canDeliver } = result.value
    return reply({ ok: true, value: data }, () =>
      canDeliver()
        ? undefined
        : HarnessSuccessResponseSchemas['browser/turn/approval/read'].parse({
            ...envelope,
            result: { snapshot: data.snapshot, pendingApproval: null },
          }),
    )
  }

  // 签名 Browser 对等端使用固定入口，通用审批仍按连接主体鉴权。
  function respondApproval(params: HarnessRequestParams<'approval/respond'>) {
    return browserTurn
      ? (browserTurn.respondApproval?.(params) ?? unsupported)
      : (runtime.respondApproval?.(caller, params) ?? unsupported)
  }

  switch (method) {
    case 'health/ping':
      return reply({
        ok: true,
        value: { status: 'ok', hostEpoch: initialization.hostEpoch },
      })
    case 'capabilities/read':
      return reply({ ok: true, value: initialization.capabilities })
    case 'expert/task/read':
      return replyAgents(expertTurn?.readTask, params)
    case 'expert/task/cancel':
      return replyControl(expertTurn?.cancelTask?.(caller, params, options))
    case 'expert/task/cancel/approval/respond':
      return replyControl(expertTurn?.respondCancel?.(caller, params, options))
    case 'expert/task/refresh':
      return replyControl(expertTurn?.refreshTask?.(caller, params, options))
    case 'jobs/watch':
      return watchJobs ? watchJobs(params, reply) : reply(unsupported)
    case 'workflow/list':
      return replyAgents(background?.['workflow/list'], params)
    case 'workflow/read':
      return replyAgents(background?.['workflow/read'], params)
    case 'workflow/submit':
      return replyAgents(background?.['workflow/submit'], params)
    case 'workflow/admission/read':
      return replyAgents(background?.['workflow/admission/read'], params)
    case 'workflow/cancel':
      return replyAgents(background?.['workflow/cancel'], params)
    case 'jobs/list':
      return replyAgents(background?.['jobs/list'], params)
    case 'jobs/read':
      return replyAgents(background?.['jobs/read'], params)
    case 'jobs/events/read':
      return replyAgents(background?.['jobs/events/read'], params)
    case 'jobs/submit':
      return replyAgents(background?.['jobs/submit'], params)
    case 'jobs/admission/read':
      return replyAgents(background?.['jobs/admission/read'], params)
    case 'jobs/cancel':
      return replyAgents(background?.['jobs/cancel'], params)
    case 'service/catalog/watch':
      return watchServices(params, reply)
    case 'mcp/list':
      return replyAgents(serviceCatalog?.listMcp, params)
    case 'mcp/discover':
      return replyAgents(serviceCatalog?.discoverMcp, params)
    case 'skill/list':
      return replyAgents(serviceCatalog?.listSkills, params)
    case 'skill/read':
      return replyAgents(serviceCatalog?.readSkill, params)
    case 'preset/list':
      return replyAgents(chatTurn?.presets, params)
    case 'chat/turn/thread/create':
      return replyControl(chatTurn?.createThread(caller, params, options))
    case 'chat/turn/start':
      return replyControl(chatTurn?.start(caller, params, options))
    case 'chat/turn/admission':
      return replyControl(chatTurn?.admission(caller, params, options))
    case 'expert/turn/capability':
      return replyAgents(expertTurn?.capability, params)
    case 'expert/turn/thread/create':
      return replyControl(expertTurn?.createThread(caller, params, options))
    case 'expert/turn/start':
      return replyControl(expertTurn?.start(caller, params, options))
    case 'expert/turn/admission':
      return replyAgents(expertTurn?.admission, params)
    case 'expert/turn/unwatch':
      return replyRelease(unwatchExpertTurn?.(params))
    case 'expert/turn/watch':
      return watchExpertTurn(params, async (result, canDeliver) => {
        if (!canDeliver) return reply(result)
        let replaced = false
        const guard = replaceStaleRead(
          id,
          canDeliver,
          'Expert turn unavailable',
        )
        const sent = await reply(result, () => {
          const stale = guard()
          if (stale) replaced = true
          return stale
        })
        return sent && !replaced
      })
    case 'expert/turn/read':
      return replyAgents(expertTurn?.read, params)
    case 'expert/turn/approval/respond':
      return replyControl(expertTurn?.respond(caller, params, options))
    case 'expert/turn/interrupt':
      return replyControl(expertTurn?.interrupt(caller, params, options))
    case 'agent/list':
      return replyAgents(listAgents, params)
    case 'agent/expert/skills/read':
      return replyAgents(readExpertSkills, params)
    case 'agent/expert/candidates/read':
      return replyAgents(expertRegistration?.candidates, params)
    case 'agent/expert/registration/read':
      return replyAgents(expertRegistration?.read, params)
    case 'agent/expert/register':
      return replyControl(expertRegistration?.register(caller, params, options))
    case 'agent/expert/config/candidates/read':
      return replyAgents(expertRegistration?.config?.candidates, params)
    case 'agent/expert/config/change/read':
      return replyAgents(expertRegistration?.config?.read, params)
    case 'agent/expert/config/change':
      return replyControl(
        expertRegistration?.config?.change(caller, params, options),
      )
    case 'agent/expert/registration/list':
      return replyAgents(expertRegistration?.removal?.list, params)
    case 'agent/expert/unregistration/read':
      return replyAgents(expertRegistration?.removal?.read, params)
    case 'agent/expert/unregister':
      return replyControl(
        expertRegistration?.removal?.unregister(caller, params, options),
      )
    case 'agent/expert/settings/read':
      return replyAgents(readExpertSettings, params)
    case 'agent/expert/enabled/set':
      return replyControl(setExpertEnabled?.(caller, params, options))
    case 'agent/list/watch':
      return watchAgents(params, reply)
    case 'agent/discovery/watch':
      return watchDiscovery(params, reply)
    case 'agent/discovery/refresh':
      return replyControl(refreshAgents?.(caller, params, options))
    case 'model/list':
      return replyModels(params)
    case 'ui/contributions/read':
      return replyAgents(serviceCatalog?.contributions, params)
    case 'ui/presentation/set':
      return replyAgents(serviceCatalog?.presentation, params)
    case 'plugins/settings/read':
      return replyAgents(serviceCatalog?.pluginSettings, params)
    case 'plugins/enabled/set':
      return replyAgents(serviceCatalog?.pluginSet, params)
    case 'plugins/mutation/read':
      return replyAgents(serviceCatalog?.pluginReceipt, params)
    case 'plugins/snapshot':
      if (serviceCatalog?.pluginSnapshot)
        return replyAgents(serviceCatalog.pluginSnapshot, params)
      return reply(
        runtime.readPlugins
          ? await runtime.readPlugins(caller, params, options)
          : unsupported,
      )
    case 'diagnostics/access':
      return replyAgents(inspection?.['diagnostics/access'], params)
    case 'context/read':
      return replyAgents(inspection?.['context/read'], params)
    case 'artifact/release':
      return replyAgents(inspection?.['artifact/release'], params)
    case 'artifact/read':
      return replyAgents(inspection?.['artifact/read'], params)
    case 'rollout/export':
      return replyInspection(
        inspection?.['rollout/export'],
        params,
        runtime.exportRollout,
      )
    case 'diagnostics/export':
      return replyInspection(
        inspection?.['diagnostics/export'],
        params,
        runtime.exportDiagnostics,
      )
    case 'diagnostics/read':
      return replyInspection(
        inspection?.['diagnostics/read'],
        params,
        runtime.readDiagnostics,
      )
    case 'thread/create':
      return reply(await runtime.createThread(caller, params))
    case 'thread/read':
      return reply(await runtime.readThread(caller, params, options))
    case 'agent/execution/read':
      return replyControl(readAgentExecution?.(caller, params, options))
    case 'thread/turn/locate':
      return replyControl(locateThreadTurn?.(caller, params, options))
    case 'thread/turn/read':
      return reply(await readThreadTurn(caller, params, options))
    case 'thread/list/watch':
      return watchThreadList(params, reply)
    case 'thread/list':
      return reply(await runtime.listThreads(caller, params, options))
    case 'thread/resume':
      return reply(
        runtime.resumeThread
          ? await runtime.resumeThread(caller, params)
          : unsupported,
      )
    case 'turn/start':
      return reply(await runtime.startTurn(caller, params))
    case 'browser/turn/thread/create':
      return replyControl(browserTurn?.createThread())
    case 'browser/turn/start':
      return replyControl(browserTurn?.start(params))
    case 'browser/turn/admission':
      return replyControl(browserTurn?.readAdmission?.(params, options))
    case 'browser/turn/interrupt':
      // 只有签名连接借出的 Browser 控制器能取消根任务。禁止回退到通用或工作区控制器。
      return replyControl(browserTurn?.interrupt?.(params))
    case 'browser/turn/approval/read':
      return replyBrowserApproval(
        await (browserTurn?.readApproval?.(params, options) ?? unsupported),
      )
    case 'browser/turn/approval/receipt/read':
      return replyControl(browserTurn?.readApprovalReceipt?.(params, options))
    case 'browser/turn/delegation/read':
      return replyControl(browserTurn?.readDelegation?.(params, options))
    case 'browser/turn/delegation/unwatch':
      return replyRelease(unwatchBrowserDelegation?.(params))
    case 'browser/turn/delegation/watch':
      return watchBrowserDelegation(params, reply)
    case 'browser/turn/outline/read': {
      const result = await (browserTurn?.readOutline?.(params, options) ??
        unsupported)
      if (!result.ok) return reply(result)
      const { data, canDeliver } = result.value
      return reply(
        { ok: true, value: data },
        replaceStaleRead(id, canDeliver, '原网页提纲已不可读'),
      )
    }
    case 'browser/turn/result/read':
      return replyControl(browserTurn?.readResult?.(params, options))
    case 'workspace/read/grant/current':
      return replyWorkspaceRead(
        workspaceRead?.readCurrentGrant() ?? unsupported,
        '当前工作区授权已变更',
      )
    case 'workspace/read/grant/watch':
      return await watchWorkspaceGrant(!!params?.releasable, reply)
    case 'workspace/read/grant/unwatch':
      return replyRelease(unwatchWorkspaceGrant?.(params.watchId))
    case 'workspace/read/thread/create':
      return reply(
        workspaceRead ? await workspaceRead.createThread() : unsupported,
      )
    case 'workspace/read/start':
      return reply(
        workspaceRead ? await workspaceRead.start(params) : unsupported,
      )
    case 'workspace/read/admission':
      return reply(
        await (workspaceRead?.readAdmission(params, options) ?? unsupported),
      )
    case 'workspace/read/result':
      return replyWorkspaceRead(
        await (workspaceRead?.readResult(params, options) ?? unsupported),
        '工作区读取结果不可用',
      )
    case 'turn/read':
      return reply(
        workspaceRead
          ? await workspaceRead.readTurn(params, options)
          : await runtime.readTurn(caller, params, options),
      )
    case 'turn/interrupt':
      return reply(
        workspaceRead
          ? await workspaceRead.interruptTurn(params)
          : await runtime.interruptTurn(caller, params),
      )
    case 'approval/respond':
      return reply(await respondApproval(params))
    case 'events/read':
      return reply(await runtime.readEvents(caller, params, options))
    case 'history/watch':
      return watchHistory(params, reply)
    case 'history/read':
      return reply(await runtime.readHistory(caller, params, options))
    case 'thread/subscribe':
      if (!initialization.capabilities.transport.subscriptions)
        return reply(unsupported)
      return await subscriptions.subscribe(params, reply)
    case 'thread/unsubscribe':
      return reply({ ok: true, value: await subscriptions.unsubscribe(params) })
    case 'initialize':
      throw new Error('握手由连接入口处理')
  }
}
