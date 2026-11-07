import type { JsonRpcError } from './errors'
import type { JsonObject, JsonRpcId, JsonValue } from './types'
import type { JsonRpcVersion } from './version'

/** RPC 参数支持按名称传对象，或按位置传数组。 */
export type JsonRpcParams = JsonObject | JsonValue[]

/** 所有 RPC 消息共用的版本字段。 */
interface JsonRpcEnvelope {
  /** 消息格式固定为 JSON-RPC 2.0。 */
  jsonrpc: JsonRpcVersion
}

/** 需要响应的 RPC 请求；具体方法参数由应用协议定义。 */
export interface JsonRpcRequest<TParams extends JsonRpcParams = JsonRpcParams>
  extends JsonRpcEnvelope {
  /** 请求标识，响应必须原样返回。 */
  id: JsonRpcId
  /** 调用的方法名。 */
  method: string
  /** 可选的方法参数。 */
  params?: TParams
  /** 请求不携带响应结果或错误。 */
  result?: never
  error?: never
}

/** 无需响应的 RPC 通知。 */
export interface JsonRpcNotification<
  TParams extends JsonRpcParams = JsonRpcParams,
> extends JsonRpcEnvelope {
  /** 通知的方法名。 */
  method: string
  /** 可选的通知参数。 */
  params?: TParams
  /** 通知省略请求标识，也不携带响应结果或错误。 */
  id?: never
  result?: never
  error?: never
}

/** 成功响应；result 必填，可以是 JSON null。 */
export interface JsonRpcSuccessResponse<TResult extends JsonValue = JsonValue>
  extends JsonRpcEnvelope {
  /** 对应请求的标识。 */
  id: JsonRpcId
  /** 方法返回的 JSON 结果。 */
  result: TResult
  /** 成功响应不携带错误或请求字段。 */
  error?: never
  method?: never
  params?: never
}

/** 错误响应；请求标识无法识别时使用 null。 */
export interface JsonRpcErrorResponse<
  TError extends JsonRpcError = JsonRpcError,
> extends JsonRpcEnvelope {
  /** 对应请求的标识；无法识别时为 null。 */
  id: JsonRpcId | null
  /** 复用通用错误载荷，也可细化为 Harness 业务错误。 */
  error: TError
  /** 错误响应不携带成功结果或请求字段。 */
  result?: never
  method?: never
  params?: never
}

/** RPC 响应，只能包含成功结果或错误中的一种。 */
export type JsonRpcResponse<
  TResult extends JsonValue = JsonValue,
  TError extends JsonRpcError = JsonRpcError,
> = JsonRpcSuccessResponse<TResult> | JsonRpcErrorResponse<TError>

/** 单条 RPC 消息；首期传输每次承载一个对象。 */
export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcResponse
