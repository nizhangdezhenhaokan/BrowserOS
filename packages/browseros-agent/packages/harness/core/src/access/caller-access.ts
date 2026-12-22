import {
  type AgentExecutionParams,
  AgentExecutionParamsSchema,
} from '@browseros/harness-protocol/app/agent-execution'
import {
  ChatTurnAdmissionParamsSchema,
  ChatTurnCreateParamsSchema,
  ChatTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/chat-turn'
import {
  type InspectionMethod,
  inspectionParams,
} from '@browseros/harness-protocol/app/inspection'
import {
  type JobsMethod,
  jobsParams,
} from '@browseros/harness-protocol/app/jobs'
import {
  McpDiscoverParamsSchema,
  McpListParamsSchema,
} from '@browseros/harness-protocol/app/mcp'
import { ServiceWatchParamsSchema } from '@browseros/harness-protocol/app/service-catalog'
import {
  SkillListParamsSchema,
  SkillReadParamsSchema,
} from '@browseros/harness-protocol/app/skill'
import {
  type WorkflowMethod,
  workflowParams,
} from '@browseros/harness-protocol/app/workflow'
/** Caller 的方法访问入口；授权器由可信 owner 注入，不认证业务参数或执行工具。 */

import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentDiscoveryRefreshParams,
  AgentDiscoveryRefreshParamsSchema,
  type AgentExpertConfigChangeParams,
  AgentExpertConfigChangeParamsSchema,
  type AgentExpertEnabledParams,
  AgentExpertEnabledParamsSchema,
  type AgentExpertRegistrationParams,
  AgentExpertRegistrationParamsSchema,
  type AgentExpertSkillsParams,
  AgentExpertSkillsParamsSchema,
  type AgentExpertUnregistrationParams,
  AgentExpertUnregistrationParamsSchema,
  type AgentListParams,
  AgentListParamsSchema,
} from '@browseros/harness-protocol/app/agent'
import {
  ApprovalRespondParamsSchema,
  type ApprovalTarget,
  ApprovalTargetSchema,
} from '@browseros/harness-protocol/app/approval'
import {
  type BrowserTurnAdmissionParams,
  BrowserTurnAdmissionParamsSchema,
  type BrowserTurnDelegationReadParams,
  BrowserTurnDelegationReadParamsSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import {
  DiagnosticsExportParamsSchema,
  type DiagnosticsReadParams,
  DiagnosticsReadParamsSchema,
} from '@browseros/harness-protocol/app/diagnostics'
import {
  EventsReadParamsSchema,
  ThreadSubscribeParamsSchema,
} from '@browseros/harness-protocol/app/event-stream'
import {
  ExpertTaskCancelApprovalParamsSchema,
  ExpertTaskCancelParamsSchema,
  ExpertTaskRefreshParamsSchema,
  ExpertTaskTargetSchema,
} from '@browseros/harness-protocol/app/expert-task'
import {
  ExpertTurnAdmissionParamsSchema,
  ExpertTurnApprovalParamsSchema,
  ExpertTurnSelectionSchema,
  ExpertTurnStartParamsSchema,
  ExpertTurnTargetSchema,
  ExpertTurnWatchParamsSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import {
  HistoryReadParamsSchema,
  type HistoryWatchParams,
  HistoryWatchParamsSchema,
} from '@browseros/harness-protocol/app/history'
import { InitializeSessionSchema } from '@browseros/harness-protocol/app/initialize'
import type {
  HarnessRequestMethod,
  HarnessRequestParams,
} from '@browseros/harness-protocol/app/methods'
import {
  type ModelListParams,
  ModelListParamsSchema,
} from '@browseros/harness-protocol/app/model'
import {
  PluginEnabledParamsSchema,
  type PluginMethod,
  PluginMutationSchema,
  PluginSettingsParamsSchema,
  type PluginsSnapshotParams,
  PluginsSnapshotParamsSchema,
  PresentationChangeSchema,
} from '@browseros/harness-protocol/app/plugins'
import { PresetListParamsSchema } from '@browseros/harness-protocol/app/preset'
import {
  type RolloutExportParams,
  RolloutExportParamsSchema,
} from '@browseros/harness-protocol/app/rollout'
import {
  ThreadCreateParamsSchema,
  ThreadListParamsSchema,
  ThreadListWatchParamsSchema,
  ThreadReadParamsSchema,
  ThreadResumeParamsSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  type ThreadTurnLocateParams,
  ThreadTurnLocateParamsSchema,
  type ThreadTurnReadParams,
  ThreadTurnReadParamsSchema,
  TurnInterruptParamsSchema,
  type TurnReadParams,
  TurnReadParamsSchema,
  TurnStartParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  type WorkspaceReadStartParams,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

import { captureResult, captureScope } from './service-boundary'

/** 覆盖 Core 和目录访问方法；恢复资源按写命令处理，订阅准备只申请持久读取。 */
const methodAccess = Object.freeze({
  'agent/list': 'read',
  'agent/expert/skills/read': 'read',
  'agent/discovery/refresh': 'write',
  'agent/expert/settings/read': 'read',
  'agent/expert/candidates/read': 'read',
  'agent/expert/registration/read': 'read',
  'agent/expert/register': 'write',
  'agent/expert/registration/list': 'read',
  'agent/expert/unregister': 'write',
  'agent/expert/unregistration/read': 'read',
  'agent/expert/config/candidates/read': 'read',
  'agent/expert/config/change': 'write',
  'agent/expert/config/change/read': 'read',
  'agent/expert/enabled/set': 'write',
  'mcp/list': 'read',
  'mcp/discover': 'write',
  'diagnostics/access': 'read',
  'context/read': 'read',
  'artifact/read': 'read',
  'artifact/release': 'read',
  'workflow/list': 'read',
  'workflow/read': 'read',
  'workflow/submit': 'write',
  'workflow/admission/read': 'read',
  'workflow/cancel': 'write',
  'jobs/list': 'read',
  'jobs/read': 'read',
  'jobs/events/read': 'read',
  'jobs/submit': 'write',
  'jobs/admission/read': 'read',
  'jobs/cancel': 'write',
  'jobs/watch': 'read',
  'skill/list': 'read',
  'skill/read': 'read',
  'service/catalog/watch': 'read',
  'preset/list': 'read',
  'model/list': 'read', // Profile 来自认证 Caller。
  'ui/contributions/read': 'read',
  'ui/presentation/set': 'write',
  'plugins/settings/read': 'read',
  'plugins/mutation/read': 'read',
  'plugins/enabled/set': 'write',
  'plugins/snapshot': 'read',
  'diagnostics/read': 'read',
  'diagnostics/export': 'read',
  'rollout/export': 'read',
  'thread/create': 'write',
  'thread/read': 'read',
  'thread/list': 'read',
  'thread/list/watch': 'read',
  'thread/resume': 'write',
  'expert/task/read': 'read',
  'expert/task/refresh': 'write',
  'expert/task/cancel': 'write',
  'expert/task/cancel/approval/respond': 'write',
  'chat/turn/thread/create': 'write',
  'chat/turn/start': 'write',
  'chat/turn/admission': 'read',
  'expert/turn/capability': 'read',
  'expert/turn/thread/create': 'write',
  'expert/turn/start': 'write',
  'expert/turn/admission': 'read',
  'expert/turn/read': 'read',
  'expert/turn/watch': 'read',
  'expert/turn/approval/respond': 'write',
  'expert/turn/interrupt': 'write',
  'turn/start': 'write',
  'agent/execution/read': 'read',
  'thread/turn/read': 'read',
  'thread/turn/locate': 'read',
  'turn/read': 'read',
  'browser/turn/admission': 'read',
  'browser/turn/approval/read': 'read',
  'browser/turn/approval/receipt/read': 'read',
  'browser/turn/delegation/read': 'read',
  'browser/turn/delegation/watch': 'read',
  'browser/turn/outline/read': 'read',
  'browser/turn/result/read': 'read',
  'workspace/read/admission': 'read',
  'workspace/read/result': 'read',
  'turn/interrupt': 'write',
  'approval/respond': 'write',
  'events/read': 'read',
  'history/read': 'read',
  'history/watch': 'read',
  'thread/subscribe': 'read',
} as const satisfies Partial<
  Record<HarnessRequestMethod, PersistenceScope['access']>
>)

/** 已明确接线的访问方法，不接管初始化、健康、能力或精确取消订阅。 */
export type CallerAccessMethod = keyof typeof methodAccess

/** 仅转换有限协议 DTO，不对 signal、函数或服务句柄做 JSON 映射。 */
type ReadonlyData<T> = T extends readonly (infer TItem)[]
  ? readonly ReadonlyData<TItem>[]
  : T extends object
    ? { readonly [TKey in keyof T]: ReadonlyData<T[TKey]> }
    : T

/** 方法与参数保持 protocol 配对，不增加 RPC ID 或可选的自报身份。 */
export type CallerAccessRequest = {
  [TMethod in CallerAccessMethod]: {
    readonly method: TMethod
    readonly params: ReadonlyData<HarnessRequestParams<TMethod>>
  }
}[CallerAccessMethod]

/** 授权器只取得方法目标，不读取文本、分页 cursor、预算或审批决定内容。 */
export type CallerAccessTarget = {
  [TMethod in CallerAccessMethod]: {
    readonly method: TMethod
    readonly target: TMethod extends 'thread/list'
      ? { readonly searchHistory?: true; readonly includeInternal?: true }
      : Readonly<
          Pick<
            HarnessRequestParams<TMethod>,
            Extract<
              keyof HarnessRequestParams<TMethod>,
              | 'threadId'
              | (TMethod extends PluginMethod
                  ? 'pluginId' | 'side' | 'version'
                  : never)
              | 'skillId'
              | 'workflowRunId'
              | 'jobId'
              | 'serverId'
              | 'serverRevision'
              | 'expectedBatch'
              | (TMethod extends
                  | 'history/read'
                  | 'history/watch'
                  | 'agent/execution/read'
                  | 'thread/turn/read'
                  | 'thread/turn/locate'
                  ? 'throughSeq'
                  : never)
              | 'turnId'
              | (TMethod extends 'expert/turn/watch' | 'agent/execution/read'
                  ? 'acceptedSeq'
                  : never)
              | 'approvalId'
              | 'invocationId'
              | 'expertId'
              | 'expertRevision'
              | 'taskId'
              | 'configRevision'
              | 'targetConfigRevision'
              | 'registrationId'
              | 'enabled'
            >
          >
        >
  }
}[CallerAccessMethod]

/** 可信授权器的本次输入；内部入口同样必须核对当前权限与真实归属。 */
export interface CallerAuthorizationRequest {
  readonly caller: CallerContext
  readonly operation: CallerAccessTarget
  /** 这是持久化访问种类，不是工具资源的 readOnly 或派发许可。 */
  readonly access: PersistenceScope['access']
}

/** 只返回权威范围引用，授权器不能替换 Caller、目标或自行提升访问种类。 */
export type CallerAccessDecision =
  | { readonly allowed: false; readonly authorization?: never }
  | {
      readonly allowed: true
      readonly authorization: PersistenceScope['authorization']
    }

/** 每次解析均调用；必须核对连接有效性、主体/目标归属和当前策略，不缓存永久放行。 */
export type CallerAccessAuthorizer = (
  request: CallerAuthorizationRequest,
  options?: RuntimeReadOptions,
) => Promise<CallerAccessDecision>

/** 本次访问的冻结快照，不是可长期缓存或跨目标复用的授权凭据。 */
export interface ResolvedCallerAccess {
  readonly caller: CallerContext
  readonly request: CallerAccessRequest
  readonly scope: PersistenceScope
}

/** 注入 Core 命令/查询的窄解析面，不持有连接订阅表或资源派发能力。 */
export interface CallerAccessResolver {
  /** 构造 owner 须与 Core 当前 Host 核对，字段本身不证明写入资格或实时存活。 */
  readonly hostEpoch: CallerContext['hostEpoch']
  readonly resolve: (
    caller: CallerContext,
    request: CallerAccessRequest,
    options?: RuntimeReadOptions,
  ) => Promise<RuntimeResult<ResolvedCallerAccess>>
}

/** 先检查整个 JSON 对象图，保证后续读取不会执行 getter。 */
function record(input: unknown): Record<string, JsonValue> {
  const value = JsonValueSchema.parse(input)
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('访问边界要求普通 JSON 对象')
  return value
}

/** 内部数据同样严格限定自身字段，不接受隐藏的替代身份或权限字段。 */
function keys(
  value: Record<string, JsonValue>,
  expected: readonly string[],
): void {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(value, key))
  )
    throw new Error('访问边界字段不匹配')
}

/** 不 trim 身份，不把空字符串或其他值转换成有效身份。 */
function identity(value: unknown): string {
  const parsed = JsonValueSchema.parse(value)
  if (typeof parsed !== 'string' || parsed.length === 0)
    throw new Error('访问身份或范围引用必须是非空字符串')
  return parsed
}

/** 捕获连接或内部 Caller 的独立副本；结构通过不证明身份已认证。 */
function captureCaller(caller: CallerContext): CallerContext {
  const value = record(caller)
  const hostEpoch = identity(value.hostEpoch)
  if (value.type === 'connection') {
    keys(value, ['type', 'hostEpoch', 'session'])
    return {
      type: 'connection',
      hostEpoch,
      session: InitializeSessionSchema.parse(value.session),
    }
  }
  if (value.type === 'internal') {
    keys(value, ['type', 'hostEpoch', 'principal'])
    const data = record(value.principal)
    keys(data, ['profileId', 'subjectId'])
    return {
      type: 'internal',
      hostEpoch,
      principal: {
        profileId: identity(data.profileId),
        subjectId: identity(data.subjectId),
      },
    }
  }
  throw new Error('未知 Caller 入口')
}

/** 参数直接交给本项目的窄 Schema，不合成示意 RPC 或重复公共 DTO。 */
function captureRequest(request: CallerAccessRequest): CallerAccessRequest {
  const value = record(request)
  keys(value, ['method', 'params'])
  switch (value.method) {
    case 'diagnostics/access':
      return {
        method: value.method,
        params: inspectionParams[value.method].parse(value.params),
      }
    case 'context/read':
      return {
        method: value.method,
        params: inspectionParams[value.method].parse(value.params),
      }
    case 'artifact/release':
      return {
        method: value.method,
        params: inspectionParams[value.method].parse(value.params),
      }
    case 'artifact/read':
      return {
        method: value.method,
        params: inspectionParams[value.method].parse(value.params),
      }
    case 'workflow/list':
      return {
        method: value.method,
        params: workflowParams[value.method].parse(value.params),
      }
    case 'workflow/read':
      return {
        method: value.method,
        params: workflowParams[value.method].parse(value.params),
      }
    case 'workflow/submit':
      return {
        method: value.method,
        params: workflowParams[value.method].parse(value.params),
      }
    case 'workflow/admission/read':
      return {
        method: value.method,
        params: workflowParams[value.method].parse(value.params),
      }
    case 'workflow/cancel':
      return {
        method: value.method,
        params: workflowParams[value.method].parse(value.params),
      }
    case 'jobs/list':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'jobs/read':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'jobs/events/read':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'jobs/submit':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'jobs/admission/read':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'jobs/cancel':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'jobs/watch':
      return {
        method: value.method,
        params: jobsParams[value.method].parse(value.params),
      }
    case 'expert/task/read':
      return {
        method: value.method,
        params: ExpertTaskTargetSchema.parse(value.params),
      }
    case 'expert/task/cancel':
      return {
        method: value.method,
        params: ExpertTaskCancelParamsSchema.parse(value.params),
      }
    case 'expert/task/cancel/approval/respond':
      return {
        method: value.method,
        params: ExpertTaskCancelApprovalParamsSchema.parse(value.params),
      }
    case 'expert/task/refresh':
      return {
        method: value.method,
        params: ExpertTaskRefreshParamsSchema.parse(value.params),
      }
    case 'chat/turn/thread/create':
      return {
        method: value.method,
        params: ChatTurnCreateParamsSchema.parse(value.params),
      }
    case 'chat/turn/start':
      return {
        method: value.method,
        params: ChatTurnStartParamsSchema.parse(value.params),
      }
    case 'chat/turn/admission':
      return {
        method: value.method,
        params: ChatTurnAdmissionParamsSchema.parse(value.params),
      }
    case 'expert/turn/capability':
      return {
        method: value.method,
        params: ExpertTurnSelectionSchema.parse(value.params),
      }
    case 'expert/turn/thread/create':
      return {
        method: value.method,
        params: ExpertTurnSelectionSchema.parse(value.params),
      }
    case 'expert/turn/start':
      return {
        method: value.method,
        params: ExpertTurnStartParamsSchema.parse(value.params),
      }
    case 'expert/turn/admission':
      return {
        method: value.method,
        params: ExpertTurnAdmissionParamsSchema.parse(value.params),
      }
    case 'expert/turn/watch':
      return {
        method: value.method,
        params: ExpertTurnWatchParamsSchema.parse(value.params),
      }
    case 'expert/turn/read':
      return {
        method: value.method,
        params: ExpertTurnTargetSchema.parse(value.params),
      }
    case 'expert/turn/approval/respond':
      return {
        method: value.method,
        params: ExpertTurnApprovalParamsSchema.parse(value.params),
      }
    case 'expert/turn/interrupt':
      return {
        method: value.method,
        params: ExpertTurnTargetSchema.parse(value.params),
      }
    case 'agent/expert/skills/read':
      return {
        method: value.method,
        params: AgentExpertSkillsParamsSchema.parse(value.params),
      }
    case 'agent/discovery/refresh':
      return {
        method: value.method,
        params: AgentDiscoveryRefreshParamsSchema.parse(value.params),
      }
    case 'agent/expert/config/change':
    case 'agent/expert/config/change/read':
      return {
        method: value.method,
        params: AgentExpertConfigChangeParamsSchema.parse(value.params),
      }
    case 'agent/expert/unregister':
    case 'agent/expert/unregistration/read':
      return {
        method: value.method,
        params: AgentExpertUnregistrationParamsSchema.parse(value.params),
      }
    case 'agent/expert/register':
    case 'agent/expert/registration/read':
      return {
        method: value.method,
        params: AgentExpertRegistrationParamsSchema.parse(value.params),
      }
    case 'agent/expert/enabled/set':
      return {
        method: value.method,
        params: AgentExpertEnabledParamsSchema.parse(value.params),
      }
    case 'agent/expert/candidates/read':
    case 'agent/expert/registration/list':
    case 'agent/expert/config/candidates/read':
    case 'agent/expert/settings/read':
    case 'agent/list':
      return {
        method: value.method,
        params: AgentListParamsSchema.parse(value.params),
      }
    case 'mcp/list':
      return {
        method: value.method,
        params: McpListParamsSchema.parse(value.params),
      }
    case 'mcp/discover':
      return {
        method: value.method,
        params: McpDiscoverParamsSchema.parse(value.params),
      }
    case 'skill/list':
      return {
        method: value.method,
        params: SkillListParamsSchema.parse(value.params),
      }
    case 'skill/read':
      return {
        method: value.method,
        params: SkillReadParamsSchema.parse(value.params),
      }
    case 'service/catalog/watch':
      return {
        method: value.method,
        params: ServiceWatchParamsSchema.parse(value.params),
      }
    case 'preset/list':
      return {
        method: value.method,
        params: PresetListParamsSchema.parse(value.params),
      }
    case 'model/list':
      return {
        method: value.method,
        params: ModelListParamsSchema.parse(value.params),
      }
    case 'ui/contributions/read':
      return {
        method: value.method,
        params: PluginsSnapshotParamsSchema.parse(value.params),
      }
    case 'ui/presentation/set':
      return {
        method: value.method,
        params: PresentationChangeSchema.parse(value.params),
      }
    case 'plugins/settings/read':
      return {
        method: value.method,
        params: PluginSettingsParamsSchema.parse(value.params),
      }
    case 'plugins/mutation/read':
      return {
        method: value.method,
        params: PluginMutationSchema.parse(value.params),
      }
    case 'plugins/enabled/set':
      return {
        method: value.method,
        params: PluginEnabledParamsSchema.parse(value.params),
      }
    case 'plugins/snapshot':
      return {
        method: value.method,
        params: PluginsSnapshotParamsSchema.parse(value.params),
      }
    case 'rollout/export':
      return {
        method: value.method,
        params: RolloutExportParamsSchema.parse(value.params),
      }
    case 'diagnostics/export':
    case 'diagnostics/read':
      return {
        method: value.method,
        params: DiagnosticsReadParamsSchema.parse(value.params),
      }
    case 'thread/create':
      return {
        method: value.method,
        params: ThreadCreateParamsSchema.parse(value.params),
      }
    case 'thread/read':
      return {
        method: value.method,
        params: ThreadReadParamsSchema.parse(value.params),
      }
    case 'thread/list/watch':
      return {
        method: value.method,
        params: ThreadListWatchParamsSchema.parse(value.params),
      }
    case 'thread/list':
      return {
        method: value.method,
        params: ThreadListParamsSchema.parse(value.params),
      }
    case 'thread/resume':
      return {
        method: value.method,
        params: ThreadResumeParamsSchema.parse(value.params),
      }
    case 'turn/start':
      return {
        method: value.method,
        params: TurnStartParamsSchema.parse(value.params),
      }
    case 'browser/turn/admission':
      return {
        method: value.method,
        params: BrowserTurnAdmissionParamsSchema.parse(value.params),
      }
    case 'browser/turn/outline/read':
    case 'browser/turn/delegation/read':
    case 'browser/turn/delegation/watch':
      return {
        method: value.method,
        params: BrowserTurnDelegationReadParamsSchema.parse(value.params),
      }
    case 'workspace/read/admission':
      return {
        method: value.method,
        params: WorkspaceReadStartParamsSchema.parse(value.params),
      }
    case 'browser/turn/approval/read':
    case 'browser/turn/result/read':
    case 'workspace/read/result':
    case 'turn/read':
      return {
        method: value.method,
        params: TurnReadParamsSchema.parse(value.params),
      }
    case 'turn/interrupt':
      return {
        method: value.method,
        params: TurnInterruptParamsSchema.parse(value.params),
      }
    case 'browser/turn/approval/receipt/read':
      return {
        method: value.method,
        params: ApprovalTargetSchema.parse(value.params),
      }
    case 'approval/respond':
      return {
        method: value.method,
        params: ApprovalRespondParamsSchema.parse(value.params),
      }
    case 'events/read':
      return {
        method: value.method,
        params: EventsReadParamsSchema.parse(value.params),
      }
    case 'thread/turn/locate':
      return {
        method: value.method,
        params: ThreadTurnLocateParamsSchema.parse(value.params),
      }
    case 'agent/execution/read':
      return {
        method: value.method,
        params: AgentExecutionParamsSchema.parse(value.params),
      }
    case 'thread/turn/read':
      return {
        method: value.method,
        params: ThreadTurnReadParamsSchema.parse(value.params),
      }
    case 'history/watch':
      return {
        method: value.method,
        params: HistoryWatchParamsSchema.parse(value.params),
      }
    case 'history/read':
      return {
        method: value.method,
        params: HistoryReadParamsSchema.parse(value.params),
      }
    case 'thread/subscribe':
      return {
        method: value.method,
        params: ThreadSubscribeParamsSchema.parse(value.params),
      }
    default:
      throw new Error('此方法不属于 Core 访问入口')
  }
}

/** 最小目标来自已解析参数；Profile/subject/connection 从不取自业务参数。 */
function targetOf(request: CallerAccessRequest): CallerAccessTarget {
  switch (request.method) {
    case 'expert/turn/watch':
      return { method: request.method, target: request.params }
    case 'thread/turn/locate':
      return { method: request.method, target: request.params }
    case 'agent/execution/read':
      return { method: request.method, target: request.params }
    case 'thread/turn/read':
      return { method: request.method, target: request.params }
    case 'history/watch':
      return {
        method: request.method,
        target: {
          threadId: request.params.threadId,
          throughSeq: request.params.throughSeq,
        },
      }
    case 'history/read': {
      const { threadId, throughSeq } = request.params
      return {
        method: request.method,
        target: { threadId, ...(throughSeq !== undefined && { throughSeq }) },
      }
    }
    case 'agent/expert/config/change':
    case 'agent/expert/config/change/read': {
      const { expertId, configRevision, targetConfigRevision, registrationId } =
        request.params
      return {
        method: request.method,
        target: {
          expertId,
          configRevision,
          registrationId,
          targetConfigRevision,
        },
      }
    }
    case 'agent/expert/unregister':
    case 'agent/expert/unregistration/read': {
      const { expertId, configRevision, registrationId } = request.params
      return {
        method: request.method,
        target: { expertId, configRevision, registrationId },
      }
    }
    case 'agent/expert/register':
    case 'agent/expert/registration/read': {
      const { expertId, configRevision } = request.params
      return { method: request.method, target: { expertId, configRevision } }
    }
    case 'expert/task/read':
    case 'expert/task/cancel':
    case 'expert/task/cancel/approval/respond':
    case 'expert/task/refresh': {
      const { threadId, turnId, expertId, expertRevision, taskId } =
        request.params
      return {
        method: request.method,
        target: { threadId, turnId, expertId, expertRevision, taskId },
      }
    }
    case 'expert/turn/approval/respond': {
      const {
        threadId,
        turnId,
        expertId,
        expertRevision,
        approvalId,
        invocationId,
      } = request.params
      return {
        method: request.method,
        target: {
          threadId,
          turnId,
          expertId,
          expertRevision,
          approvalId,
          invocationId,
        },
      }
    }
    case 'expert/turn/interrupt':
    case 'expert/turn/read': {
      const { threadId, turnId, expertId, expertRevision } = request.params
      return {
        method: request.method,
        target: { threadId, turnId, expertId, expertRevision },
      }
    }
    case 'expert/turn/start':
    case 'expert/turn/admission': {
      const { threadId, expertId, expertRevision } = request.params
      return {
        method: request.method,
        target: { threadId, expertId, expertRevision },
      }
    }
    case 'expert/turn/capability':
    case 'expert/turn/thread/create':
    case 'agent/expert/skills/read': {
      const { expertId, expertRevision } = request.params
      return { method: request.method, target: { expertId, expertRevision } }
    }
    case 'agent/expert/enabled/set': {
      const { expertId, configRevision, enabled } = request.params
      return {
        method: request.method,
        target: { expertId, configRevision, enabled },
      }
    }
    case 'agent/expert/candidates/read':
    case 'agent/expert/registration/list':
    case 'agent/expert/config/candidates/read':
    case 'agent/expert/settings/read':
    case 'agent/discovery/refresh':
    case 'agent/list':
    case 'model/list':
    case 'mcp/list':
    case 'workflow/list':
    case 'workflow/submit':
    case 'workflow/admission/read':
    case 'jobs/list':
    case 'jobs/submit':
    case 'jobs/admission/read':
    case 'jobs/watch':
    case 'skill/list':
    case 'service/catalog/watch':
    case 'preset/list':
    case 'ui/contributions/read':
    case 'plugins/settings/read':
    case 'plugins/snapshot':
    case 'thread/create':
    case 'chat/turn/thread/create':
    case 'thread/list/watch':
      return { method: request.method, target: {} }
    case 'workflow/read':
    case 'workflow/cancel':
      return { method: request.method, target: { ...request.params } }
    case 'jobs/read':
    case 'jobs/events/read':
    case 'jobs/cancel':
      return {
        method: request.method,
        target: {
          threadId: request.params.threadId,
          jobId: request.params.jobId,
        },
      }
    case 'ui/presentation/set': {
      const {
        pluginId,
        version,
        side,
        configRevision,
        enabled,
        expertId,
        expertRevision,
      } = request.params
      return {
        method: request.method,
        target: {
          pluginId,
          version,
          side,
          configRevision,
          enabled,
          expertId,
          expertRevision,
        },
      }
    }
    case 'plugins/mutation/read':
    case 'plugins/enabled/set': {
      const { pluginId, version, side, configRevision, enabled } =
        request.params
      return {
        method: request.method,
        target: { pluginId, version, side, configRevision, enabled },
      }
    }
    case 'mcp/discover':
      return { method: request.method, target: { ...request.params } }
    case 'skill/read':
      return {
        method: request.method,
        target: { skillId: request.params.skillId },
      }
    case 'thread/list':
      // 仅暴露所需权限，策略不接触正文、标题或分页游标。
      return {
        method: request.method,
        target: {
          ...(request.params.query !== undefined && { searchHistory: true }),
          ...(request.params.includeInternal && { includeInternal: true }),
        },
      }
    case 'browser/turn/outline/read':
    case 'browser/turn/delegation/read':
    case 'browser/turn/delegation/watch':
    case 'browser/turn/approval/read':
    case 'browser/turn/result/read':
    case 'workspace/read/result':
    case 'turn/read':
    case 'turn/interrupt':
      return {
        method: request.method,
        target: {
          threadId: request.params.threadId,
          turnId: request.params.turnId,
        },
      }
    case 'approval/respond':
    case 'browser/turn/approval/receipt/read':
      return {
        method: request.method,
        target: {
          threadId: request.params.threadId,
          turnId: request.params.turnId,
          approvalId: request.params.approvalId,
          invocationId: request.params.invocationId,
        },
      }
    default:
      return {
        method: request.method,
        target: { threadId: request.params.threadId },
      }
  }
}

/** 只冻结已经严格解析的有限 JSON 副本，不冻结调用者原对象或 AbortSignal。 */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** 选项含原生 signal，单独核对字段描述符，不以 JSON 规则处理句柄。 */
function captureOptions(
  options?: RuntimeReadOptions,
): RuntimeReadOptions | undefined {
  if (options === undefined) return undefined
  if (
    options === null ||
    typeof options !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options))
  )
    throw new Error('访问读取选项必须是普通对象')
  const names = Reflect.ownKeys(options)
  if (names.length === 0) return Object.freeze({})
  const descriptor = Object.getOwnPropertyDescriptor(options, 'signal')
  if (
    names.length !== 1 ||
    names[0] !== 'signal' ||
    descriptor === undefined ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value') ||
    !(descriptor.value instanceof AbortSignal)
  )
    throw new Error('访问读取选项只接受原生 signal')
  return Object.freeze({ signal: descriptor.value })
}

/** 授权结果也先校验并捕获，拒绝第二份主体、目标、访问种类或附加执行许可。 */
function captureDecision(decision: CallerAccessDecision): CallerAccessDecision {
  const value = record(decision)
  if (value.allowed === false) {
    keys(value, ['allowed'])
    return { allowed: false }
  }
  if (value.allowed !== true) throw new Error('授权结果必须明确允许或拒绝')
  keys(value, ['allowed', 'authorization'])
  const authorization = record(value.authorization)
  keys(authorization, ['scopeId', 'policyRevision'])
  return {
    allowed: true,
    authorization: {
      scopeId: identity(authorization.scopeId),
      policyRevision: identity(authorization.policyRevision),
    },
  }
}

const scopedOperationSchemas = {
  ...inspectionParams,
  ...workflowParams,
  ...jobsParams,
  'expert/task/read': ExpertTaskTargetSchema,
  'expert/task/refresh': ExpertTaskRefreshParamsSchema,
  'expert/task/cancel': ExpertTaskCancelParamsSchema,
  'expert/task/cancel/approval/respond': ExpertTaskCancelApprovalParamsSchema,
  'chat/turn/thread/create': ChatTurnCreateParamsSchema,
  'chat/turn/start': ChatTurnStartParamsSchema,
  'chat/turn/admission': ChatTurnAdmissionParamsSchema,
  'expert/turn/capability': ExpertTurnSelectionSchema,
  'expert/turn/thread/create': ExpertTurnSelectionSchema,
  'expert/turn/start': ExpertTurnStartParamsSchema,
  'expert/turn/admission': ExpertTurnAdmissionParamsSchema,
  'expert/turn/read': ExpertTurnTargetSchema,
  'expert/turn/watch': ExpertTurnWatchParamsSchema,
  'expert/turn/approval/respond': ExpertTurnApprovalParamsSchema,
  'expert/turn/interrupt': ExpertTurnTargetSchema,
  'agent/expert/skills/read': AgentExpertSkillsParamsSchema,
  'agent/discovery/refresh': AgentDiscoveryRefreshParamsSchema,
  'agent/expert/candidates/read': AgentListParamsSchema,
  'agent/expert/register': AgentExpertRegistrationParamsSchema,
  'agent/expert/registration/list': AgentListParamsSchema,
  'agent/expert/unregister': AgentExpertUnregistrationParamsSchema,
  'agent/expert/unregistration/read': AgentExpertUnregistrationParamsSchema,
  'agent/expert/config/candidates/read': AgentListParamsSchema,
  'agent/expert/config/change': AgentExpertConfigChangeParamsSchema,
  'agent/expert/config/change/read': AgentExpertConfigChangeParamsSchema,
  'agent/expert/registration/read': AgentExpertRegistrationParamsSchema,
  'agent/expert/settings/read': AgentListParamsSchema,
  'agent/expert/enabled/set': AgentExpertEnabledParamsSchema,
  'agent/list': AgentListParamsSchema,
  'model/list': ModelListParamsSchema,
  'mcp/list': McpListParamsSchema,
  'mcp/discover': McpDiscoverParamsSchema,
  'skill/list': SkillListParamsSchema,
  'skill/read': SkillReadParamsSchema,
  'service/catalog/watch': ServiceWatchParamsSchema,
  'preset/list': PresetListParamsSchema,
  'ui/contributions/read': PluginsSnapshotParamsSchema,
  'ui/presentation/set': PresentationChangeSchema,
  'plugins/settings/read': PluginSettingsParamsSchema,
  'plugins/mutation/read': PluginMutationSchema,
  'plugins/enabled/set': PluginEnabledParamsSchema,
  'plugins/snapshot': PluginsSnapshotParamsSchema,
  'diagnostics/read': DiagnosticsReadParamsSchema,
  'diagnostics/export': DiagnosticsExportParamsSchema,
  'rollout/export': RolloutExportParamsSchema,
  'workspace/read/admission': WorkspaceReadStartParamsSchema,
  'workspace/read/result': TurnReadParamsSchema,
  'browser/turn/admission': BrowserTurnAdmissionParamsSchema,
  'browser/turn/approval/read': TurnReadParamsSchema,
  'browser/turn/approval/receipt/read': ApprovalTargetSchema,
  'browser/turn/outline/read': BrowserTurnDelegationReadParamsSchema,
  'browser/turn/delegation/read': BrowserTurnDelegationReadParamsSchema,
  'browser/turn/delegation/watch': BrowserTurnDelegationReadParamsSchema,
  'thread/list/watch': ThreadListWatchParamsSchema,
  'thread/list': ThreadListParamsSchema,
  'agent/execution/read': AgentExecutionParamsSchema,
  'thread/turn/read': ThreadTurnReadParamsSchema,
  'thread/turn/locate': ThreadTurnLocateParamsSchema,
  'history/watch': HistoryWatchParamsSchema,
  'history/read': HistoryReadParamsSchema,
  'browser/turn/result/read': TurnReadParamsSchema,
}

type ScopedOperationRequest = Extract<
  CallerAccessRequest,
  { method: keyof typeof scopedOperationSchemas }
>

/** 独立控制面共同核对原授权结果、调用身份和操作种类。 */
async function authorizeScopedOperation(
  access: CallerAccessResolver,
  input: CallerContext,
  requested: ScopedOperationRequest,
  options?: RuntimeReadOptions,
): Promise<RuntimeResult<PersistenceScope>> {
  const caller = freeze(captureCaller(input))
  const request = freeze(captureRequest(requested))
  const reads = captureOptions(options)
  reads?.signal?.throwIfAborted()
  const result = await access.resolve(caller, request, reads)
  reads?.signal?.throwIfAborted()
  return captureResult(result, (value) =>
    captureScope(value, caller, request, access.hostEpoch, (_, raw) =>
      scopedOperationSchemas[requested.method].parse(raw),
    ),
  )
}

export function authorizeInspection(
  access: CallerAccessResolver,
  caller: CallerContext,
  request: Extract<ScopedOperationRequest, { method: InspectionMethod }>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, request, options)
}
export type BackgroundOperation = Extract<
  ScopedOperationRequest,
  { method: JobsMethod | WorkflowMethod }
>
export function authorizeBackground(
  access: CallerAccessResolver,
  caller: CallerContext,
  request: BackgroundOperation,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, request, options)
}

export function authorizeServiceCatalog(
  access: CallerAccessResolver,
  caller: CallerContext,
  request: Extract<
    ScopedOperationRequest,
    {
      method:
        | PluginMethod
        | 'mcp/list'
        | 'mcp/discover'
        | 'skill/list'
        | 'skill/read'
        | 'service/catalog/watch'
    }
  >,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, request, options)
}

export type ChatTurnOperation = Extract<
  ScopedOperationRequest,
  { method: `chat/turn/${string}` | 'preset/list' }
>
export function authorizeChatTurn(
  access: CallerAccessResolver,
  caller: CallerContext,
  request: ChatTurnOperation,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, request, options)
}

export type ExpertTurnOperation = Extract<
  ScopedOperationRequest,
  { method: `expert/turn/${string}` | `expert/task/${string}` }
>

/** 签名入口单独授权。只有原专家与执行身份进入策略检查，不向授权器交付正文或决定。 */
export function authorizeExpertTurn(
  access: CallerAccessResolver,
  caller: CallerContext,
  request: ExpertTurnOperation,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, request, options)
}

/** 仅持有目录读取权不能枚举候选，也不能提交或查询注册请求。 */
export function authorizeAgentExpertCandidates(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentListParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/expert/candidates/read', params },
    options,
  )
}

export function authorizeAgentExpertRegistration(
  access: CallerAccessResolver,
  caller: CallerContext,
  method: 'agent/expert/register' | 'agent/expert/registration/read',
  params: Readonly<AgentExpertRegistrationParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, { method, params }, options)
}

/** 运行时注册身份单独授权，不能从启停或目录可见性推断。 */
export function authorizeAgentExpertRegistrations(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentListParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/expert/registration/list', params },
    options,
  )
}

export function authorizeAgentExpertConfigCandidates(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentListParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/expert/config/candidates/read', params },
    options,
  )
}

export function authorizeAgentExpertConfigChange(
  access: CallerAccessResolver,
  caller: CallerContext,
  method: 'agent/expert/config/change' | 'agent/expert/config/change/read',
  params: Readonly<AgentExpertConfigChangeParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, { method, params }, options)
}

export function authorizeAgentExpertUnregistration(
  access: CallerAccessResolver,
  caller: CallerContext,
  method: 'agent/expert/unregister' | 'agent/expert/unregistration/read',
  params: Readonly<AgentExpertUnregistrationParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(access, caller, { method, params }, options)
}

/** 管理快照还包含未发布的配置引用，不能借用已发布目录的读取许可。 */
export function authorizeAgentExpertSettings(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentListParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/expert/settings/read', params },
    options,
  )
}

/** 启停独立核对原配置、目标状态和完整请求，重新发现许可不包含此操作。 */
export function authorizeAgentExpertEnabled(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentExpertEnabledParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/expert/enabled/set', params },
    options,
  )
}

/** 显式重新发现涉及远端请求，不能借用 agent/list 的读取许可。 */
export function authorizeAgentDiscoveryRefresh(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentDiscoveryRefreshParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/discovery/refresh', params },
    options,
  )
}

/** 目录读取保留原授权范围，Host 仍须逐项核对专家权限。 */
export function authorizeAgentList(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentListParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/list', params },
    options,
  )
}

/** 单独核对已选专家和原版本，不携带模型执行授权。 */
export function authorizeAgentExpertSkills(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentExpertSkillsParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/expert/skills/read', params },
    options,
  )
}

export async function authorizeModelList(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<ModelListParams>,
  options?: RuntimeReadOptions,
): Promise<RuntimeResult<ExecutionPrincipal>> {
  const result = await authorizeScopedOperation(
    access,
    caller,
    { method: 'model/list', params },
    options,
  )
  return result.ok ? { ok: true, value: result.value.principal } : result
}

export function authorizePluginSnapshot(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<PluginsSnapshotParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'plugins/snapshot', params },
    options,
  )
}

export function authorizeDiagnosticsRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<DiagnosticsReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'diagnostics/read', params },
    options,
  )
}

/** 导出独立授权，读取窗口的权限不隐含导出权限。 */
export function authorizeDiagnosticsExport(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<DiagnosticsReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'diagnostics/export', params },
    options,
  )
}

/** 会话日志导出单独按目标 Thread 授权。 */
export function authorizeRolloutExport(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<RolloutExportParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'rollout/export', params },
    options,
  )
}

/** 核对接纳回执只申请原 Thread 的当前读取授权。 */
export function authorizeWorkspaceReadAdmission(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<WorkspaceReadStartParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'workspace/read/admission', params },
    options,
  )
}

/** 原接纳只申请 Thread 读取权，不借用提交或审批授权。 */
export function authorizeBrowserTurnAdmission(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<BrowserTurnAdmissionParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/admission', params },
    options,
  )
}

/** 待决审批按原 Browser Turn 单独核验当前读取授权。 */
export function authorizeBrowserTurnApprovalRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<TurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/approval/read', params },
    options,
  )
}

/** 持久回执查询只申请原调用和审批的读取范围。 */
export function authorizeBrowserTurnApprovalReceiptRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<ApprovalTarget>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/approval/receipt/read', params },
    options,
  )
}

/** 原接纳的子工具结果。领域工厂另行核验读取权、审批、原版本及结算。 */
export function authorizeBrowserTurnOutlineRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<BrowserTurnDelegationReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/outline/read', params },
    options,
  )
}

/** 只授权原根任务的委派投影，子执行标识由 Host 从持久化关系解析。 */
export function authorizeBrowserTurnDelegationRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<BrowserTurnDelegationReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/delegation/read', params },
    options,
  )
}

/** 观察许可只用于挂接，核对可见根会话必须另取目录读取许可。 */
export function authorizeThreadDirectory(
  access: CallerAccessResolver,
  caller: CallerContext,
  method: 'thread/list' | 'thread/list/watch',
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method, params: {} },
    options,
  )
}

/** 只授权定位一条引用，不借出执行或正文权限。 */
export function authorizeThreadTurnLocate(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<ThreadTurnLocateParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'thread/turn/locate', params },
    options,
  )
}

/** 独立核对原 Thread、原 Turn 与已见引用水位。 */
export function authorizeAgentExecutionRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<AgentExecutionParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'agent/execution/read', params },
    options,
  )
}

export function authorizeThreadTurnRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<ThreadTurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'thread/turn/read', params },
    options,
  )
}

/** 持续观察和历史正文各自取权。观察者不能把订阅许可当作正文许可。 */
export function authorizeHistoryWatch(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<HistoryWatchParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'history/watch', params },
    options,
  )
}

export function authorizeHistoryWindow(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<HistoryWatchParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'history/read', params },
    options,
  )
}

/** 持续观察单独授权，和单次读取使用同一原根目标。 */
export function authorizeBrowserTurnDelegationWatch(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<BrowserTurnDelegationReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/delegation/watch', params },
    options,
  )
}

/** 已提交的根 Turn 摘要使用独立的正文读取权限。 */
export function authorizeBrowserTurnResultRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<TurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'browser/turn/result/read', params },
    options,
  )
}

/** 结果预览单独核验原 Thread 和 Turn 的读取授权。 */
export function authorizeWorkspaceReadResult(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<TurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedOperation(
    access,
    caller,
    { method: 'workspace/read/result', params },
    options,
  )
}

/**
 * 创建绑定当前 Host 的访问解析器；不提供默认授权器或本地信任捷径。
 * 授权器负责当前认证/撤权及目标归属，Storage 仍须在实际读写点执行范围和 Host fencing。
 */
export function createCallerAccess(
  hostEpoch: CallerContext['hostEpoch'],
  authorize: CallerAccessAuthorizer,
): CallerAccessResolver {
  const epoch = identity(hostEpoch)
  if (typeof authorize !== 'function')
    throw new Error('必须注入可信 Caller 授权器')
  return Object.freeze({
    hostEpoch: epoch,
    resolve: async (
      caller: CallerContext,
      request: CallerAccessRequest,
      options?: RuntimeReadOptions,
    ): Promise<RuntimeResult<ResolvedCallerAccess>> => {
      const capturedCaller = freeze(captureCaller(caller))
      const capturedRequest = freeze(captureRequest(request))
      const readOptions = captureOptions(options)
      readOptions?.signal?.throwIfAborted()
      if (capturedCaller.hostEpoch !== epoch)
        return freeze({
          ok: false,
          error: {
            message: '调用所属 Host 已失效',
            data: {
              code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
              retryable: true,
            },
          },
        })
      const access = methodAccess[capturedRequest.method]
      const authorizationRequest = freeze({
        caller: capturedCaller,
        operation: targetOf(capturedRequest),
        access,
      })
      const rawDecision = await authorize(authorizationRequest, readOptions)
      // 等待期间取消不能移交新访问快照；授权器仍负责收尾自己的查询资源。
      readOptions?.signal?.throwIfAborted()
      const decision = captureDecision(rawDecision)
      if (!decision.allowed)
        return freeze({
          ok: false,
          error: {
            message: '当前主体没有此操作权限',
            data: {
              code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
              retryable: false,
            },
          },
        })
      const source =
        capturedCaller.type === 'connection'
          ? capturedCaller.session
          : capturedCaller.principal
      const principal: ExecutionPrincipal = {
        profileId: source.profileId,
        subjectId: source.subjectId,
      }
      return freeze({
        ok: true,
        value: {
          caller: capturedCaller,
          request: capturedRequest,
          scope: {
            hostEpoch: epoch,
            principal,
            authorization: decision.authorization,
            access,
          },
        },
      })
    },
  })
}
