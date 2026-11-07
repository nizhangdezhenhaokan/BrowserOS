import { z } from 'zod'
import type { JsonRpcRequest, JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

/** 探测 Host 活性的方法名。 */
export const HEALTH_PING_METHOD = 'health/ping' as const

/** 活性探测结果，只报告 Host 可响应及当前启动实例。 */
export const HealthPingResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** Host 已成功处理本次探测，不代表所有执行能力就绪。 */
    status: z.literal('ok'),
    /** 当前 Host 启动实例标识，与初始化结果使用相同含义。 */
    hostEpoch: z.string().min(1),
  }),
)

/** health/ping 方法的成功结果。 */
export type HealthPingResult = z.infer<typeof HealthPingResultSchema>

/** 活性探测无需参数，保留请求 ID 用于响应关联。 */
export type HealthPingRequest = Omit<JsonRpcRequest, 'method' | 'params'> & {
  /** 固定活性探测方法名。 */
  method: typeof HEALTH_PING_METHOD
  /** 探测请求省略参数。 */
  params?: never
}

/** 活性探测的完整成功响应。 */
export type HealthPingSuccessResponse = JsonRpcSuccessResponse<HealthPingResult>

/** 完整探测请求校验，拒绝通知、参数及额外字段。 */
export const HealthPingRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(HEALTH_PING_METHOD),
  }),
) satisfies z.ZodType<HealthPingRequest>

/** 完整成功响应校验，复用 RPC 版本和请求 ID 约束。 */
export const HealthPingSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: HealthPingResultSchema,
  }),
) satisfies z.ZodType<HealthPingSuccessResponse>
