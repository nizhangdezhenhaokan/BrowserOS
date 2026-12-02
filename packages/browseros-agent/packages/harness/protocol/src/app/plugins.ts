import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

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
