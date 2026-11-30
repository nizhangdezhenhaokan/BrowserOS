/**
 * Copyright (c) 2026 DeepSeek. MIT license, see ../../LICENSE.deepseek.
 * publicToolName 与候选收集取自 mcp-client/src/tools.ts。
 */
import { createHash } from 'node:crypto'
import { MAX_TURN_MCP_TOOLS } from '@browseros/harness-core-api/configuration-data'
import type { ModelToolDefinition } from '@browseros/harness-core-api/ports/model'
import type { createMcpConnection } from '../clients/connection'

const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g
const MAX_PUBLIC_NAME_LENGTH = 64
const HASH_LENGTH = 12

/** 让模型侧名称稳定，并在截断或替换字符时保留原身份哈希。 */
export function publicToolName(serverName: string, rawName: string): string {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(INVALID_NAME_CHARS, '_')
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH)
    return normalized
  const hash = createHash('sha256')
    .update(`${serverName}\0${rawName}`)
    .digest('hex')
    .slice(0, HASH_LENGTH)
  return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`
}

type InputSchema = ModelToolDefinition['inputSchema']
type Tool = {
  readonly rawName: string
  readonly name: string
  readonly description: string
  readonly inputSchema: InputSchema
}

const maxPages = 16
const maxItems = 256
const maxCursorBytes = 1024

/** 只构建完整候选；整个分页共用一个期限。 */
export async function discoverMcpTools(
  connection: Pick<ReturnType<typeof createMcpConnection>, 'list'>,
  serverId: string,
  allowed: ReadonlySet<string>,
  captureSchema: (schema: unknown) => InputSchema,
  signal: AbortSignal,
): Promise<readonly Tool[]> {
  const cursors = new Set<string>()
  const rawNames = new Set<string>()
  const definitions = new Map<string, Tool>()
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    signal.throwIfAborted()
    const response = await connection.list(cursor, signal)
    for (const tool of response.tools) {
      if (
        !tool.name ||
        tool.name.includes('\0') ||
        Buffer.byteLength(tool.name) > 256 ||
        rawNames.size >= maxItems ||
        rawNames.has(tool.name)
      )
        throw new Error('MCP 远端目录身份或容量无效')
      rawNames.add(tool.name)
      if (!allowed.has(tool.name)) continue
      const name = publicToolName(serverId, tool.name)
      const description = tool.description ?? ''
      if (
        definitions.has(name) ||
        definitions.size >= MAX_TURN_MCP_TOOLS ||
        Buffer.byteLength(description) > 1024 ||
        tool.execution?.taskSupport === 'required'
      )
        throw new Error('MCP 工具名称、说明或执行模式无效')
      definitions.set(name, {
        rawName: tool.name,
        name,
        description,
        inputSchema: captureSchema(tool.inputSchema),
      })
    }
    cursor = response.nextCursor
    if (cursor === undefined) return [...definitions.values()]
    if (
      !cursor ||
      Buffer.byteLength(cursor) > maxCursorBytes ||
      cursors.has(cursor)
    )
      throw new Error('MCP 目录游标无效')
    cursors.add(cursor)
  }
  throw new Error('MCP 目录超过分页上限')
}
