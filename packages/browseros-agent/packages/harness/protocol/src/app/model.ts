import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

/** 单次完整发布和单次公开响应共用同一容量。 */
export const MAX_CATALOG_MODELS = 128
// 身份只能原样匹配，不归一化后再授权。
const exactId = z
  .string()
  .max(128)
  .refine((id) => id.length > 0 && id.trim() === id)
export const CatalogModelReferenceSchema = z.strictObject({
  providerId: exactId,
  providerRevision: exactId,
  modelId: exactId,
})
export const CatalogModelSchema = CatalogModelReferenceSchema.extend({
  displayName: z
    .string()
    .min(1)
    .max(128)
    .refine((name) => name.trim().length > 0),
  capabilities: z.strictObject({
    contextWindowTokens: z.int().positive(),
    maxOutputTokens: z.int().positive(),
    toolCalls: z.boolean(),
    reasoning: z.boolean(),
  }),
})
export type CatalogModel = z.infer<typeof CatalogModelSchema>

/** 参数不能指定 Profile、主体、端点或模型。 */
export const ModelListParamsSchema = JsonValueSchema.pipe(z.strictObject({}))
export type ModelListParams = z.infer<typeof ModelListParamsSchema>
export const ModelListResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    catalogRevision: z.int().nonnegative(),
    models: z.array(CatalogModelSchema).max(MAX_CATALOG_MODELS),
  }),
).refine(({ catalogRevision, models }) => {
  // 版本零表示此 Profile 尚未发布；同批不能出现重复的精确引用。
  if (catalogRevision === 0 && models.length > 0) return false
  const ids = models.map(({ providerId, providerRevision, modelId }) =>
    JSON.stringify([providerId, providerRevision, modelId]),
  )
  return new Set(ids).size === ids.length
})
export type ModelListResult = z.infer<typeof ModelListResultSchema>

export const ModelListRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('model/list'),
    params: ModelListParamsSchema,
  }),
)
export const ModelListSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ModelListResultSchema,
  }),
)
