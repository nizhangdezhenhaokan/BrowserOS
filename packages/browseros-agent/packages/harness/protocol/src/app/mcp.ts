import { z } from 'zod'
import { serviceRequest, serviceResponse } from './service-catalog'

export const MAX_TURN_MCP_TOOLS = 32
export const MCP_SERVER_ID = /^[A-Za-z0-9-]{1,48}$/u
export const MCP_TOOL_NAME = /^mcp__[A-Za-z0-9_-]{1,59}$/u
export const MCP_REVISION = /^[A-Za-z0-9_.-]{1,128}$/u

/** 同一 Profile 使用一个发现作用域，目录只包含已审查的公开标识。 */
export const McpIdentitySchema = z.strictObject({
  serverId: z.string().regex(MCP_SERVER_ID),
  serverRevision: z.string().regex(MCP_REVISION),
})
export const McpLabelSchema = z
  .string()
  .min(1)
  .max(36)
  .regex(/^[\p{L}\p{N} _-]+$/u)
  .refine((v) => v === v.trim())
const batch = z.uuidv4()
export const McpDiscoverParamsSchema = McpIdentitySchema.extend({
  expectedBatch: batch,
})
export type McpDiscoverParams = z.infer<typeof McpDiscoverParamsSchema>
export const McpDiscoverResultSchema = McpDiscoverParamsSchema.extend({
  batch,
}).refine((v) => v.batch !== v.expectedBatch)
export type McpDiscoverResult = z.infer<typeof McpDiscoverResultSchema>
const current = z.strictObject({
  catalogRevision: batch,
  tools: z.array(z.string().regex(MCP_TOOL_NAME)).max(MAX_TURN_MCP_TOOLS),
})
const row = McpIdentitySchema.extend({
  name: McpLabelSchema,
  batch,
  canDiscover: z.boolean(),
  state: z.enum([
    'configured',
    'discovering',
    'published',
    'failed',
    'invalidated',
  ]),
  published: current.nullable(),
}).refine((v) => {
  if (v.state === 'published' && !v.published) return false
  if ((v.state === 'configured' || v.state === 'invalidated') && v.published)
    return false
  return (
    (v.state !== 'discovering' || v.canDiscover) &&
    (!v.published ||
      new Set(v.published.tools).size === v.published.tools.length)
  )
})
export type McpServerView = z.infer<typeof row>
export const MCP_SERVICE_LIMIT = 8
export const McpListParamsSchema = z.strictObject({})
export type McpListParams = z.infer<typeof McpListParamsSchema>
export const McpListResultSchema = z
  .strictObject({
    servers: z.array(row).max(MCP_SERVICE_LIMIT),
  })
  .refine(({ servers }) => {
    const names = servers.flatMap((v) => v.published?.tools ?? [])
    return (
      names.length <= MAX_TURN_MCP_TOOLS &&
      new Set(names).size === names.length &&
      new Set(servers.map((v) => v.serverId)).size === servers.length
    )
  })
export type McpListResult = z.infer<typeof McpListResultSchema>
export const McpListRequestSchema = serviceRequest(
  'mcp/list',
  McpListParamsSchema,
)
export const McpListSuccessResponseSchema = serviceResponse(McpListResultSchema)
export const McpDiscoverRequestSchema = serviceRequest(
  'mcp/discover',
  McpDiscoverParamsSchema,
)
export const McpDiscoverSuccessResponseSchema = serviceResponse(
  McpDiscoverResultSchema,
)
