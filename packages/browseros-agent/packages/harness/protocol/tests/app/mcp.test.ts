import { expect, test } from 'bun:test'
import {
  McpDiscoverRequestSchema,
  McpDiscoverSuccessResponseSchema,
  McpListRequestSchema,
  McpListSuccessResponseSchema,
} from '../../src/app/mcp'
import { mcp } from './fixtures/mcp'

const { request, response } = mcp.list
const row = response.result.servers[0]
test('拒绝外部目标、自报凭据和工具调用，回执必须是本批后的独立版本', () => {
  for (const extra of [
    { url: 'https://example.invalid' },
    { serverId: '../data' },
    { subjectId: 'caller' },
    { args: {} },
    { headers: {} },
    { token: 'token' },
    { expectedBatch: 'bad' },
  ]) {
    expect(
      McpListRequestSchema.safeParse({ ...request, params: extra }).success,
    ).toBe(false)
    expect(
      McpDiscoverRequestSchema.safeParse({
        ...mcp.discover.request,
        params: { ...mcp.discover.request.params, ...extra },
      }).success,
    ).toBe(false)
  }
  const result = mcp.discover.response.result
  expect(
    McpDiscoverSuccessResponseSchema.safeParse({
      ...mcp.discover.response,
      result: { ...result, batch: result.expectedBatch },
    }).success,
  ).toBe(false)
})
test('公开 MCP 快照无路径、会话 ID、原始描述或 Schema，不能发布错态工具', () => {
  for (const patch of [
    { endpoint: 'private' },
    { connectionId: 'private' },
    { published: { ...row.published, tools: ['a'] } },
    { state: 'invalidated' },
    { state: 'configured' },
    { published: null },
    { published: { ...row.published, description: 'secret' } },
    { published: { ...row.published, tools: Array(2).fill('mcp__srv__t') } },
  ]) {
    expect(
      McpListSuccessResponseSchema.safeParse({
        ...response,
        result: { servers: [{ ...row, ...patch }] },
      }).success,
    ).toBe(false)
  }
  expect(
    McpListSuccessResponseSchema.safeParse({
      ...response,
      result: { servers: [row, row] },
    }).success,
  ).toBe(false)
})
test('同一发现范围内的八服务、32 工具与最长公开字段仍在 8192 字节以内', () => {
  const servers = Array.from({ length: 8 }, (_, i) => ({
    ...row,
    name: '测'.repeat(36),
    serverId: 'x'.repeat(47) + i,
    serverRevision: 's'.repeat(128),
    published: {
      ...row.published,
      tools: Array.from(
        { length: 4 },
        (_, j) => `mcp__${'n'.repeat(57)}${i}${j}`,
      ),
    },
  }))
  const max = McpListSuccessResponseSchema.parse({
    ...response,
    id: 'r'.repeat(64),
    result: { servers },
  })
  expect(Buffer.byteLength(JSON.stringify(max))).toBeLessThan(8192)
})
