import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { CatalogModelReferenceSchema } from './model'

export const CHAT_TURN_AGENT = 'native-chat'
const revision = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/u)
/** 一条获准组合。Provider 地址、指令、工具和预算没有客户端表示。 */
export const ChatPresetSelectionSchema = z.strictObject({
  presetId: z
    .string()
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/u),
  revision,
  agentDefinitionId: z.literal(CHAT_TURN_AGENT),
  agentRevision: revision,
  model: CatalogModelReferenceSchema,
})
export type ChatPresetSelection = z.infer<typeof ChatPresetSelectionSchema>

export function sameCatalogModel(
  a: ChatPresetSelection['model'],
  b: ChatPresetSelection['model'],
) {
  return (
    a.providerId === b.providerId &&
    a.providerRevision === b.providerRevision &&
    a.modelId === b.modelId
  )
}
export function sameChatSelection(
  a?: ChatPresetSelection,
  b?: ChatPresetSelection,
) {
  return (
    a === b ||
    !!(
      a &&
      b &&
      a.presetId === b.presetId &&
      a.revision === b.revision &&
      a.agentDefinitionId === b.agentDefinitionId &&
      a.agentRevision === b.agentRevision &&
      sameCatalogModel(a.model, b.model)
    )
  )
}

export const PresetListParamsSchema = z.strictObject({})
export type PresetListParams = z.infer<typeof PresetListParamsSchema>
export const PresetListResultSchema = z
  .strictObject({
    catalogRevision: z.int().nonnegative(),
    presetRevision: z.int().nonnegative(),
    presets: z
      .array(
        z.strictObject({
          selection: ChatPresetSelectionSchema,
          isDefault: z.boolean(),
        }),
      )
      .max(8),
  })
  .refine(
    ({ catalogRevision, presetRevision, presets }) =>
      presets.length === 0 ||
      (catalogRevision > 0 &&
        presetRevision > 0 &&
        new Set(presets.map(({ selection }) => selection.presetId)).size ===
          presets.length &&
        presets.filter((row) => row.isDefault).length <= 1),
  )
export type PresetListResult = z.infer<typeof PresetListResultSchema>

const envelope = { jsonrpc: z.literal(JSON_RPC_VERSION), id: JsonRpcIdSchema }
export const PresetListRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('preset/list'),
    params: PresetListParamsSchema,
  }),
)
export const PresetListSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    result: PresetListResultSchema,
  }),
)
