import { expect, spyOn, test } from 'bun:test'
import {
  createHarnessClient,
  type HarnessClientOptions,
  JsonRpcResponseError,
} from '@browseros/harness-client/client'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type {
  HarnessClientNotification,
  HarnessRequest,
  HarnessServerNotification,
} from '@browseros/harness-protocol/app/methods'
import {
  HarnessClientNotificationSchema,
  HarnessRequestSchema,
} from '@browseros/harness-protocol/app/schema'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { HARNESS_RPC_ERROR_CODE } from '@browseros/harness-protocol/rpc/errors'
import { JsonRpcMessageSchema } from '@browseros/harness-protocol/rpc/schema'
import type {
  JsonRpcId,
  JsonValue,
} from '@browseros/harness-protocol/rpc/types'
import {
  HARNESS_PROTOCOL_VERSION,
  JSON_RPC_VERSION,
} from '@browseros/harness-protocol/rpc/version'

type ClientFrame = HarnessRequest | HarnessClientNotification
type Socket = Bun.ServerWebSocket<{ connectionId: string }>
const clientInfo = { name: 'handshake-test', version: '1' }
const health = { status: 'ok', hostEpoch: 'host-1' } as const
const delta = {
  jsonrpc: JSON_RPC_VERSION,
  method: 'thread/event',
  params: {
    subscriptionId: 'subscription-1',
    afterSeq: 2,
    event: {
      schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
      eventId: 'event-3',
      profileId: 'profile-1',
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      seq: 3,
      occurredAt: '2026-11-26T00:00:00.000Z',
      type: 'item/text_delta',
      payload: { previousSeq: 2, textOffset: 0, delta: '正文' },
    },
  },
} satisfies HarnessServerNotification

function initialization(connectionId: string): InitializeResult {
  return {
    protocolVersion: HARNESS_PROTOCOL_VERSION,
    eventSchemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
    hostEpoch: health.hostEpoch,
    serverInfo: { name: 'fixture', version: '1' },
    session: { connectionId, profileId: 'profile-1', subjectId: 'subject-1' },
    capabilities: {
      drivers: [],
      transport: {
        kind: 'websocket',
        maxMessageBytes: 1024,
        subscriptions: true,
        maxSubscriptionsPerConnection: 1,
      },
    },
  }
}

function success(id: JsonRpcId, result: JsonValue) {
  return JSON.stringify({ jsonrpc: JSON_RPC_VERSION, id, result })
}

function serve(
  onMessage: (ws: Socket, frame: ClientFrame) => void,
  maxMessageBytes?: number,
) {
  const seen: { connectionId: string; frame: ClientFrame }[] = []
  const disconnected = Promise.withResolvers<void>()
  let nextConnection = 0
  const server = Bun.serve<Socket['data']>({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, listener) {
      const data = { connectionId: `connection-${++nextConnection}` }
      if (listener.upgrade(request, { data })) return undefined
      return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, text) {
        if (
          maxMessageBytes !== undefined &&
          Buffer.byteLength(text) > maxMessageBytes
        ) {
          ws.close(1009)
          return
        }
        const message = JsonRpcMessageSchema.parse(JSON.parse(String(text)))
        const frame =
          'id' in message
            ? HarnessRequestSchema.parse(message)
            : HarnessClientNotificationSchema.parse(message)
        seen.push({ connectionId: ws.data.connectionId, frame })
        onMessage(ws, frame)
      },
      close() {
        disconnected.resolve()
      },
    },
  })
  return { server, seen, disconnected: disconnected.promise }
}

function clientFor(url: URL, options?: Partial<HarnessClientOptions>) {
  return createHarnessClient({
    url,
    clientInfo,
    createSocket: (url) => new WebSocket(url),
    maxReassembledBytes: 1024,
    handshakeTimeoutMs: 2000,
    ...options,
  })
}

test('并发连接共享握手，确认后才发送业务请求并发布 Host 快照', async () => {
  const acknowledge = Promise.withResolvers<() => void>()
  const receivedNotification =
    Promise.withResolvers<HarnessServerNotification>()
  const { server, seen } = serve((ws, frame) => {
    if (frame.method === 'initialize') {
      acknowledge.resolve(() => {
        ws.sendText(success(frame.id, initialization(ws.data.connectionId)))
      })
    } else if (frame.method === 'health/ping') {
      ws.sendText(success(frame.id, health))
      ws.sendText(JSON.stringify(delta))
    } else if (frame.method === 'history/read') {
      ws.sendText(
        success(frame.id, {
          profileId: 'profile-1',
          threadId: frame.params.threadId,
          throughSeq: frame.params.throughSeq ?? 1,
          items: [],
          nextCursor: null,
        }),
      )
    }
  })
  const client = clientFor(server.url, {
    onNotification: receivedNotification.resolve,
  })
  try {
    const connecting = Promise.all([client.connect(), client.connect()])
    const reply = await acknowledge.promise
    expect(client.initialization).toBeUndefined()
    await expect(client.request('health/ping', undefined)).rejects.toThrow(
      '尚未完成握手',
    )
    reply()
    const results = await connecting
    expect(results).toEqual([
      initialization('connection-1'),
      initialization('connection-1'),
    ])
    const [first] = results
    if (!first) throw new Error('应返回 Host 快照')
    first.session.profileId = 'local-edit'
    expect(client.initialization).toEqual(initialization('connection-1'))
    expect(await client.request('health/ping', undefined)).toEqual(health)
    expect(await receivedNotification.promise).toEqual(delta)
    expect(
      await client.readHistory({ threadId: 'thread-1', throughSeq: 0 }),
    ).toEqual({
      profileId: 'profile-1',
      threadId: 'thread-1',
      throughSeq: 0,
      items: [],
      nextCursor: null,
    })
    expect(seen.map(({ frame }) => frame)).toEqual([
      {
        jsonrpc: JSON_RPC_VERSION,
        id: 1,
        method: 'initialize',
        params: { protocolVersion: HARNESS_PROTOCOL_VERSION, clientInfo },
      },
      { jsonrpc: JSON_RPC_VERSION, method: 'initialized' },
      { jsonrpc: JSON_RPC_VERSION, id: 2, method: 'health/ping' },
      {
        jsonrpc: JSON_RPC_VERSION,
        id: 3,
        method: 'history/read',
        params: { threadId: 'thread-1', throughSeq: 0 },
      },
    ])
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('授予提示交给通知观察者，连接仍可读取当前授权', async () => {
  const changed = {
    jsonrpc: '2.0',
    method: 'workspace/read/grant/changed',
  } as const
  const received = Promise.withResolvers<HarnessServerNotification>()
  const { server } = serve((ws, frame) => {
    if (frame.method === 'initialize')
      ws.sendText(success(frame.id, initialization(ws.data.connectionId)))
    else if (frame.method === 'workspace/read/grant/watch') {
      ws.sendText(success(frame.id, { status: 'watching' }))
      ws.sendText(JSON.stringify(changed))
    } else if (frame.method === 'workspace/read/grant/current')
      ws.sendText(success(frame.id, { workspaceId: null }))
  })
  const client = clientFor(server.url, { onNotification: received.resolve })
  try {
    await client.connect()
    expect(
      await client.request('workspace/read/grant/watch', undefined),
    ).toEqual({ status: 'watching' })
    expect(await received.promise).toEqual(changed)
    expect(
      await client.request('workspace/read/grant/current', undefined),
    ).toEqual({ workspaceId: null })
  } finally {
    client.close()
    server.stop(true)
  }
})

test.each([
  ['protocolVersion', '响应不符合 initialize 契约'],
  ['eventSchemaVersion', '不支持事件版本'],
] as const)('拒绝不支持的 %s，关闭连接且不确认', async (field, detail) => {
  const { server, seen, disconnected } = serve((ws, frame) => {
    if (frame.method === 'initialize') {
      ws.sendText(
        success(frame.id, {
          ...initialization(ws.data.connectionId),
          [field]: 999,
        }),
      )
    }
  })
  const client = clientFor(server.url)
  try {
    let failure: unknown
    await client.connect().catch((reason: unknown) => {
      failure = reason
    })
    const error = failure as Error | undefined
    const cause = error?.cause as Error | undefined
    expect(`${error?.message} ${cause?.message}`).toContain(detail)
    await disconnected
    expect(client.initialization).toBeUndefined()
    expect(seen.map(({ frame }) => frame.method)).toEqual(['initialize'])
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('重连拒绝旧请求，新连接重新握手并隔离迟到帧', async () => {
  const receivedOldPing = Promise.withResolvers<void>()
  const replyToNewPing = Promise.withResolvers<() => void>()
  const { server, seen } = serve((ws, frame) => {
    if (frame.method === 'initialize') {
      ws.sendText(success(frame.id, initialization(ws.data.connectionId)))
    } else if (frame.method === 'health/ping') {
      if (ws.data.connectionId === 'connection-1') receivedOldPing.resolve()
      else {
        replyToNewPing.resolve(() => {
          ws.sendText(success(frame.id, health))
        })
      }
    }
  })
  const sockets: WebSocket[] = []
  const client = clientFor(server.url, {
    createSocket(url) {
      const socket = new WebSocket(url)
      sockets.push(socket)
      return socket
    },
  })
  try {
    const first = await client.connect()
    const firstSignal = client.connectionSignal
    const abandoned = client.request('health/ping', undefined)
    await receivedOldPing.promise
    const reconnecting = client.reconnect()
    const [ended, connected] = await Promise.allSettled([
      abandoned,
      reconnecting,
    ])
    expect(ended).toMatchObject({
      status: 'rejected',
      reason: { message: 'Harness Client 正在重连' },
    })
    expect(firstSignal?.aborted).toBe(true)
    expect(connected).toEqual({
      status: 'fulfilled',
      value: initialization('connection-2'),
    })
    expect(client.initialization?.session.connectionId).not.toBe(
      first.session.connectionId,
    )
    expect(client.connectionSignal).not.toBe(firstSignal)
    const ping = client.request('health/ping', undefined)
    const reply = await replyToNewPing.promise
    // 旧连接与新连接的 RPC 数字 ID 相同，让迟到帧尝试命中新等待。
    const stale = sockets[0]
    if (!stale) throw new Error('应建立首个 socket')
    stale.dispatchEvent(
      new MessageEvent('message', {
        data: success(2, { ...health, hostEpoch: 'old-host' }),
      }),
    )
    reply()
    expect(await ping).toEqual(health)
    expect(seen.map(({ frame }) => frame.method)).toEqual([
      'initialize',
      'initialized',
      'health/ping',
      'initialize',
      'initialized',
      'health/ping',
    ])
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('上行 UTF-8 超限只拒绝该请求，等于 Host 上限时仍能发送', async () => {
  const maxMessageBytes = 1024
  const replyToPing = Promise.withResolvers<() => void>()
  const applied = Promise.withResolvers<number>()
  const { subscriptionId, afterSeq, event } = delta.params
  const { server, seen } = serve((ws, frame) => {
    if (frame.method === 'initialize') {
      const result = initialization(ws.data.connectionId)
      result.capabilities.transport.maxMessageBytes = maxMessageBytes
      ws.sendText(success(frame.id, result))
    } else if (frame.method === 'thread/subscribe') {
      ws.sendText(
        success(frame.id, {
          subscriptionId,
          profileId: event.profileId,
          threadId: event.threadId,
          afterSeq,
          throughSeq: afterSeq,
          status: 'subscribed',
        }),
      )
    } else if (frame.method === 'health/ping') {
      replyToPing.resolve(() => {
        ws.sendText(success(frame.id, health))
        ws.sendText(JSON.stringify(delta))
      })
    } else if (frame.method === 'thread/list') {
      ws.sendText(success(frame.id, { items: [], nextCursor: null }))
    }
  }, maxMessageBytes)
  const client = clientFor(server.url, { maxReassembledBytes: 4096 })
  try {
    await client.connect()
    const signal = client.connectionSignal
    const watch = await client.subscribeThread(
      { threadId: event.threadId, afterSeq },
      { applyEvent: (received) => applied.resolve(received.seq) },
    )
    const ping = Promise.allSettled([client.request('health/ping', undefined)])
    const reply = await replyToPing.promise
    // 按完整消息补齐字节，确保 UTF-16 字符数低于实际 UTF-8 大小。
    const listFrame = (query: string) =>
      JSON.stringify({
        jsonrpc: JSON_RPC_VERSION,
        id: 4,
        method: 'thread/list',
        params: { query },
      })
    const multibyte = '中'.repeat(200)
    const exact =
      multibyte +
      'a'.repeat(maxMessageBytes - Buffer.byteLength(listFrame(multibyte)))
    expect(listFrame(`${exact}a`).length).toBeLessThan(maxMessageBytes)
    await expect(
      client.request('thread/list', { query: `${exact}a` }),
    ).rejects.toThrow(RangeError)
    expect(client.connectionSignal).toBe(signal)
    expect(signal?.aborted).toBe(false)
    expect(watch.binding?.subscriptionId).toBe(subscriptionId)

    expect(await client.request('thread/list', { query: exact })).toEqual({
      items: [],
      nextCursor: null,
    })
    expect(
      seen.filter(({ frame }) => frame.method === 'thread/list'),
    ).toHaveLength(1)
    reply()
    expect(await ping).toEqual([{ status: 'fulfilled', value: health }])
    expect(await applied.promise).toBe(event.seq)
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('重连时一个 Thread 恢复失败，其他 Thread 和 RPC 继续可用', async () => {
  const failedThreadId = 'thread-stale'
  const healthyThreadId = delta.params.event.threadId
  const received = Promise.withResolvers<number>()
  const staleError = {
    code: HARNESS_RPC_ERROR_CODE,
    message: '线程或事件边界不可读',
    data: {
      code: 'STALE_RESOURCE',
      threadId: failedThreadId,
      retryable: false,
    },
  }
  const { server, seen } = serve((ws, frame) => {
    const { connectionId } = ws.data
    if (frame.method === 'initialize') {
      const result = initialization(connectionId)
      result.capabilities.transport.maxSubscriptionsPerConnection = 2
      ws.sendText(success(frame.id, result))
    } else if (frame.method === 'health/ping') {
      ws.sendText(success(frame.id, health))
    } else if (frame.method === 'thread/subscribe') {
      const { threadId, afterSeq } = frame.params
      if (
        threadId === failedThreadId &&
        ['connection-2', 'connection-3'].includes(connectionId)
      ) {
        ws.sendText(
          JSON.stringify({
            jsonrpc: JSON_RPC_VERSION,
            id: frame.id,
            error: staleError,
          }),
        )
        return
      }
      const subscriptionId = `${connectionId}-${threadId}`
      ws.sendText(
        success(frame.id, {
          subscriptionId,
          profileId: 'profile-1',
          threadId,
          afterSeq,
          throughSeq: 3,
          status: 'subscribed',
        }),
      )
      // 在新绑定的成功响应后立即交付回补事件。
      if (threadId === healthyThreadId && connectionId === 'connection-2') {
        ws.sendText(
          JSON.stringify({
            ...delta,
            params: { ...delta.params, subscriptionId },
          }),
        )
      }
    }
  })
  const client = clientFor(server.url)
  try {
    await client.connect()
    const stale = await client.subscribeThread(
      { threadId: failedThreadId, afterSeq: 2 },
      { applyEvent() {} },
    )
    const healthy = await client.subscribeThread(
      { threadId: healthyThreadId, afterSeq: 2 },
      { applyEvent: (event) => received.resolve(event.seq) },
    )

    for (const connectionId of ['connection-2', 'connection-3']) {
      expect((await client.reconnect()).session.connectionId).toBe(connectionId)
      expect(stale.binding).toBeUndefined()
      expect(stale.appliedSeq).toBe(2)
      expect(stale.restoreError).toBeInstanceOf(JsonRpcResponseError)
      expect(stale.restoreError).toMatchObject(staleError)
      expect(healthy.binding?.subscriptionId).toBe(
        `${connectionId}-${healthyThreadId}`,
      )
      expect(healthy.restoreError).toBeUndefined()
      expect(await client.request('health/ping', undefined)).toEqual(health)
      if (connectionId === 'connection-2')
        expect(await received.promise).toBe(3)
    }
    expect(
      seen.find(
        ({ connectionId, frame }) =>
          connectionId === 'connection-3' &&
          frame.method === 'thread/subscribe' &&
          frame.params.threadId === healthyThreadId,
      )?.frame,
    ).toMatchObject({ params: { threadId: healthyThreadId, afterSeq: 3 } })

    await client.reconnect()
    expect(stale.binding?.subscriptionId).toBe(`connection-4-${failedThreadId}`)
    expect(stale.restoreError).toBeUndefined()
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('历史安装回调可等待已握手的连接，重连继续等待历史恢复', async () => {
  const enteredHistory = Promise.withResolvers<void>()
  const finishHistory = Promise.withResolvers<void>()
  const { threadId, profileId } = delta.params.event
  const { server, seen } = serve((ws, frame) => {
    const { connectionId } = ws.data
    if (frame.method === 'initialize') {
      ws.sendText(success(frame.id, initialization(connectionId)))
    } else if (frame.method === 'thread/subscribe') {
      const { afterSeq } = frame.params
      if (connectionId === 'connection-2' && afterSeq === 2) {
        ws.sendText(
          JSON.stringify({
            jsonrpc: JSON_RPC_VERSION,
            id: frame.id,
            error: {
              code: HARNESS_RPC_ERROR_CODE,
              message: 'Expired',
              data: {
                code: 'CURSOR_EXPIRED',
                retryable: true,
                snapshotThroughSeq: 7,
              },
            },
          }),
        )
      } else {
        ws.sendText(
          success(frame.id, {
            subscriptionId: `${connectionId}-subscription`,
            threadId,
            profileId,
            afterSeq,
            throughSeq: afterSeq,
            status: 'subscribed',
          }),
        )
      }
    } else if (frame.method === 'history/read') {
      ws.sendText(
        success(frame.id, {
          threadId,
          profileId,
          throughSeq: frame.params.throughSeq ?? 7,
          items: [],
          nextCursor: null,
        }),
      )
    }
  })
  const client = clientFor(server.url)
  let fromHistory: InitializeResult | undefined
  let reconnected = false
  try {
    await client.connect()
    const watch = await client.subscribeThread(
      { threadId, afterSeq: 2 },
      {
        applyEvent() {},
        async installHistory() {
          enteredHistory.resolve()
          fromHistory = await client.connect()
          await finishHistory.promise
        },
      },
    )
    const reconnecting = Promise.allSettled([
      client.reconnect().then((result) => {
        reconnected = true
        return result
      }),
    ])
    await enteredHistory.promise
    // 让回调里的 connect 完成已就绪连接上的等待，历史安装继续暂停。
    await Bun.sleep(0)
    expect(fromHistory).toEqual(initialization('connection-2'))
    expect(reconnected).toBe(false)
    expect(watch.binding).toBeUndefined()
    expect(watch.appliedSeq).toBe(2)

    finishHistory.resolve()
    expect(await reconnecting).toEqual([
      { status: 'fulfilled', value: initialization('connection-2') },
    ])
    expect(watch.binding?.subscriptionId).toBe('connection-2-subscription')
    expect(watch.appliedSeq).toBe(7)
    expect(
      seen
        .filter(({ connectionId }) => connectionId === 'connection-2')
        .map(({ frame }) => frame.method),
    ).toEqual([
      'initialize',
      'initialized',
      'thread/subscribe',
      'history/read',
      'thread/subscribe',
    ])
  } finally {
    finishHistory.resolve()
    client.close()
    await server.stop(true)
  }
})

test('摘要计算期间关闭 Client，旧消费者保持未调用且游标不推进', async () => {
  const hashing = Promise.withResolvers<void>()
  const digest = Promise.withResolvers<ArrayBuffer>()
  const applied: number[] = []
  const { subscriptionId, afterSeq, event } = delta.params
  const { server } = serve((ws, frame) => {
    if (frame.method === 'initialize') {
      ws.sendText(success(frame.id, initialization(ws.data.connectionId)))
    } else if (frame.method === 'thread/subscribe') {
      ws.sendText(
        success(frame.id, {
          subscriptionId,
          profileId: event.profileId,
          threadId: event.threadId,
          afterSeq,
          throughSeq: event.seq,
          status: 'subscribed',
        }),
      )
      ws.sendText(JSON.stringify(delta))
    }
  })
  const client = clientFor(server.url)
  const digestMock = spyOn(crypto.subtle, 'digest').mockImplementation(() => {
    hashing.resolve()
    return digest.promise
  })
  try {
    await client.connect()
    const watch = await client.subscribeThread(
      { threadId: event.threadId, afterSeq },
      {
        applyEvent: (received) => {
          applied.push(received.seq)
        },
      },
    )
    // 摘要已经开始，事件已出队，消费者仍未被调用。
    await hashing.promise
    client.close()
    expect(watch.binding).toBeUndefined()
    digest.resolve(new ArrayBuffer(32))
    await Bun.sleep(0)
    expect(applied).toEqual([])
    expect(watch.appliedSeq).toBe(afterSeq)
  } finally {
    digestMock.mockRestore()
    client.close()
    digest.resolve(new ArrayBuffer(32))
    await server.stop(true)
  }
})

test('替换尚未完成的握手时，旧连接退出不影响新握手', async () => {
  const firstRequest = Promise.withResolvers<void>()
  const { server, seen, disconnected } = serve((ws, frame) => {
    if (frame.method === 'initialize') {
      if (ws.data.connectionId === 'connection-1') firstRequest.resolve()
      else ws.sendText(success(frame.id, initialization(ws.data.connectionId)))
    } else if (frame.method === 'health/ping') {
      ws.sendText(success(frame.id, health))
    }
  })
  const client = clientFor(server.url)
  try {
    const connecting = client.connect()
    await firstRequest.promise
    const reconnecting = client.reconnect()
    const [previous, next] = await Promise.allSettled([
      connecting,
      reconnecting,
    ])
    expect(previous).toMatchObject({
      status: 'rejected',
      reason: { message: 'Harness Client 正在重连' },
    })
    expect(next).toEqual({
      status: 'fulfilled',
      value: initialization('connection-2'),
    })
    await disconnected
    expect(client.initialization).toEqual(initialization('connection-2'))
    expect(await client.request('health/ping', undefined)).toEqual(health)
    expect(
      seen
        .filter((entry) => entry.connectionId === 'connection-1')
        .map(({ frame }) => frame.method),
    ).toEqual(['initialize'])
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('握手超时释放连接，显式重试可就绪，关闭后结束 Client 生命周期', async () => {
  const { server, seen, disconnected } = serve((ws, frame) => {
    if (
      frame.method === 'initialize' &&
      ws.data.connectionId !== 'connection-1'
    ) {
      ws.sendText(success(frame.id, initialization(ws.data.connectionId)))
    } else if (frame.method === 'health/ping') {
      ws.sendText(success(frame.id, health))
    }
  })
  const client = clientFor(server.url, { handshakeTimeoutMs: 250 })
  try {
    const [timedOut] = await Promise.allSettled([client.connect()])
    expect(timedOut).toMatchObject({
      status: 'rejected',
      reason: { message: 'Harness Client 握手超时' },
    })
    await disconnected
    expect(client.connectionSignal).toBeUndefined()
    expect(seen.map(({ frame }) => frame.method)).toEqual(['initialize'])
    expect(await client.connect()).toEqual(initialization('connection-2'))
    expect(await client.request('health/ping', undefined)).toEqual(health)
    client.close()
    expect(client.initialization).toBeUndefined()
    await expect(client.reconnect()).rejects.toThrow('Client 已关闭')
  } finally {
    client.close()
    await server.stop(true)
  }
})

test('异步凭据超时及时拒绝连接并关闭迟到的 socket', async () => {
  const { server, seen } = serve(() => {})
  const opening = Promise.withResolvers<WebSocket>()
  const client = clientFor(server.url, {
    createSocket: () => opening.promise,
    handshakeTimeoutMs: 25,
  })
  try {
    await expect(client.connect()).rejects.toThrow('Harness Client 握手超时')
    const socket = new WebSocket(server.url)
    socket.addEventListener('error', () => {}, { once: true })
    opening.resolve(socket)
    await Promise.resolve()
    expect(
      socket.readyState === WebSocket.CLOSING ||
        socket.readyState === WebSocket.CLOSED,
    ).toBe(true)
    expect(seen).toHaveLength(0)
  } finally {
    client.close()
    await server.stop(true)
  }
})
