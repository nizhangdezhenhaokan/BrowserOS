import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import {
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  type NativeClientConnection,
} from '@browseros/harness-protocol/native/client-connection'
import { openHarnessWorkspacePreview } from './harness-workspace-preview'

const target = { threadId: 'original-thread', turnId: 'original-turn' }
const saved = {
  hostEpoch: crypto.randomUUID(),
  profileId: 'original-profile',
  subjectId: 'original-subject',
  receipt: { ...target, acceptedSeq: 3, status: 'created' },
  workspaceId: crypto.randomUUID(),
} as const
const text = '原结算\n<code>例</code>'
const content = { text, bytes: Buffer.byteLength(text) + 7, omittedBytes: 7 }
const watch = 'workspace/read/grant/watch'
const current = 'workspace/read/grant/current'
const result = 'workspace/read/result'
const sequence = ['initialize', 'initialized', watch, current, result]

// 只替换 Chromium 取票与对端。使用实际 Client 的握手、响应 Schema 和连接代际。
function fixture() {
  const calls: { method: string; params: unknown }[] = []
  const closed = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const responses = new Map<string, unknown>([
    [
      'initialize',
      {
        hostEpoch: saved.hostEpoch,
        protocolVersion: 1,
        eventSchemaVersion: 1,
        serverInfo: { name: 'fixture', version: '1' },
        session: {
          profileId: saved.profileId,
          subjectId: saved.subjectId,
          connectionId: crypto.randomUUID(),
        },
        capabilities: {
          drivers: [],
          transport: {
            kind: 'websocket',
            maxMessageBytes: 65536,
            subscriptions: true,
            maxSubscriptionsPerConnection: 2,
          },
        },
      },
    ],
    [watch, { status: 'watching' }],
    [current, { workspaceId: saved.workspaceId }],
    [result, { ...target, ...content }],
  ])
  let hold: string | undefined
  let socket: Bun.ServerWebSocket<undefined>
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, server) {
      if (
        new URL(req.url).pathname === '/harness/ws' &&
        server.upgrade(req, {
          headers: {
            'Sec-WebSocket-Protocol': NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
          },
        })
      )
        return
      return new Response(null, { status: 404 })
    },
    websocket: {
      open(ws) {
        socket = ws
      },
      close() {
        closed.resolve()
      },
      message(ws, frame) {
        const { id, method, params } = JSON.parse(String(frame))
        calls.push({ method, params })
        if (method === 'initialized') return
        if (method === hold) return held.resolve()
        const payload = responses.has(method)
          ? { result: responses.get(method) }
          : { error: { code: -32601, message: 'Unsupported' } }
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, ...payload }))
      },
    },
  })
  const { port } = server
  if (!port) throw new Error('测试服务未绑定本地端口')
  const ticket = mock((callback: (value: NativeClientConnection) => void) =>
    callback({
      hostEpoch: saved.hostEpoch,
      port,
      ticket: 'T'.repeat(43),
      expiresAt: Date.now() + 30_000,
    }),
  )
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { browserOS: { getHarnessConnection: ticket } },
  })
  return {
    responses,
    ticket,
    calls,
    methods: () => calls.map(({ method }) => method),
    hold(method: string) {
      hold = method
      return held.promise
    },
    revoke() {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'workspace/read/grant/changed',
        }),
      )
    },
    disconnect: () => socket.close(),
    closed: closed.promise,
    stop: () => server.stop(true),
  }
}

const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
let host: ReturnType<typeof fixture>
let view: AbortController
beforeEach(() => {
  host = fixture()
  view = new AbortController()
})
afterEach(async () => {
  view.abort()
  if (previous) Object.defineProperty(globalThis, 'chrome', previous)
  else Reflect.deleteProperty(globalThis, 'chrome')
  await host.stop()
})

test.each(['hide', 'revoke', 'disconnect'])(
  '按原任务单次握手、先监听再核验，展示期间 %s 使正文失效并关闭连接',
  async (reason) => {
    const preview = await openHarnessWorkspacePreview(saved, view.signal)
    expect(host.ticket).toHaveBeenCalledTimes(1)
    expect(host.methods()).toEqual(sequence)
    expect(host.calls.slice(2)).toEqual([
      { method: watch, params: undefined },
      { method: current, params: undefined },
      { method: result, params: target },
    ])
    expect(preview).toEqual({
      ...content,
      invalidated: expect.any(AbortSignal),
    })
    expect(preview.invalidated.aborted).toBe(false)
    const invalidated = Promise.withResolvers<void>()
    preview.invalidated.addEventListener('abort', () => invalidated.resolve())
    if (reason === 'revoke') host.revoke()
    else if (reason === 'disconnect') host.disconnect()
    else view.abort()
    await Promise.all([invalidated.promise, host.closed])
    expect(host.methods()).toEqual(sequence)
    expect(host.ticket).toHaveBeenCalledTimes(1)
  },
)

test('旧回执与已隐藏的视图不取票', async () => {
  const { workspaceId: _, ...legacy } = saved
  await expect(
    openHarnessWorkspacePreview(legacy, view.signal),
  ).rejects.toThrow()
  view.abort()
  await expect(
    openHarnessWorkspacePreview(saved, view.signal),
  ).rejects.toThrow()
  expect(host.ticket).not.toHaveBeenCalled()
})

test.each(['hostEpoch', 'profileId', 'subjectId'])(
  '原 %s 不符时不发送业务请求',
  async (key) => {
    await expect(
      openHarnessWorkspacePreview({ ...saved, [key]: 'other' }, view.signal),
    ).rejects.toThrow()
    await host.closed
    expect(host.methods()).toEqual(sequence.slice(0, 2))
  },
)

test.each([null, crypto.randomUUID(), 'unsupported'])(
  '授权失效、替换或缺少通知时不查正文 %#',
  async (workspaceId) => {
    if (workspaceId === 'unsupported') host.responses.delete(watch)
    else host.responses.set(current, { workspaceId })
    await expect(
      openHarnessWorkspacePreview(saved, view.signal),
    ).rejects.toThrow()
    await host.closed
    expect(host.methods()).toEqual(sequence.slice(0, 4))
  },
)

test.each(['initialize', watch, current, result])(
  '在 %s 等待期间退出，关闭连接且不再请求',
  async (method) => {
    const held = host.hold(method)
    const attempt = openHarnessWorkspacePreview(saved, view.signal)
    await held
    view.abort()
    await expect(attempt).rejects.toThrow()
    await host.closed
    expect(host.methods()).toEqual(
      sequence.slice(0, sequence.indexOf(method) + 1),
    )
  },
)

test.each([watch, current, result])(
  '在 %s 回执送达前撤权，立即停止等待',
  async (method) => {
    const held = host.hold(method)
    const attempt = openHarnessWorkspacePreview(saved, view.signal)
    await held
    host.revoke()
    await expect(attempt).rejects.toThrow()
    await host.closed
    expect(host.methods()).toEqual(
      sequence.slice(0, sequence.indexOf(method) + 1),
    )
  },
)

test.each([
  { threadId: 'other' },
  { turnId: 'other' },
  { bytes: content.bytes + 1 },
  { text: '中'.repeat(2731), bytes: 8193, omittedBytes: 0 },
  { path: 'private/file' },
])('拒绝错目标、字节不符、超限或额外字段的结果 %#', async (mismatch) => {
  host.responses.set(result, { ...target, ...content, ...mismatch })
  await expect(
    openHarnessWorkspacePreview(saved, view.signal),
  ).rejects.toThrow()
  await host.closed
  expect(host.methods()).toEqual(sequence)
})
