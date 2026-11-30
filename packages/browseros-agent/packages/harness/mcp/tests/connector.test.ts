import { expect, test } from 'bun:test'
import { createMcpConnection, McpRequestError } from '../src/clients/connection'
import { discoverMcpTools, publicToolName } from '../src/tool-adapter/catalog'

const endpoint = new URL('https://mcp.test/tools')
const signal = () => AbortSignal.timeout(2000)

function fakeConnection(respond: () => Response) {
  const emitted: string[] = []
  const connection = createMcpConnection({
    endpoint,
    isAllowed: () => true,
    authorize: async () => ({
      key: 'fixture-key',
      revision: 'fixed',
      isCurrent: () => true,
    }),
    invalidate() {},
    async fetch(url, init) {
      expect(url.href).toBe(endpoint.href)
      expect(init.redirect).toBe('error')
      if (init.method === 'GET') return new Response(null, { status: 405 })
      const { id, method } = JSON.parse(String(init.body)) as {
        id?: number
        method: string
      }
      emitted.push(method)
      if (method === 'initialize')
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'fixture', version: '1' },
          },
        })
      if (method === 'notifications/initialized')
        return new Response(null, { status: 202 })
      return respond()
    },
  })
  return { connection, emitted }
}

test('实际 POST 前拒绝，不报告网络派发', async () => {
  const { connection, emitted } = fakeConnection(() => {
    throw new Error('不应发包')
  })
  try {
    await connection.connect(signal())
    let sends = 0
    const result = connection.call('note', {}, signal(), {
      isCurrent: () => true,
      revalidate: async () => false,
      onSent: () => {
        sends++
      },
    })
    await expect(result).rejects.toBeInstanceOf(McpRequestError)
    await expect(result).rejects.toMatchObject({ sent: false })
    expect(sends).toBe(0)
    expect(emitted).toEqual(['initialize', 'notifications/initialized'])
  } finally {
    await connection.stop()
  }
})

test('单次取消后等待原响应读取器完成关闭，连接关闭同样等待', async () => {
  const stream = Promise.withResolvers<void>()
  const cancelling = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const { connection, emitted } = fakeConnection(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': accepted\n\n'))
            stream.resolve()
          },
          async cancel() {
            cancelling.resolve()
            await release.promise
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  )
  try {
    await connection.connect(signal())
    const own = new AbortController()
    let sent = 0
    let settled = false
    const result = connection
      .call('note', {}, own.signal, {
        isCurrent: () => true,
        revalidate: async () => true,
        onSent: () => {
          sent++
        },
      })
      .catch((error: unknown) => {
        settled = true
        return error
      })
    await stream.promise
    own.abort()
    await cancelling.promise
    let drained = false
    const closing = connection.stop().then(() => {
      drained = true
    })
    await Bun.sleep(1)
    expect(settled).toBe(false)
    expect(drained).toBe(false)
    expect(sent).toBe(1)
    release.resolve()
    expect(await result).toMatchObject({ sent: true })
    await closing
    expect(emitted.filter((method) => method === 'tools/call')).toHaveLength(1)
  } finally {
    release.resolve()
    await connection.stop()
  }
})

test('有损名称、长名称和原始名称的身份匹配 DeepSeek 规则', () => {
  expect(publicToolName('notes', 'echo')).toBe('mcp__notes__echo')
  expect(publicToolName('notes', 'read.note')).toBe(
    'mcp__notes__read_note_6a5150816f4c',
  )
  expect(publicToolName('notes', 'one/two')).not.toBe(
    publicToolName('notes', 'one.two'),
  )
  expect(publicToolName('notes', 'a'.repeat(256))).toMatch(/^mcp__[\w-]{59}$/u)
})

test('分页容量有界并拒绝过大的游标', async () => {
  const allowed = new Set(['echo'])
  const schema = { type: 'object' }
  const collect = (list: Parameters<typeof discoverMcpTools>[0]['list']) =>
    discoverMcpTools({ list }, 'notes', allowed, () => schema, signal())
  let page = 0
  await expect(
    collect(async () => ({ tools: [], nextCursor: String(++page) })),
  ).rejects.toThrow('分页上限')
  expect(page).toBe(16)
  await expect(
    collect(async () => ({ tools: [], nextCursor: 'a'.repeat(1025) })),
  ).rejects.toThrow('游标无效')
  const tools = Array.from({ length: 257 }, (_, index) => ({
    name: `tool-${index}`,
    inputSchema: { type: 'object' as const },
  }))
  await expect(collect(async () => ({ tools }))).rejects.toThrow('容量无效')
})
