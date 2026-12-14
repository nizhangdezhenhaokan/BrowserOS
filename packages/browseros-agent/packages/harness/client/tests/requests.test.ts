import { expect, test } from 'bun:test'
import { connectHarnessWebSocket } from '@browseros/harness-client/websocket'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import { HarnessRequestSchema } from '@browseros/harness-protocol/app/schema'
import { HARNESS_RPC_ERROR_CODE } from '@browseros/harness-protocol/rpc/errors'
import { JsonRpcMessageSchema } from '@browseros/harness-protocol/rpc/schema'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRpcRequests, JsonRpcResponseError } from '../src/rpc/requests'

const health = { status: 'ok', hostEpoch: 'host-1' } as const
const binding = { threadId: 'thread-1', subscriptionId: 'subscription-1' }
const unsubscribed = { ...binding, status: 'unsubscribed' } as const

function response(id: number | string, result: unknown) {
  return JSON.stringify({ jsonrpc: JSON_RPC_VERSION, id, result })
}

function fixture() {
  const controller = new AbortController()
  const sent: unknown[] = []
  const rpc = createRpcRequests({
    signal: controller.signal,
    send(text) {
      sent.push(JsonRpcMessageSchema.parse(JSON.parse(text)))
    },
  })
  return { rpc, controller, sent }
}

test('按原方法分派乱序响应，忽略迟到回复且无参消息省略 params', async () => {
  const { rpc, sent } = fixture()
  const applied: unknown[] = []
  const ping = rpc.request('health/ping', undefined, {
    onResult: (result) => applied.push(result.hostEpoch),
  })
  const unsubscribe = rpc.request('thread/unsubscribe', binding, {
    onResult: (result) => applied.push(result.status),
  })
  rpc.notify('initialized')
  expect(sent).toEqual([
    { jsonrpc: JSON_RPC_VERSION, id: 1, method: 'health/ping' },
    {
      jsonrpc: JSON_RPC_VERSION,
      id: 2,
      method: 'thread/unsubscribe',
      params: binding,
    },
    { jsonrpc: JSON_RPC_VERSION, method: 'initialized' },
  ])

  rpc.receive(response('1', health))
  expect(applied).toEqual([])
  rpc.receive(response(2, unsubscribed))
  rpc.receive(response(1, health))
  rpc.receive(response(2, unsubscribed))
  expect(applied).toEqual(['unsubscribed', 'host-1'])
  expect(await Promise.all([ping, unsubscribe])).toEqual([health, unsubscribed])
  await expect(
    rpc.request('thread/unsubscribe', { ...binding, threadId: '' }),
  ).rejects.toThrow()
  expect(sent).toHaveLength(3)
})

test('通知分派前同步确认响应，并拒绝方向错误的消息', async () => {
  const { rpc } = fixture()
  const subscribed = {
    ...binding,
    profileId: 'profile-1',
    status: 'subscribed',
    afterSeq: 2,
    throughSeq: 3,
  } as const
  const notification = {
    jsonrpc: JSON_RPC_VERSION,
    method: 'thread/event',
    params: {
      subscriptionId: binding.subscriptionId,
      afterSeq: 2,
      event: {
        schemaVersion: 1,
        eventId: 'event-3',
        profileId: subscribed.profileId,
        threadId: binding.threadId,
        turnId: 'turn-1',
        itemId: 'item-1',
        seq: 3,
        occurredAt: '2026-11-26T00:00:00.000Z',
        type: 'item/text_delta',
        payload: { previousSeq: 2, textOffset: 0, delta: '正文' },
      },
    },
  } satisfies HarnessServerNotification
  let currentSubscription: string | undefined
  const request = rpc.request(
    'thread/subscribe',
    { threadId: binding.threadId, afterSeq: 2 },
    {
      onResult(result) {
        currentSubscription = result.subscriptionId
      },
    },
  )
  rpc.receive(response(1, subscribed))
  const event = rpc.receive(JSON.stringify(notification))
  expect(event).toEqual(notification)
  if (event?.method !== 'thread/event') throw new Error('应收到 Thread 事件')
  expect(currentSubscription).toBe(subscribed.subscriptionId)
  expect(event.params.subscriptionId).toBe(subscribed.subscriptionId)
  expect(() =>
    rpc.receive(
      JSON.stringify({ jsonrpc: JSON_RPC_VERSION, method: 'initialized' }),
    ),
  ).toThrow()
  expect(await request).toEqual(subscribed)
})

test('保留服务端业务错误，取消单次等待后仍可分派其他回复', async () => {
  const { rpc, sent } = fixture()
  const cancel = new AbortController()
  const reason = new Error('取消本地等待')
  const abandoned = rpc.request('health/ping', undefined, {
    signal: cancel.signal,
    onResult() {
      throw new Error('已取消的等待收到迟到回复')
    },
  })
  const allowed = rpc.request('health/ping', undefined)
  const expired = rpc.request('events/read', {
    threadId: binding.threadId,
    afterSeq: 0,
  })
  const settled = Promise.allSettled([abandoned, allowed, expired])
  cancel.abort(reason)
  await expect(
    rpc.request('health/ping', undefined, { signal: cancel.signal }),
  ).rejects.toBe(reason)
  rpc.receive(response(1, health))
  rpc.receive(response(2, health))
  const error = {
    code: HARNESS_RPC_ERROR_CODE,
    message: 'Cursor expired',
    data: { code: 'CURSOR_EXPIRED', retryable: true, snapshotThroughSeq: 10 },
  }
  rpc.receive(JSON.stringify({ jsonrpc: JSON_RPC_VERSION, id: 3, error }))
  const [cancelled, completed, failed] = await settled
  expect(cancelled).toEqual({ status: 'rejected', reason })
  expect(completed).toEqual({ status: 'fulfilled', value: health })
  expect(failed?.status).toBe('rejected')
  if (failed?.status !== 'rejected') throw new Error('应收到业务错误')
  expect(failed.reason).toBeInstanceOf(JsonRpcResponseError)
  expect(failed.reason).toMatchObject(error)
  expect(sent).toHaveLength(3)
})

test('发送失败清理等待者，下一次请求可在发送内立即收到响应', async () => {
  const reason = new Error('测试发送失败')
  let failedId: number | string | undefined
  const rpc = createRpcRequests({
    signal: new AbortController().signal,
    send(text): void {
      const { id } = HarnessRequestSchema.parse(JSON.parse(text))
      if (failedId === undefined) {
        failedId = id
        throw reason
      }
      rpc.receive(response(id, health))
    },
  })
  await expect(
    rpc.request('health/ping', undefined, {
      onResult() {
        throw new Error('已失败的等待收到迟到回复')
      },
    }),
  ).rejects.toBe(reason)
  if (failedId === undefined) throw new Error('应尝试发送第一条请求')
  rpc.receive(response(failedId, health))
  await expect(rpc.request('health/ping', undefined)).resolves.toEqual(health)
})

test('断线同步结束全部本地等待并拒绝后续请求', async () => {
  const { rpc, controller, sent } = fixture()
  const reason = new Error('测试断线')
  const waits = Promise.allSettled([
    rpc.request('health/ping', undefined),
    rpc.request('thread/unsubscribe', binding),
  ])
  controller.abort(reason)
  await expect(waits).resolves.toEqual([
    { status: 'rejected', reason },
    { status: 'rejected', reason },
  ])
  await expect(rpc.request('health/ping', undefined)).rejects.toBe(reason)
  expect(() => rpc.notify('initialized')).toThrow(reason)
  expect(sent).toHaveLength(2)
})

test('真实 WebSocket 收到方法不匹配的成功响应后关闭并排空等待', async () => {
  let firstId: number | string | undefined
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, listener) {
      if (listener.upgrade(request)) return undefined
      return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, text) {
        const { id } = HarnessRequestSchema.parse(JSON.parse(String(text)))
        if (firstId === undefined) firstId = id
        else ws.sendText(response(firstId, unsubscribed))
      },
    },
  })
  try {
    let rpc: ReturnType<typeof createRpcRequests> | undefined
    const transport = await connectHarnessWebSocket({
      url: server.url.href,
      createSocket: (url) => new WebSocket(url),
      maxReassembledBytes: 512,
      onMessage(text) {
        rpc?.receive(text)
      },
    })
    rpc = createRpcRequests(transport)
    const outcomes = await Promise.allSettled([
      rpc.request('health/ping', undefined),
      rpc.request('thread/unsubscribe', binding),
    ])
    expect(transport.signal.aborted).toBe(true)
    const reason = transport.signal.reason
    expect(reason).toMatchObject({
      cause: { message: 'Harness RPC 响应不符合 health/ping 契约' },
    })
    expect(outcomes).toEqual([
      { status: 'rejected', reason },
      { status: 'rejected', reason },
    ])
  } finally {
    await server.stop(true)
  }
})
