import type { JsonValue } from './types'

/** JSON-RPC 2.0 标准错误码。 */
export const JSON_RPC_ERROR_CODES = {
  /** JSON 文本解析失败。 */
  PARSE_ERROR: -32700,
  /** 消息不符合 RPC 请求格式。 */
  INVALID_REQUEST: -32600,
  /** 请求的方法不存在或不可用。 */
  METHOD_NOT_FOUND: -32601,
  /** 方法参数不符合要求。 */
  INVALID_PARAMS: -32602,
  /** RPC 服务内部处理失败。 */
  INTERNAL_ERROR: -32603,
} as const

/** 已定义的标准错误码类型。 */
export type JsonRpcErrorCode =
  (typeof JSON_RPC_ERROR_CODES)[keyof typeof JSON_RPC_ERROR_CODES]

/** Harness 业务错误使用的服务端错误码，具体原因放在 data.code。 */
export const HARNESS_RPC_ERROR_CODE = -32000 as const

/** RPC 错误载荷，对应响应中的 error 字段。 */
export interface JsonRpcError {
  /** 整数错误码，具体数值由运行时校验。 */
  code: number
  /** 简短错误说明。 */
  message: string
  /** 可选的 JSON 错误详情。 */
  data?: JsonValue
}

/** Harness 首期业务错误标识。 */
export const HARNESS_ERROR_CODES = {
  /** 当前 Thread 已有活跃 Turn。 */
  TURN_ALREADY_ACTIVE: 'TURN_ALREADY_ACTIVE',
  /** 同一幂等请求标识对应了不同输入。 */
  REQUEST_ID_CONFLICT: 'REQUEST_ID_CONFLICT',
  /** 当前运行时不支持所请求的能力。 */
  CAPABILITY_UNSUPPORTED: 'CAPABILITY_UNSUPPORTED',
  /** 当前主体没有操作权限。 */
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  /** 审批已过期。 */
  APPROVAL_EXPIRED: 'APPROVAL_EXPIRED',
  /** 引用的资源已失效。 */
  STALE_RESOURCE: 'STALE_RESOURCE',
  /** 已超出有界资源的容量。 */
  RESOURCE_EXHAUSTED: 'RESOURCE_EXHAUSTED',
  /** 执行宿主当前不可用。 */
  HOST_UNAVAILABLE: 'HOST_UNAVAILABLE',
  /** 已派发操作的结果无法确认。 */
  RESULT_INDETERMINATE: 'RESULT_INDETERMINATE',
  /** 事件游标已过期，需要重新读取快照。 */
  CURSOR_EXPIRED: 'CURSOR_EXPIRED',
} as const

/** 已定义的 Harness 业务错误标识类型。 */
export type HarnessErrorCode =
  (typeof HARNESS_ERROR_CODES)[keyof typeof HARNESS_ERROR_CODES]

/** 业务错误详情；游标过期时必须提供快照游标。 */
export type HarnessErrorData = {
  /** 是否可重试请求；不代表允许重做有副作用的操作。 */
  retryable: boolean
  /** 错误关联的会话。 */
  threadId?: string
  /** 错误关联的执行轮次。 */
  turnId?: string
  /** 错误关联的工具调用。 */
  invocationId?: string
  /** 错误关联的审批。 */
  approvalId?: string
} & (
  | {
      /** 普通业务错误标识。 */
      code: Exclude<HarnessErrorCode, typeof HARNESS_ERROR_CODES.CURSOR_EXPIRED>
    }
  | {
      /** 事件游标过期标识。 */
      code: typeof HARNESS_ERROR_CODES.CURSOR_EXPIRED
      /** 需读取的快照覆盖位置，对应快照的 throughSeq。 */
      snapshotThroughSeq: number
    }
)

/** Harness 业务错误载荷，固定数字码并要求携带业务详情。 */
export interface HarnessRpcError extends JsonRpcError {
  /** 业务错误统一使用 -32000。 */
  code: typeof HARNESS_RPC_ERROR_CODE
  /** 必填的业务标识、重试提示和关联信息。 */
  data: HarnessErrorData
}
