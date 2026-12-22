import { z } from 'zod'
import { JsonValueSchema } from '../rpc/schema'
import type { JsonValue } from '../rpc/types'

/** 不透明分页游标，客户端原样传递，不作为事件序号解释。 */
export const PaginationCursorSchema = z.string().min(1)

/** 分页游标类型，由 Schema 单向推导。 */
export type PaginationCursor = z.infer<typeof PaginationCursorSchema>

/** 请求的页大小；默认值及业务上限由服务端配置决定。 */
export const PaginationLimitSchema = z.int().positive()

/** 通用分页参数，可省略 limit 和 cursor，不填充默认值。 */
export const PaginationParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 请求的页大小，必须为正安全整数。 */
    limit: PaginationLimitSchema.exactOptional(),
    /** 第一页省略游标，后续页使用服务端返回的游标。 */
    cursor: PaginationCursorSchema.exactOptional(),
  }),
)

/** 分页参数类型，由 Schema 单向推导。 */
export type PaginationParams = z.infer<typeof PaginationParamsSchema>

/** 通用分页结果，项目内容由对应业务协议定义。 */
export type PaginationResult<TItem extends JsonValue = JsonValue> = {
  /** 当前页的数据项目。 */
  items: TItem[]
  /** 下一页游标；末页显式返回 null。 */
  nextCursor: PaginationCursor | null
}

/** 根据业务项目 Schema 创建分页结果校验器。 */
export function createPaginationResultSchema<TItem extends JsonValue>(
  itemSchema: z.ZodType<TItem, JsonValue>,
) {
  return JsonValueSchema.pipe(
    z.strictObject({
      /** 每个项目继续通过业务 Schema 校验。 */
      items: z.array(itemSchema),
      /** 显式说明是否还有下一页，不省略该字段。 */
      nextCursor: PaginationCursorSchema.nullable(),
    }),
  ).refine((page) => JsonValueSchema.safeParse(page).success, {
    // 业务 Schema 的转换结果也必须可以作为 JSON 发送。
    error: '分页结果必须是合法 JSON 值',
  }) satisfies z.ZodType<PaginationResult<TItem>>
}

/** 通用 JSON 项目的分页结果；业务方法可用工厂细化项目类型。 */
export const PaginationResultSchema =
  createPaginationResultSchema(JsonValueSchema)

/** 签名消息同时限制原文字节和 JSON 转义后的容量，保留有意义的首尾空白。 */
const bytes = new TextEncoder()
export const SignedTurnTextSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (text) =>
      text.trim().length > 0 &&
      !/\p{Cs}/u.test(text) &&
      bytes.encode(text).length <= 4096 &&
      bytes.encode(JSON.stringify(text)).length <= 6144,
    '请输入非空的任务原文，最多 4096 字节且需符合签名消息容量',
  )
