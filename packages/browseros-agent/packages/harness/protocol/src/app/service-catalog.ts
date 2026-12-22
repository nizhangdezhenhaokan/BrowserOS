import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

const envelope = { jsonrpc: z.literal(JSON_RPC_VERSION), id: JsonRpcIdSchema }
const json = z
  .unknown()
  .refine(
    (value) => JsonValueSchema.safeParse(value).success,
    '需要可传输的 JSON 值',
  )
export function serviceRequest<M extends string, S extends z.ZodType>(
  method: M,
  params: S,
) {
  return json.pipe(
    z.strictObject({ ...envelope, method: z.literal(method), params }),
  )
}
export function serviceResponse<S extends z.ZodType>(result: S) {
  return json.pipe(z.strictObject({ ...envelope, result }))
}

/** 本面板一份提示流。提示不携带任何服务、文件、工具或主体信息。 */
export const ServiceWatchParamsSchema = z.strictObject({})
export type ServiceWatchParams = z.infer<typeof ServiceWatchParamsSchema>
const watching = z.strictObject({ status: z.literal('watching') })
export type ServiceWatchResult = z.infer<typeof watching>
export const ServiceWatchRequestSchema = serviceRequest(
  'service/catalog/watch',
  ServiceWatchParamsSchema,
)
export const ServiceWatchSuccessResponseSchema = serviceResponse(watching)
export const SERVICE_CATALOG_CHANGED = 'service/catalog/changed'
const change = z.strictObject({ status: z.enum(['changed', 'unavailable']) })
export type ServiceCatalogChanged = z.infer<typeof change>
export const ServiceCatalogChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(SERVICE_CATALOG_CHANGED),
    params: change,
  }),
)
