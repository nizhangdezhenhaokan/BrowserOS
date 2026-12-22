import { z } from 'zod'
import { JSON_RPC_ERROR_CODES } from '../rpc/errors'
import type { JsonRpcNotification, JsonRpcRequest } from '../rpc/messages'
import {
  JsonRpcErrorResponseSchema,
  JsonRpcIdSchema,
  JsonRpcNotificationSchema,
  type JsonRpcParseResult,
  JsonRpcRequestSchema,
  parseJsonRpcMessage,
} from '../rpc/schema'
import {
  AgentDiscoveryChangedNotificationSchema,
  AgentDiscoveryRefreshRequestSchema,
  AgentDiscoveryRefreshSuccessResponseSchema,
  AgentDiscoveryWatchRequestSchema,
  AgentDiscoveryWatchSuccessResponseSchema,
  AgentExpertCandidatesReadRequestSchema,
  AgentExpertCandidatesReadSuccessResponseSchema,
  AgentExpertConfigCandidatesReadRequestSchema,
  AgentExpertConfigCandidatesReadSuccessResponseSchema,
  AgentExpertConfigChangeReadRequestSchema,
  AgentExpertConfigChangeReadSuccessResponseSchema,
  AgentExpertConfigChangeRequestSchema,
  AgentExpertConfigChangeSuccessResponseSchema,
  AgentExpertEnabledSetRequestSchema,
  AgentExpertEnabledSetSuccessResponseSchema,
  AgentExpertRegisterRequestSchema,
  AgentExpertRegisterSuccessResponseSchema,
  AgentExpertRegistrationListRequestSchema,
  AgentExpertRegistrationListSuccessResponseSchema,
  AgentExpertRegistrationReadRequestSchema,
  AgentExpertRegistrationReadSuccessResponseSchema,
  AgentExpertSettingsReadRequestSchema,
  AgentExpertSettingsReadSuccessResponseSchema,
  AgentExpertSkillsReadRequestSchema,
  AgentExpertSkillsReadSuccessResponseSchema,
  AgentExpertUnregisterRequestSchema,
  AgentExpertUnregisterSuccessResponseSchema,
  AgentExpertUnregistrationReadRequestSchema,
  AgentExpertUnregistrationReadSuccessResponseSchema,
  AgentListChangedNotificationSchema,
  AgentListRequestSchema,
  AgentListSuccessResponseSchema,
  AgentListWatchRequestSchema,
  AgentListWatchSuccessResponseSchema,
} from './agent'
import {
  AgentExecutionRequestSchema,
  AgentExecutionSuccessResponseSchema,
} from './agent-execution'
import {
  ApprovalRespondRequestSchema,
  ApprovalRespondSuccessResponseSchema,
} from './approval'
import {
  BrowserTurnAdmissionRequestSchema,
  BrowserTurnAdmissionSuccessResponseSchema,
  BrowserTurnApprovalReadRequestSchema,
  BrowserTurnApprovalReadSuccessResponseSchema,
  BrowserTurnApprovalReceiptReadRequestSchema,
  BrowserTurnApprovalReceiptReadSuccessResponseSchema,
  BrowserTurnDelegationChangedNotificationSchema,
  BrowserTurnDelegationReadRequestSchema,
  BrowserTurnDelegationReadSuccessResponseSchema,
  BrowserTurnDelegationUnwatchRequestSchema,
  BrowserTurnDelegationUnwatchSuccessResponseSchema,
  BrowserTurnDelegationWatchRequestSchema,
  BrowserTurnDelegationWatchSuccessResponseSchema,
  BrowserTurnInterruptRequestSchema,
  BrowserTurnOutlineReadRequestSchema,
  BrowserTurnOutlineReadSuccessResponseSchema,
  BrowserTurnResultReadRequestSchema,
  BrowserTurnResultReadSuccessResponseSchema,
  BrowserTurnStartRequestSchema,
  BrowserTurnThreadCreateRequestSchema,
} from './browser-turn'
import {
  CapabilitiesReadRequestSchema,
  CapabilitiesReadSuccessResponseSchema,
} from './capabilities'
import {
  ChatTurnAdmissionRequestSchema,
  ChatTurnAdmissionSuccessResponseSchema,
  ChatTurnCreateRequestSchema,
  ChatTurnCreateSuccessResponseSchema,
  ChatTurnStartRequestSchema,
} from './chat-turn'
import {
  DiagnosticsExportRequestSchema,
  DiagnosticsExportSuccessResponseSchema,
  DiagnosticsReadRequestSchema,
  DiagnosticsReadSuccessResponseSchema,
} from './diagnostics'
import {
  EventsReadRequestSchema,
  EventsReadSuccessResponseSchema,
  ThreadEventNotificationSchema,
  ThreadSubscribeRequestSchema,
  ThreadSubscribeSuccessResponseSchema,
  ThreadUnsubscribeRequestSchema,
  ThreadUnsubscribeSuccessResponseSchema,
} from './event-stream'
import {
  ExpertTaskCancelApprovalRequestSchema,
  ExpertTaskCancelRequestSchema,
  ExpertTaskCancelSuccessResponseSchema,
  ExpertTaskReadRequestSchema,
  ExpertTaskReadSuccessResponseSchema,
  ExpertTaskRefreshRequestSchema,
  ExpertTaskRefreshSuccessResponseSchema,
} from './expert-task'
import {
  ExpertTurnAdmissionRequestSchema,
  ExpertTurnAdmissionSuccessResponseSchema,
  ExpertTurnApprovalRequestSchema,
  ExpertTurnCapabilityRequestSchema,
  ExpertTurnCapabilitySuccessResponseSchema,
  ExpertTurnChangedNotificationSchema,
  ExpertTurnInterruptRequestSchema,
  ExpertTurnReadRequestSchema,
  ExpertTurnReadSuccessResponseSchema,
  ExpertTurnStartRequestSchema,
  ExpertTurnThreadCreateRequestSchema,
  ExpertTurnUnwatchRequestSchema,
  ExpertTurnUnwatchSuccessResponseSchema,
  ExpertTurnWatchRequestSchema,
  ExpertTurnWatchSuccessResponseSchema,
} from './expert-turn'
import {
  HealthPingRequestSchema,
  HealthPingSuccessResponseSchema,
} from './health'
import {
  HistoryChangedNotificationSchema,
  HistoryReadRequestSchema,
  HistoryReadSuccessResponseSchema,
  HistoryWatchRequestSchema,
  HistoryWatchSuccessResponseSchema,
} from './history'
import {
  InitializedNotificationSchema,
  InitializeRequestSchema,
  InitializeSuccessResponseSchema,
} from './initialize'
import { inspectionRequests, inspectionResponses } from './inspection'
import {
  JobsChangedNotificationSchema,
  jobsRequests,
  jobsResponses,
} from './jobs'
import {
  McpDiscoverRequestSchema,
  McpDiscoverSuccessResponseSchema,
  McpListRequestSchema,
  McpListSuccessResponseSchema,
} from './mcp'
import type {
  HarnessClientNotification,
  HarnessClientNotificationMethod,
  HarnessNotification,
  HarnessNotificationMethod,
  HarnessRequest,
  HarnessRequestMethod,
  HarnessServerNotification,
  HarnessServerNotificationMethod,
  HarnessSuccessResponse,
} from './methods'
import { ModelListRequestSchema, ModelListSuccessResponseSchema } from './model'
import {
  PluginsSnapshotRequestSchema,
  PluginsSnapshotSuccessResponseSchema,
  pluginRequests,
  pluginResponses,
} from './plugins'
import {
  PresetListRequestSchema,
  PresetListSuccessResponseSchema,
} from './preset'
import {
  RolloutExportRequestSchema,
  RolloutExportSuccessResponseSchema,
} from './rollout'
import {
  ServiceCatalogChangedNotificationSchema,
  ServiceWatchRequestSchema,
  ServiceWatchSuccessResponseSchema,
} from './service-catalog'
import {
  SkillListRequestSchema,
  SkillListSuccessResponseSchema,
  SkillReadRequestSchema,
  SkillReadSuccessResponseSchema,
} from './skill'
import {
  ThreadCreateRequestSchema,
  ThreadCreateSuccessResponseSchema,
  ThreadListChangedNotificationSchema,
  ThreadListRequestSchema,
  ThreadListSuccessResponseSchema,
  ThreadListWatchRequestSchema,
  ThreadListWatchSuccessResponseSchema,
  ThreadReadRequestSchema,
  ThreadReadSuccessResponseSchema,
  ThreadResumeRequestSchema,
  ThreadResumeSuccessResponseSchema,
} from './thread'
import {
  ThreadTurnLocateRequestSchema,
  ThreadTurnLocateSuccessResponseSchema,
  ThreadTurnReadRequestSchema,
  ThreadTurnReadSuccessResponseSchema,
  TurnInterruptRequestSchema,
  TurnInterruptSuccessResponseSchema,
  TurnReadRequestSchema,
  TurnReadSuccessResponseSchema,
  TurnStartRequestSchema,
  TurnStartSuccessResponseSchema,
} from './turn'
import { uiRequests, uiResponses } from './ui-contributions'
import { workflowRequests, workflowResponses } from './workflow'
import {
  WorkspaceReadAdmissionRequestSchema,
  WorkspaceReadAdmissionSuccessResponseSchema,
  WorkspaceReadCurrentGrantRequestSchema,
  WorkspaceReadCurrentGrantSuccessResponseSchema,
  WorkspaceReadGrantChangedNotificationSchema,
  WorkspaceReadGrantUnwatchRequestSchema,
  WorkspaceReadGrantUnwatchSuccessResponseSchema,
  WorkspaceReadGrantWatchRequestSchema,
  WorkspaceReadGrantWatchSuccessResponseSchema,
  WorkspaceReadResultRequestSchema,
  WorkspaceReadResultSuccessResponseSchema,
  WorkspaceReadStartRequestSchema,
  WorkspaceReadThreadCreateRequestSchema,
} from './workspace-read'
/** 完整请求校验表，编译时要求与全部已知方法一一对应。 */
export const HarnessRequestSchemas = Object.freeze({
  ...inspectionRequests,
  ...workflowRequests,
  ...jobsRequests,
  initialize: InitializeRequestSchema,
  'agent/list': AgentListRequestSchema,
  'agent/expert/skills/read': AgentExpertSkillsReadRequestSchema,
  'agent/list/watch': AgentListWatchRequestSchema,
  'agent/discovery/refresh': AgentDiscoveryRefreshRequestSchema,
  'agent/discovery/watch': AgentDiscoveryWatchRequestSchema,
  'agent/expert/candidates/read': AgentExpertCandidatesReadRequestSchema,
  'agent/expert/register': AgentExpertRegisterRequestSchema,
  'agent/expert/registration/read': AgentExpertRegistrationReadRequestSchema,
  'agent/expert/registration/list': AgentExpertRegistrationListRequestSchema,
  'agent/expert/unregister': AgentExpertUnregisterRequestSchema,
  'agent/expert/unregistration/read':
    AgentExpertUnregistrationReadRequestSchema,
  'agent/expert/config/candidates/read':
    AgentExpertConfigCandidatesReadRequestSchema,
  'agent/expert/config/change': AgentExpertConfigChangeRequestSchema,
  'agent/expert/config/change/read': AgentExpertConfigChangeReadRequestSchema,
  'agent/expert/settings/read': AgentExpertSettingsReadRequestSchema,
  'agent/expert/enabled/set': AgentExpertEnabledSetRequestSchema,
  'agent/execution/read': AgentExecutionRequestSchema,
  'mcp/list': McpListRequestSchema,
  'mcp/discover': McpDiscoverRequestSchema,
  'skill/list': SkillListRequestSchema,
  'skill/read': SkillReadRequestSchema,
  'service/catalog/watch': ServiceWatchRequestSchema,
  'preset/list': PresetListRequestSchema,
  'model/list': ModelListRequestSchema,
  ...uiRequests,
  ...pluginRequests,
  'plugins/snapshot': PluginsSnapshotRequestSchema,
  'diagnostics/read': DiagnosticsReadRequestSchema,
  'diagnostics/export': DiagnosticsExportRequestSchema,
  'rollout/export': RolloutExportRequestSchema,
  'health/ping': HealthPingRequestSchema,
  'capabilities/read': CapabilitiesReadRequestSchema,
  'thread/create': ThreadCreateRequestSchema,
  'thread/read': ThreadReadRequestSchema,
  'thread/list': ThreadListRequestSchema,
  'thread/list/watch': ThreadListWatchRequestSchema,
  'thread/resume': ThreadResumeRequestSchema,
  'turn/start': TurnStartRequestSchema,
  'expert/task/read': ExpertTaskReadRequestSchema,
  'expert/task/refresh': ExpertTaskRefreshRequestSchema,
  'expert/task/cancel': ExpertTaskCancelRequestSchema,
  'expert/task/cancel/approval/respond': ExpertTaskCancelApprovalRequestSchema,
  'expert/turn/capability': ExpertTurnCapabilityRequestSchema,
  'chat/turn/thread/create': ChatTurnCreateRequestSchema,
  'chat/turn/start': ChatTurnStartRequestSchema,
  'chat/turn/admission': ChatTurnAdmissionRequestSchema,
  'expert/turn/thread/create': ExpertTurnThreadCreateRequestSchema,
  'expert/turn/start': ExpertTurnStartRequestSchema,
  'expert/turn/admission': ExpertTurnAdmissionRequestSchema,
  'expert/turn/read': ExpertTurnReadRequestSchema,
  'expert/turn/watch': ExpertTurnWatchRequestSchema,
  'expert/turn/unwatch': ExpertTurnUnwatchRequestSchema,
  'expert/turn/approval/respond': ExpertTurnApprovalRequestSchema,
  'expert/turn/interrupt': ExpertTurnInterruptRequestSchema,
  'browser/turn/thread/create': BrowserTurnThreadCreateRequestSchema,
  'browser/turn/start': BrowserTurnStartRequestSchema,
  'browser/turn/admission': BrowserTurnAdmissionRequestSchema,
  'browser/turn/interrupt': BrowserTurnInterruptRequestSchema,
  'browser/turn/approval/read': BrowserTurnApprovalReadRequestSchema,
  'browser/turn/approval/receipt/read':
    BrowserTurnApprovalReceiptReadRequestSchema,
  'browser/turn/delegation/read': BrowserTurnDelegationReadRequestSchema,
  'browser/turn/delegation/watch': BrowserTurnDelegationWatchRequestSchema,
  'browser/turn/delegation/unwatch': BrowserTurnDelegationUnwatchRequestSchema,
  'browser/turn/outline/read': BrowserTurnOutlineReadRequestSchema,
  'browser/turn/result/read': BrowserTurnResultReadRequestSchema,
  'workspace/read/grant/current': WorkspaceReadCurrentGrantRequestSchema,
  'workspace/read/grant/unwatch': WorkspaceReadGrantUnwatchRequestSchema,
  'workspace/read/grant/watch': WorkspaceReadGrantWatchRequestSchema,
  'workspace/read/thread/create': WorkspaceReadThreadCreateRequestSchema,
  'workspace/read/start': WorkspaceReadStartRequestSchema,
  'workspace/read/admission': WorkspaceReadAdmissionRequestSchema,
  'workspace/read/result': WorkspaceReadResultRequestSchema,
  'thread/turn/read': ThreadTurnReadRequestSchema,
  'thread/turn/locate': ThreadTurnLocateRequestSchema,
  'turn/read': TurnReadRequestSchema,
  'turn/interrupt': TurnInterruptRequestSchema,
  'approval/respond': ApprovalRespondRequestSchema,
  'events/read': EventsReadRequestSchema,
  'thread/subscribe': ThreadSubscribeRequestSchema,
  'thread/unsubscribe': ThreadUnsubscribeRequestSchema,
  'history/read': HistoryReadRequestSchema,
  'history/watch': HistoryWatchRequestSchema,
} satisfies {
  [TMethod in HarnessRequestMethod]: z.ZodType<HarnessRequest<TMethod>>
})

/** 成功响应按原请求方法选择，不能根据无 method 的响应猜测类型。 */
export const HarnessSuccessResponseSchemas = Object.freeze({
  ...inspectionResponses,
  ...workflowResponses,
  ...jobsResponses,
  initialize: InitializeSuccessResponseSchema,
  'agent/list': AgentListSuccessResponseSchema,
  'agent/expert/skills/read': AgentExpertSkillsReadSuccessResponseSchema,
  'agent/list/watch': AgentListWatchSuccessResponseSchema,
  'agent/discovery/refresh': AgentDiscoveryRefreshSuccessResponseSchema,
  'agent/discovery/watch': AgentDiscoveryWatchSuccessResponseSchema,
  'agent/expert/candidates/read':
    AgentExpertCandidatesReadSuccessResponseSchema,
  'agent/expert/register': AgentExpertRegisterSuccessResponseSchema,
  'agent/expert/registration/read':
    AgentExpertRegistrationReadSuccessResponseSchema,
  'agent/expert/registration/list':
    AgentExpertRegistrationListSuccessResponseSchema,
  'agent/expert/unregister': AgentExpertUnregisterSuccessResponseSchema,
  'agent/expert/unregistration/read':
    AgentExpertUnregistrationReadSuccessResponseSchema,
  'agent/expert/config/candidates/read':
    AgentExpertConfigCandidatesReadSuccessResponseSchema,
  'agent/expert/config/change': AgentExpertConfigChangeSuccessResponseSchema,
  'agent/expert/config/change/read':
    AgentExpertConfigChangeReadSuccessResponseSchema,
  'agent/expert/settings/read': AgentExpertSettingsReadSuccessResponseSchema,
  'agent/expert/enabled/set': AgentExpertEnabledSetSuccessResponseSchema,
  'agent/execution/read': AgentExecutionSuccessResponseSchema,
  'mcp/list': McpListSuccessResponseSchema,
  'mcp/discover': McpDiscoverSuccessResponseSchema,
  'skill/list': SkillListSuccessResponseSchema,
  'skill/read': SkillReadSuccessResponseSchema,
  'service/catalog/watch': ServiceWatchSuccessResponseSchema,
  'preset/list': PresetListSuccessResponseSchema,
  'model/list': ModelListSuccessResponseSchema,
  ...uiResponses,
  ...pluginResponses,
  'plugins/snapshot': PluginsSnapshotSuccessResponseSchema,
  'diagnostics/read': DiagnosticsReadSuccessResponseSchema,
  'diagnostics/export': DiagnosticsExportSuccessResponseSchema,
  'rollout/export': RolloutExportSuccessResponseSchema,
  'health/ping': HealthPingSuccessResponseSchema,
  'capabilities/read': CapabilitiesReadSuccessResponseSchema,
  'thread/create': ThreadCreateSuccessResponseSchema,
  'thread/read': ThreadReadSuccessResponseSchema,
  'thread/list': ThreadListSuccessResponseSchema,
  'thread/list/watch': ThreadListWatchSuccessResponseSchema,
  'thread/resume': ThreadResumeSuccessResponseSchema,
  'turn/start': TurnStartSuccessResponseSchema,
  'expert/task/read': ExpertTaskReadSuccessResponseSchema,
  'expert/task/refresh': ExpertTaskRefreshSuccessResponseSchema,
  'expert/task/cancel': ExpertTaskCancelSuccessResponseSchema,
  'expert/task/cancel/approval/respond': ApprovalRespondSuccessResponseSchema,
  'expert/turn/capability': ExpertTurnCapabilitySuccessResponseSchema,
  'chat/turn/thread/create': ChatTurnCreateSuccessResponseSchema,
  'chat/turn/start': TurnStartSuccessResponseSchema,
  'chat/turn/admission': ChatTurnAdmissionSuccessResponseSchema,
  'expert/turn/thread/create': ThreadCreateSuccessResponseSchema,
  'expert/turn/start': TurnStartSuccessResponseSchema,
  'expert/turn/admission': ExpertTurnAdmissionSuccessResponseSchema,
  'expert/turn/read': ExpertTurnReadSuccessResponseSchema,
  'expert/turn/watch': ExpertTurnWatchSuccessResponseSchema,
  'expert/turn/unwatch': ExpertTurnUnwatchSuccessResponseSchema,
  'expert/turn/approval/respond': ApprovalRespondSuccessResponseSchema,
  'expert/turn/interrupt': TurnInterruptSuccessResponseSchema,
  'browser/turn/thread/create': ThreadCreateSuccessResponseSchema,
  'browser/turn/start': TurnStartSuccessResponseSchema,
  'browser/turn/admission': BrowserTurnAdmissionSuccessResponseSchema,
  'browser/turn/interrupt': TurnInterruptSuccessResponseSchema,
  'browser/turn/approval/read': BrowserTurnApprovalReadSuccessResponseSchema,
  'browser/turn/approval/receipt/read':
    BrowserTurnApprovalReceiptReadSuccessResponseSchema,
  'browser/turn/delegation/read':
    BrowserTurnDelegationReadSuccessResponseSchema,
  'browser/turn/delegation/watch':
    BrowserTurnDelegationWatchSuccessResponseSchema,
  'browser/turn/delegation/unwatch':
    BrowserTurnDelegationUnwatchSuccessResponseSchema,
  'browser/turn/outline/read': BrowserTurnOutlineReadSuccessResponseSchema,
  'browser/turn/result/read': BrowserTurnResultReadSuccessResponseSchema,
  'workspace/read/grant/current':
    WorkspaceReadCurrentGrantSuccessResponseSchema,
  'workspace/read/grant/unwatch':
    WorkspaceReadGrantUnwatchSuccessResponseSchema,
  'workspace/read/grant/watch': WorkspaceReadGrantWatchSuccessResponseSchema,
  // 成功回执保持原 Thread 快照和持久 Turn 接纳格式。
  'workspace/read/thread/create': ThreadCreateSuccessResponseSchema,
  'workspace/read/start': TurnStartSuccessResponseSchema,
  'workspace/read/admission': WorkspaceReadAdmissionSuccessResponseSchema,
  'workspace/read/result': WorkspaceReadResultSuccessResponseSchema,
  'thread/turn/read': ThreadTurnReadSuccessResponseSchema,
  'thread/turn/locate': ThreadTurnLocateSuccessResponseSchema,
  'turn/read': TurnReadSuccessResponseSchema,
  'turn/interrupt': TurnInterruptSuccessResponseSchema,
  'approval/respond': ApprovalRespondSuccessResponseSchema,
  'events/read': EventsReadSuccessResponseSchema,
  'thread/subscribe': ThreadSubscribeSuccessResponseSchema,
  'thread/unsubscribe': ThreadUnsubscribeSuccessResponseSchema,
  'history/read': HistoryReadSuccessResponseSchema,
  'history/watch': HistoryWatchSuccessResponseSchema,
} satisfies {
  [TMethod in HarnessRequestMethod]: z.ZodType<HarnessSuccessResponse<TMethod>>
})

/** Client 到 Host 的完整通知校验表。 */
export const HarnessClientNotificationSchemas = Object.freeze({
  initialized: InitializedNotificationSchema,
} satisfies {
  [TMethod in HarnessClientNotificationMethod]: z.ZodType<
    HarnessClientNotification<TMethod>
  >
})

/** Host 到 Client 的完整通知校验表。 */
export const HarnessServerNotificationSchemas = Object.freeze({
  'thread/event': ThreadEventNotificationSchema,
  'jobs/changed': JobsChangedNotificationSchema,
  'service/catalog/changed': ServiceCatalogChangedNotificationSchema,
  'thread/list/changed': ThreadListChangedNotificationSchema,
  'history/changed': HistoryChangedNotificationSchema,
  'agent/list/changed': AgentListChangedNotificationSchema,
  'agent/discovery/changed': AgentDiscoveryChangedNotificationSchema,
  'browser/turn/delegation/changed':
    BrowserTurnDelegationChangedNotificationSchema,
  'expert/turn/changed': ExpertTurnChangedNotificationSchema,
  'workspace/read/grant/changed': WorkspaceReadGrantChangedNotificationSchema,
} satisfies {
  [TMethod in HarnessServerNotificationMethod]: z.ZodType<
    HarnessServerNotification<TMethod>
  >
})

/** 共用代码可读取全部通知；接收端仍应选择对应方向的校验器。 */
export const HarnessNotificationSchemas = Object.freeze({
  ...HarnessClientNotificationSchemas,
  ...HarnessServerNotificationSchemas,
})

/** 只接受请求表的自身键，拒绝 constructor 等原型属性名。 */
export const HarnessRequestMethodSchema = z.custom<HarnessRequestMethod>(
  (value) =>
    typeof value === 'string' && Object.hasOwn(HarnessRequestSchemas, value),
  { error: '未知的 Harness 请求方法' },
)

/** 已知通知名称不包含请求名或持久事实名。 */
export const HarnessNotificationMethodSchema =
  z.custom<HarnessNotificationMethod>(
    (value) =>
      typeof value === 'string' &&
      Object.hasOwn(HarnessNotificationSchemas, value),
    { error: '未知的 Harness 通知方法' },
  )

/** 先验证 JSON/RPC 外层，再按自身方法名验证对应消息，保留业务错误路径。 */
function createKnownMessageSchema<
  TMessage extends JsonRpcRequest | JsonRpcNotification,
>(
  envelopeSchema: z.ZodType<JsonRpcRequest | JsonRpcNotification>,
  schemas: Readonly<Record<string, z.ZodType<TMessage>>>,
): z.ZodType<TMessage> {
  return envelopeSchema.transform((message, context) => {
    // 严格索引检查也只允许读取自有方法。
    const schema = Object.hasOwn(schemas, message.method)
      ? schemas[message.method]
      : undefined
    if (!schema) {
      context.addIssue({
        code: 'custom',
        path: ['method'],
        message: '未知或方向不匹配的 Harness 方法',
      })
      return z.NEVER
    }
    const parsed = schema.safeParse(message)
    if (!parsed.success) {
      // 不吞掉具体参数、事件或历史投影的原始校验位置。
      for (const issue of parsed.error.issues) context.addIssue({ ...issue })
      return z.NEVER
    }
    return parsed.data
  })
}

/** 未解析对象的完整请求入口，只接受已知方法及其参数。 */
export const HarnessRequestSchema = createKnownMessageSchema<HarnessRequest>(
  JsonRpcRequestSchema,
  HarnessRequestSchemas,
)

/** Host 接收 Client 通知时使用，不接受 thread/event。 */
export const HarnessClientNotificationSchema =
  createKnownMessageSchema<HarnessClientNotification>(
    JsonRpcNotificationSchema,
    HarnessClientNotificationSchemas,
  )

/** Client 接收 Host 通知时使用，不接受 initialized。 */
export const HarnessServerNotificationSchema =
  createKnownMessageSchema<HarnessServerNotification>(
    JsonRpcNotificationSchema,
    HarnessServerNotificationSchemas,
  )

/** 两个方向的已知通知联合，不代替接收端的方向限制。 */
export const HarnessNotificationSchema =
  createKnownMessageSchema<HarnessNotification>(
    JsonRpcNotificationSchema,
    HarnessNotificationSchemas,
  )

/** 按已知请求方法组合成功/错误响应，ID 与等待请求的匹配由调用方检查。 */
export function createHarnessResponseSchema<
  TMethod extends HarnessRequestMethod,
>(method: TMethod) {
  // 构建时也校验方法名，防止未类型化调用绕过自身键限制。
  HarnessRequestMethodSchema.parse(method)
  return z.union([
    HarnessSuccessResponseSchemas[method],
    JsonRpcErrorResponseSchema,
  ])
}

/** 预期为请求的文本解析结果；失败复用通用 RPC 错误格式。 */
export type HarnessRequestParseResult =
  | { success: true; data: HarnessRequest }
  | Extract<JsonRpcParseResult, { success: false }>

/** 只解析预期为请求的文本；通知需单独校验，调用方决定是否发送错误响应。 */
export function parseHarnessRequest(text: string): HarnessRequestParseResult {
  const message = parseJsonRpcMessage(text)
  if (!message.success) return message

  const request = JsonRpcRequestSchema.safeParse(message.data)
  if (!request.success) {
    // 错误种类或通知不是请求；仍保留可识别的非 null ID，包括 0。
    const id = JsonRpcIdSchema.safeParse(message.data.id)
    return {
      success: false,
      id: id.success ? id.data : null,
      error: {
        code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        message: 'Invalid Request',
      },
    }
  }

  const method = HarnessRequestMethodSchema.safeParse(request.data.method)
  if (!method.success) {
    return {
      success: false,
      id: request.data.id,
      error: {
        code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        message: 'Method not found',
      },
    }
  }

  const parsed = HarnessRequestSchemas[method.data].safeParse(request.data)
  if (!parsed.success) {
    return {
      success: false,
      id: request.data.id,
      error: {
        code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        message: 'Invalid params',
      },
    }
  }
  return { success: true, data: parsed.data }
}
