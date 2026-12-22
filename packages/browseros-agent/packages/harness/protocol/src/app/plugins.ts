import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { EXPERT_ID, EXPERT_REVISION } from './agent'
import { BrowserReadSelectionSchema } from './browser-read'
import { serviceRequest, serviceResponse } from './service-catalog'

/** 发布与公开读取共用的目录容量。 */
export const MAX_CATALOG_PLUGINS = 64
export const MAX_CATALOG_TOOLS = 128
export const MAX_TOOLS_PER_PLUGIN = 32
const identifier = z
  .string()
  .max(96)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:@+-]*$/)

export const CatalogPluginToolSchema = z.strictObject({
  kind: z.literal('tool'),
  toolName: identifier,
  revision: identifier,
})

export const CatalogPluginSchema = z
  .strictObject({
    pluginId: identifier,
    version: identifier,
    apiVersion: z.literal(1),
    displayName: z
      .string()
      .min(1)
      .max(96)
      .refine((name) => name.trim() === name),
    contributions: z.array(CatalogPluginToolSchema).max(MAX_TOOLS_PER_PLUGIN),
  })
  .refine(
    ({ contributions }) =>
      new Set(contributions.map(({ toolName }) => toolName)).size ===
      contributions.length,
  )
export type CatalogPlugin = z.infer<typeof CatalogPluginSchema>
export type CatalogPluginTool = z.infer<typeof CatalogPluginToolSchema>

/** Profile 和主体只从认证连接取得。 */
export const PluginsSnapshotParamsSchema = JsonValueSchema.pipe(
  z.strictObject({}),
)
export type PluginsSnapshotParams = z.infer<typeof PluginsSnapshotParamsSchema>
export const PluginsSnapshotResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    catalogRevision: z.int().nonnegative(),
    plugins: z.array(CatalogPluginSchema).max(MAX_CATALOG_PLUGINS),
  }),
).refine(
  ({ catalogRevision, plugins }) =>
    (catalogRevision > 0 || plugins.length === 0) &&
    new Set(plugins.map(({ pluginId }) => pluginId)).size === plugins.length &&
    plugins.reduce(
      (total, { contributions }) => total + contributions.length,
      0,
    ) <= MAX_CATALOG_TOOLS,
)
export type PluginsSnapshotResult = z.infer<typeof PluginsSnapshotResultSchema>

export const PluginsSnapshotRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('plugins/snapshot'),
    params: PluginsSnapshotParamsSchema,
  }),
)
export const PluginsSnapshotSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: PluginsSnapshotResultSchema,
  }),
)

// 管理目录只接受随包声明的公开标识。它与工具发布快照分开换版。
export const PluginIdentitySchema = z.strictObject({
  pluginId: identifier,
  version: identifier,
  side: z.enum(['host', 'client']),
})
export type PluginIdentity = z.infer<typeof PluginIdentitySchema>
export const PluginConfigRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/u)
export const PluginTargetSchema = PluginIdentitySchema.extend({
  configRevision: PluginConfigRevisionSchema,
  expectedRevision: z.int().nonnegative(),
  generation: z.uuid(),
  clientRequestId: z.uuid(),
})
export const PluginEnabledParamsSchema = PluginTargetSchema.extend({
  enabled: z.boolean(),
})
export type PluginEnabledParams = z.infer<typeof PluginEnabledParamsSchema>
export const PresentationSlotSchema = z.enum([
  'sidebar.expert-tabs',
  'sidebar.expert-result',
])
export const PresentationChangeSchema = PluginEnabledParamsSchema.extend({
  side: z.literal('client'),
  expertId: z.string().regex(EXPERT_ID),
  expertRevision: z.string().regex(EXPERT_REVISION),
  registration: PluginConfigRevisionSchema,
  catalogRevision: z.int().positive(),
  slot: PresentationSlotSchema,
  key: identifier,
  schemaVersion: z.int().positive(),
})
export type PresentationChange = z.infer<typeof PresentationChangeSchema>
export const PluginMutationSchema = z.union([
  PluginEnabledParamsSchema,
  PresentationChangeSchema,
])
export type PluginMutation = z.infer<typeof PluginMutationSchema>

const entry = PluginIdentitySchema.extend({
  displayName: z.string().min(1).max(48),
  enabled: z.boolean(),
  phase: z.enum([
    'active',
    'disabled',
    'blocked',
    'loading',
    'failed',
    'draining',
    'local',
  ]),
  canChange: z.boolean(),
  generation: z.uuid(),
}).refine((row) => {
  if (row.side === 'client') return row.phase === 'local'
  if (row.phase === 'local') return false
  if (row.phase === 'failed') return true
  return row.enabled === (row.phase !== 'disabled' && row.phase !== 'draining')
})
export type PluginEntry = z.infer<typeof entry>
export const PluginSettingsParamsSchema = z.strictObject({
  browserTools: z.literal(true).exactOptional(),
})
export const PluginSettingsSchema = z
  .strictObject({
    pluginApiVersion: z.literal(1),
    observable: z.boolean(),
    uiManaged: z.boolean().exactOptional(),
    extraction: BrowserReadSelectionSchema.exactOptional(),
    configRevision: PluginConfigRevisionSchema,
    revision: z.int().nonnegative(),
    catalogRevision: z.int().nonnegative(),
    entries: z.array(entry).max(8),
  })
  .refine(
    ({ entries }) =>
      new Set(entries.map((r) => `${r.pluginId}/${r.side}`)).size ===
      entries.length,
  )
  .refine(
    ({ extraction, configRevision, entries }) =>
      !extraction ||
      (extraction.configRevision === configRevision &&
        entries.some(
          (row) =>
            row.side === 'host' &&
            row.enabled &&
            row.phase === 'active' &&
            row.pluginId === extraction.pluginId &&
            row.version === extraction.version,
        )),
  )
export type PluginSettings = z.infer<typeof PluginSettingsSchema>
export const PluginReceiptSchema = z
  .strictObject({
    request: PluginMutationSchema,
    revision: z.int().positive(),
  })
  .refine(({ request, revision }) => revision === request.expectedRevision + 1)
export type PluginReceipt = z.infer<typeof PluginReceiptSchema>
export const PluginReadbackSchema = z.strictObject({
  receipt: PluginReceiptSchema.nullable(),
})
export const pluginRequests = {
  'plugins/settings/read': serviceRequest(
    'plugins/settings/read',
    PluginSettingsParamsSchema,
  ),
  'plugins/enabled/set': serviceRequest(
    'plugins/enabled/set',
    PluginEnabledParamsSchema,
  ),
  'plugins/mutation/read': serviceRequest(
    'plugins/mutation/read',
    PluginMutationSchema,
  ),
}
export const pluginResponses = {
  'plugins/settings/read': serviceResponse(PluginSettingsSchema),
  'plugins/enabled/set': serviceResponse(PluginReceiptSchema),
  'plugins/mutation/read': serviceResponse(PluginReadbackSchema),
}
export type PluginMethod =
  | keyof typeof pluginRequests
  | 'ui/contributions/read'
  | 'ui/presentation/set'
