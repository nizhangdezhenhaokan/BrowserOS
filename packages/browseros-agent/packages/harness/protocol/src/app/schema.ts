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
  ApprovalRespondRequestSchema,
  ApprovalRespondSuccessResponseSchema,
} from './approval'
import {
  BrowserTurnApprovalReadRequestSchema,
  BrowserTurnApprovalReadSuccessResponseSchema,
  BrowserTurnApprovalReceiptReadRequestSchema,
  BrowserTurnApprovalReceiptReadSuccessResponseSchema,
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
  HealthPingRequestSchema,
  HealthPingSuccessResponseSchema,
} from './health'
import {
  HistoryReadRequestSchema,
  HistoryReadSuccessResponseSchema,
} from './history'
import {
  InitializedNotificationSchema,
  InitializeRequestSchema,
  InitializeSuccessResponseSchema,
} from './initialize'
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
} from './plugins'
import {
  RolloutExportRequestSchema,
  RolloutExportSuccessResponseSchema,
} from './rollout'
import {
  ThreadCreateRequestSchema,
  ThreadCreateSuccessResponseSchema,
  ThreadListRequestSchema,
  ThreadListSuccessResponseSchema,
  ThreadReadRequestSchema,
  ThreadReadSuccessResponseSchema,
  ThreadResumeRequestSchema,
  ThreadResumeSuccessResponseSchema,
} from './thread'
import {
  TurnInterruptRequestSchema,
  TurnInterruptSuccessResponseSchema,
  TurnReadRequestSchema,
  TurnReadSuccessResponseSchema,
  TurnStartRequestSchema,
  TurnStartSuccessResponseSchema,
} from './turn'
import {
  WorkspaceReadAdmissionRequestSchema,
  WorkspaceReadAdmissionSuccessResponseSchema,
  WorkspaceReadCurrentGrantRequestSchema,
  WorkspaceReadCurrentGrantSuccessResponseSchema,
  WorkspaceReadGrantChangedNotificationSchema,
  WorkspaceReadGrantWatchRequestSchema,
  WorkspaceReadGrantWatchSuccessResponseSchema,
  WorkspaceReadResultRequestSchema,
  WorkspaceReadResultSuccessResponseSchema,
  WorkspaceReadStartRequestSchema,
  WorkspaceReadThreadCreateRequestSchema,
} from './workspace-read'

/** 完整请求校验表，编译时要求与全部已知方法一一对应。 */
export const HarnessRequestSchemas = Object.freeze({
  initialize: InitializeRequestSchema,
  'model/list': ModelListRequestSchema,
  'plugins/snapshot': PluginsSnapshotRequestSchema,
  'diagnostics/read': DiagnosticsReadRequestSchema,
  'diagnostics/export': DiagnosticsExportRequestSchema,
  'rollout/export': RolloutExportRequestSchema,
  'health/ping': HealthPingRequestSchema,
  'capabilities/read': CapabilitiesReadRequestSchema,
  'thread/create': ThreadCreateRequestSchema,
  'thread/read': ThreadReadRequestSchema,
  'thread/list': ThreadListRequestSchema,
  'thread/resume': ThreadResumeRequestSchema,
  'turn/start': TurnStartRequestSchema,
  'browser/turn/thread/create': BrowserTurnThreadCreateRequestSchema,
  'browser/turn/start': BrowserTurnStartRequestSchema,
  'browser/turn/approval/read': BrowserTurnApprovalReadRequestSchema,
  'browser/turn/approval/receipt/read':
    BrowserTurnApprovalReceiptReadRequestSchema,
  'browser/turn/result/read': BrowserTurnResultReadRequestSchema,
  'workspace/read/grant/current': WorkspaceReadCurrentGrantRequestSchema,
  'workspace/read/grant/watch': WorkspaceReadGrantWatchRequestSchema,
  'workspace/read/thread/create': WorkspaceReadThreadCreateRequestSchema,
  'workspace/read/start': WorkspaceReadStartRequestSchema,
  'workspace/read/admission': WorkspaceReadAdmissionRequestSchema,
  'workspace/read/result': WorkspaceReadResultRequestSchema,
  'turn/read': TurnReadRequestSchema,
  'turn/interrupt': TurnInterruptRequestSchema,
  'approval/respond': ApprovalRespondRequestSchema,
  'events/read': EventsReadRequestSchema,
  'thread/subscribe': ThreadSubscribeRequestSchema,
  'thread/unsubscribe': ThreadUnsubscribeRequestSchema,
  'history/read': HistoryReadRequestSchema,
} satisfies {
  [TMethod in HarnessRequestMethod]: z.ZodType<HarnessRequest<TMethod>>
})

/** 成功响应按原请求方法选择，不能根据无 method 的响应猜测类型。 */
export const HarnessSuccessResponseSchemas = Object.freeze({
  initialize: InitializeSuccessResponseSchema,
  'model/list': ModelListSuccessResponseSchema,
  'plugins/snapshot': PluginsSnapshotSuccessResponseSchema,
  'diagnostics/read': DiagnosticsReadSuccessResponseSchema,
  'diagnostics/export': DiagnosticsExportSuccessResponseSchema,
  'rollout/export': RolloutExportSuccessResponseSchema,
  'health/ping': HealthPingSuccessResponseSchema,
  'capabilities/read': CapabilitiesReadSuccessResponseSchema,
  'thread/create': ThreadCreateSuccessResponseSchema,
  'thread/read': ThreadReadSuccessResponseSchema,
  'thread/list': ThreadListSuccessResponseSchema,
  'thread/resume': ThreadResumeSuccessResponseSchema,
  'turn/start': TurnStartSuccessResponseSchema,
  'browser/turn/thread/create': ThreadCreateSuccessResponseSchema,
  'browser/turn/start': TurnStartSuccessResponseSchema,
  'browser/turn/approval/read': BrowserTurnApprovalReadSuccessResponseSchema,
  'browser/turn/approval/receipt/read':
    BrowserTurnApprovalReceiptReadSuccessResponseSchema,
  'browser/turn/result/read': BrowserTurnResultReadSuccessResponseSchema,
  'workspace/read/grant/current':
    WorkspaceReadCurrentGrantSuccessResponseSchema,
  'workspace/read/grant/watch': WorkspaceReadGrantWatchSuccessResponseSchema,
  // 成功回执保持原 Thread 快照和持久 Turn 接纳格式。
  'workspace/read/thread/create': ThreadCreateSuccessResponseSchema,
  'workspace/read/start': TurnStartSuccessResponseSchema,
  'workspace/read/admission': WorkspaceReadAdmissionSuccessResponseSchema,
  'workspace/read/result': WorkspaceReadResultSuccessResponseSchema,
  'turn/read': TurnReadSuccessResponseSchema,
  'turn/interrupt': TurnInterruptSuccessResponseSchema,
  'approval/respond': ApprovalRespondSuccessResponseSchema,
  'events/read': EventsReadSuccessResponseSchema,
  'thread/subscribe': ThreadSubscribeSuccessResponseSchema,
  'thread/unsubscribe': ThreadUnsubscribeSuccessResponseSchema,
  'history/read': HistoryReadSuccessResponseSchema,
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
