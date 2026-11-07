import { z } from 'zod'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  type HarnessErrorData,
  type HarnessRpcError,
  JSON_RPC_ERROR_CODES,
  type JsonRpcError,
} from './errors'
import type {
  JsonRpcErrorResponse,
  JsonRpcMessage,
  JsonRpcNotification,
  JsonRpcParams,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccessResponse,
} from './messages'
import type { JsonRpcId, JsonValue } from './types'
import { JSON_RPC_VERSION } from './version'

/** JSON 遍历记录；离开对象时移除祖先，允许共享但无环的子对象。 */
type JsonVisit = { value: unknown; leaving: boolean }

/** 读取普通 JSON 容器的子值，拒绝 getter、稀疏数组和额外隐藏属性。 */
function getJsonChildren(value: object): unknown[] | undefined {
  const array = Array.isArray(value)
  const prototype: unknown = Object.getPrototypeOf(value)
  if (
    array
      ? prototype !== Array.prototype
      : prototype !== Object.prototype && prototype !== null
  ) {
    return undefined
  }
  const keys = Reflect.ownKeys(value)
  if (array && keys.length !== value.length + 1) return undefined
  const children: unknown[] = []
  for (const key of keys) {
    if (array && key === 'length') continue
    if (typeof key !== 'string') return undefined
    if (array) {
      const index = Number(key)
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= value.length ||
        String(index) !== key
      ) {
        return undefined
      }
    }
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (!property?.enumerable || !('value' in property)) return undefined
    children.push(property.value)
  }
  return children
}

/** 迭代检查 JSON 值，拒绝循环、非有限数字和序列化时会丢失的数据。 */
function isJsonValue(value: unknown): value is JsonValue {
  const ancestors = new Set<unknown>()
  const pending: JsonVisit[] = [{ value, leaving: false }]

  while (pending.length > 0) {
    const entry = pending.pop()
    if (!entry) break
    const current = entry.value
    if (entry.leaving) {
      ancestors.delete(current)
      continue
    }
    if (
      current === null ||
      typeof current === 'string' ||
      typeof current === 'boolean'
    ) {
      continue
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) return false
      continue
    }
    if (typeof current !== 'object' || ancestors.has(current)) return false

    const children = getJsonChildren(current)
    if (!children) return false
    ancestors.add(current)
    pending.push({ value: current, leaving: true })
    for (const child of children) {
      pending.push({ value: child, leaving: false })
    }
  }
  return true
}

/** 可直接用于 JSON 消息的值；检查过程不执行属性 getter。 */
export const JsonValueSchema = z.custom<JsonValue>(isJsonValue, {
  error: '必须是有限、无环且可完整序列化的 JSON 值',
})

/** 请求 ID 使用字符串或安全整数，避免跨端数字精度丢失。 */
export const JsonRpcIdSchema = z.union([
  z.string(),
  z.int(),
]) satisfies z.ZodType<JsonRpcId>

/** 参数必须是 JSON 对象或数组，保留原始字段和值。 */
export const JsonRpcParamsSchema = JsonValueSchema.pipe(
  z.custom<JsonRpcParams>(
    (value) => typeof value === 'object' && value !== null,
    { error: 'RPC 参数必须是对象或数组' },
  ),
)

/** 业务错误的重试提示和可选关联信息。 */
const harnessErrorContext = {
  retryable: z.boolean(),
  threadId: z.string().min(1).exactOptional(),
  turnId: z.string().min(1).exactOptional(),
  invocationId: z.string().min(1).exactOptional(),
  approvalId: z.string().min(1).exactOptional(),
}

/** 九类业务错误详情；游标过期时要求非负安全整数快照游标。 */
export const HarnessErrorDataSchema = JsonValueSchema.pipe(
  z.discriminatedUnion('code', [
    z.strictObject({
      ...harnessErrorContext,
      code: z.enum(HARNESS_ERROR_CODES).exclude(['CURSOR_EXPIRED']),
    }),
    z.strictObject({
      ...harnessErrorContext,
      code: z.literal(HARNESS_ERROR_CODES.CURSOR_EXPIRED),
      snapshotThroughSeq: z.int().nonnegative(),
    }),
  ]),
) satisfies z.ZodType<HarnessErrorData>

/** 固定数字码并校验完整业务详情。 */
export const HarnessRpcErrorSchema = JsonValueSchema.pipe(
  z.strictObject({
    code: z.literal(HARNESS_RPC_ERROR_CODE),
    message: z.string(),
    data: HarnessErrorDataSchema,
  }),
) satisfies z.ZodType<HarnessRpcError>

/** 通用错误载荷；-32000 进一步遵循 Harness 业务错误格式。 */
export const JsonRpcErrorSchema = JsonValueSchema.pipe(
  z.strictObject({
    code: z.int(),
    message: z.string(),
    data: JsonValueSchema.exactOptional(),
  }),
).superRefine((error, context) => {
  if (error.code !== HARNESS_RPC_ERROR_CODE) return
  const details = HarnessErrorDataSchema.safeParse(error.data)
  if (!details.success) {
    for (const issue of details.error.issues) {
      context.addIssue({ ...issue, path: ['data', ...issue.path] })
    }
  }
}) satisfies z.ZodType<JsonRpcError>

/** 请求格式；具体方法名和参数内容由 app 层继续校验。 */
export const JsonRpcRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.string(),
    params: JsonRpcParamsSchema.exactOptional(),
  }),
) satisfies z.ZodType<JsonRpcRequest>

/** 通知格式；不允许携带 id、result 或 error。 */
export const JsonRpcNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.string(),
    params: JsonRpcParamsSchema.exactOptional(),
  }),
) satisfies z.ZodType<JsonRpcNotification>

/** 成功响应格式；result 必须存在，允许值为 null。 */
export const JsonRpcSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: JsonValueSchema,
  }),
) satisfies z.ZodType<JsonRpcSuccessResponse>

/** 错误响应格式；无法识别请求 ID 时允许 null。 */
export const JsonRpcErrorResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema.nullable(),
    error: JsonRpcErrorSchema,
  }),
) satisfies z.ZodType<JsonRpcErrorResponse>

/** 响应校验，严格区分成功与错误。 */
export const JsonRpcResponseSchema = z.union([
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
]) satisfies z.ZodType<JsonRpcResponse>

/** 单条消息校验；拒绝 batch、混合消息和未知顶层字段。 */
export const JsonRpcMessageSchema = z.union([
  JsonRpcRequestSchema,
  JsonRpcNotificationSchema,
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
]) satisfies z.ZodType<JsonRpcMessage>

/** 文本解析结果；失败时返回协议错误信息，由调用方决定如何处理。 */
export type JsonRpcParseResult =
  | { success: true; data: JsonRpcMessage }
  | { success: false; id: JsonRpcId | null; error: JsonRpcError }

/** 解析一条 JSON 文本，区分 JSON 语法错误与无效 RPC 消息。 */
export function parseJsonRpcMessage(text: string): JsonRpcParseResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    // JSON.parse 的语法错误转换为协议错误，其他异常继续抛出。
    if (!(error instanceof SyntaxError)) throw error
    return {
      success: false,
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.PARSE_ERROR, message: 'Parse error' },
    }
  }

  const message = JsonRpcMessageSchema.safeParse(value)
  if (!message.success) {
    // 格式错误仍保留可识别的 ID，供调用方关联错误响应。
    const candidate =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.getOwnPropertyDescriptor(value, 'id')?.value
        : undefined
    const id = JsonRpcIdSchema.safeParse(candidate)
    return {
      success: false,
      id: id.success ? id.data : null,
      error: {
        code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        message: 'Invalid Request',
      },
    }
  }
  return { success: true, data: message.data }
}
