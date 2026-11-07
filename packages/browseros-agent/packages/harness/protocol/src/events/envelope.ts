import { z } from 'zod'
import { JsonValueSchema } from '../rpc/schema'
import type { JsonValue } from '../rpc/types'

/** 当前支持的 Thread 持久事件格式版本，与 RPC 和投影版本分别管理。 */
export const HARNESS_EVENT_SCHEMA_VERSION = 1 as const

/** 当前事件格式版本类型。 */
export type HarnessEventSchemaVersion = typeof HARNESS_EVENT_SCHEMA_VERSION

/** 已提交事件在所属 Thread 内的正安全整数序号。 */
export const ThreadEventSeqSchema = z.int().positive()

/** Thread 事件序号类型，不是跨线程的全局时钟。 */
export type ThreadEventSeq = z.infer<typeof ThreadEventSeqSchema>

/** Thread 读取边界允许为 0，表示尚未应用任何事件。 */
export const ThreadEventCursorSchema = z.int().nonnegative()

/** Thread 事件读取游标，不等同列表分页的不透明 cursor。 */
export type ThreadEventCursor = z.infer<typeof ThreadEventCursorSchema>

/** 事件时间统一为 UTC ISO 8601 三位毫秒文本，与 Date.toISOString 常见输出一致。 */
export const EventTimestampSchema = z.iso.datetime({ precision: 3 })

/** 基础事件名只检查非空，已知事件集合由具体事件 Schema 进一步约束。 */
export const HarnessEventTypeSchema = z.string().min(1)

/** 可复用的公共字段；具体事件可进一步将 turnId/itemId 收紧为必填。 */
export const HarnessEventEnvelopeShape = Object.freeze({
  /** 仅接受当前事件格式版本，不推断未来版本兼容。 */
  schemaVersion: z.literal(HARNESS_EVENT_SCHEMA_VERSION),
  /** 服务端生成的持久事件身份，不等同单次 RPC id。 */
  eventId: z.string().min(1),
  /** 服务端确认的 Profile 归属，不能作为客户端自报授权。 */
  profileId: z.string().min(1),
  /** 本事件所属线程，非 Thread 聚合使用独立领域事件契约。 */
  threadId: z.string().min(1),
  /** 存储事务分配的 Thread 内事件序号。 */
  seq: ThreadEventSeqSchema,
  /** 可选的实际执行关联，线程级事件可省略。 */
  turnId: z.string().min(1).exactOptional(),
  /** 可选的展示单元关联，线程级 Item 也可以没有 Turn。 */
  itemId: z.string().min(1).exactOptional(),
  /** 可选的持久因果关联，不承担授权或事件排序。 */
  causationId: z.string().min(1).exactOptional(),
  /** 服务端记录的发生时间，顺序仍以 seq 为准。 */
  occurredAt: EventTimestampSchema,
})

/** 仅含公共元数据的严格 envelope；完整事件还必须提供 type/payload。 */
export const HarnessEventEnvelopeSchema = JsonValueSchema.pipe(
  z.strictObject(HarnessEventEnvelopeShape),
)

/** 事件公共元数据类型，由 Schema 单向推导。 */
export type HarnessEventEnvelope = z.infer<typeof HarnessEventEnvelopeSchema>

/** 完整事件的通用类型，具体事件应固定名称并细化 JSON 载荷。 */
export type HarnessEvent<
  TType extends string = string,
  TPayload extends JsonValue = JsonValue,
> = HarnessEventEnvelope & {
  /** 持久事实名称，不是 RPC method。 */
  type: TType
  /** 已序列化的业务事实，不包含函数、服务实例或执行句柄。 */
  payload: TPayload
}

/** 在业务 Schema 应用默认值或回退之前，要求输入显式携带 payload。 */
const eventInputSchema = JsonValueSchema.refine(
  (value) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'payload'),
  { path: ['payload'], error: '完整事件必须显式提供 payload' },
)

/** 组合固定事件名、业务载荷及公共 envelope，供具体生命周期事件复用。 */
export function createHarnessEventSchema<
  const TType extends string,
  TPayload extends JsonValue,
>(type: TType, payloadSchema: z.ZodType<TPayload, JsonValue>) {
  // 无效事件名属于协议定义错误，构建 Schema 时立即报告。
  HarnessEventTypeSchema.parse(type)
  return eventInputSchema
    .pipe(
      z.strictObject({
        ...HarnessEventEnvelopeShape,
        type: z.literal(type),
        // 业务 Schema 不能通过可选输出省略载荷。
        payload: payloadSchema.nonoptional(),
      }),
    )
    .refine((event) => JsonValueSchema.safeParse(event).success, {
      // 业务 Schema 转换后的输出也必须仍可作为 JSON 发送。
      error: '事件校验结果必须是合法 JSON 值',
    }) satisfies z.ZodType<HarnessEvent<TType, TPayload>>
}

/** 完整事件的基础格式校验；通过不代表名称及载荷已被生命周期协议识别。 */
export const HarnessEventSchema = eventInputSchema.pipe(
  z.strictObject({
    ...HarnessEventEnvelopeShape,
    type: HarnessEventTypeSchema,
    payload: JsonValueSchema,
  }),
) satisfies z.ZodType<HarnessEvent>
