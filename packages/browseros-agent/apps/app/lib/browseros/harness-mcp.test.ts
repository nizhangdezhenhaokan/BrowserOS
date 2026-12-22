import { expect, test } from 'bun:test'
import { harnessMcpReader } from './harness-mcp'

const input = {
  serverId: 'notes',
  serverRevision: 'v1',
  expectedBatch: crypto.randomUUID(),
}
const receipt = { ...input, batch: crypto.randomUUID() }
const signal = new AbortController().signal
function stub(response: unknown, connected = signal) {
  const calls: unknown[] = []
  const reader = harnessMcpReader(
    {
      request: async (method: string, params: unknown) => {
        calls.push({ method, params })
        if (method === 'mcp/list') return { servers: [] }
        return response
      },
    } as unknown as Parameters<typeof harnessMcpReader>[0],
    connected,
  )
  return { ...reader, calls }
}
test('读取和发现严格分离，调用方不传任意 URL、凭据或工具参数', async () => {
  const reader = stub(receipt)
  await reader.list(signal)
  expect(reader.calls).toEqual([{ method: 'mcp/list', params: {} }])
  const row = { ...input, url: 'ignored', headers: {}, tools: [] }
  expect(await reader.discover(row, signal)).toEqual(receipt)
  expect(reader.calls[1]).toEqual({ method: 'mcp/discover', params: input })
})
test('发现只答复原批次，迟到、错配、旧版或断线后不重发', async () => {
  for (const patch of [
    { serverId: 'other' },
    { serverRevision: 'v2' },
    { expectedBatch: crypto.randomUUID() },
    { batch: input.expectedBatch },
  ]) {
    const reader = stub({ ...receipt, ...patch })
    await expect(reader.discover(input, signal)).rejects.toThrow()
    expect(reader.calls).toHaveLength(1)
  }
  const owner = new AbortController()
  const reader = stub(receipt, owner.signal)
  const response = reader.discover(input, signal)
  owner.abort()
  await expect(response).rejects.toThrow()
  expect(reader.calls).toHaveLength(1)
})
