import { expect, test } from 'bun:test'
import type { ThreadEventParams } from '@browseros/harness-protocol/app/event-stream'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type { HarnessRequest } from '@browseros/harness-protocol/app/methods'
import { HarnessRequestSchema } from '@browseros/harness-protocol/app/schema'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { HARNESS_RPC_ERROR_CODE } from '@browseros/harness-protocol/rpc/errors'
import type { JsonRpcResponse } from '@browseros/harness-protocol/rpc/messages'
import {
  HARNESS_PROTOCOL_VERSION,
  JSON_RPC_VERSION,
} from '@browseros/harness-protocol/rpc/version'
import { createRpcRequests } from '../src/rpc/requests'
import { createThreadSubscriptions } from '../src/subscriptions/thread-subscriptions'

const scope = { profileId: 'profile-1', threadId: 'thread-1' }
const { threadId } = scope

function delivery(
  subscriptionId: string,
  afterSeq: number,
  eventThreadId = threadId,
): ThreadEventParams {
  const seq = afterSeq + 1
  return {
    subscriptionId,
    afterSeq,
    event: {
      ...scope,
      threadId: eventThreadId,
      eventId: `event-${seq}`,
      schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
      seq,
      type: 'item/text_delta',
      occurredAt: '2026-11-26T00:00:00.000Z',
      turnId: 'turn-1',
      itemId: 'item-1',
      payload: { previousSeq: 2, textOffset: 0, delta: `正文 ${seq}` },
    },
  }
}

async function waitFor(value: () => boolean) {
  const deadline = AbortSignal.timeout(1000)
  while (!value()) {
    deadline.throwIfAborted()
    await Bun.sleep(2)
  }
}

type Connection = Parameters<
  ReturnType<typeof createThreadSubscriptions>['restore']
>[0]
type Reply = Omit<JsonRpcResponse, 'id' | 'jsonrpc'>

function fixture(maxQueuedEvents = 8) {
  let current: Connection
  const controllers = new WeakMap<Connection, AbortController>()
  const subscriptions = createThreadSubscriptions(
    () => current,
    disconnect,
    maxQueuedEvents,
  )

  function disconnect(connection: Connection, reason: unknown) {
    subscriptions.disconnect(connection)
    controllers.get(connection)?.abort(reason)
  }

  function open(connectionId: string, subjectId = 'owner') {
    const controller = new AbortController()
    const sent: HarnessRequest[] = []
    const initialization: InitializeResult = {
      protocolVersion: HARNESS_PROTOCOL_VERSION,
      eventSchemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
      hostEpoch: 'host-1',
      serverInfo: { name: 'fixture', version: '1' },
      session: { connectionId, profileId: scope.profileId, subjectId },
      capabilities: {
        drivers: [],
        transport: {
          kind: 'websocket',
          subscriptions: true,
          maxMessageBytes: 1024,
          maxSubscriptionsPerConnection: 4,
        },
      },
    }
    const rpc = createRpcRequests({
      signal: controller.signal,
      send(text) {
        sent.push(HarnessRequestSchema.parse(JSON.parse(text)))
      },
    })
    const connection = { initialization, rpc, signal: controller.signal }
    controllers.set(connection, controller)
    current = connection

    function reply(index: number, payload: Reply) {
      const request = sent[index]
      if (!request) throw new Error('预期已发送 RPC')
      rpc.receive(
        JSON.stringify({
          jsonrpc: JSON_RPC_VERSION,
          id: request.id,
          ...payload,
        }),
      )
    }

    return {
      connection,
      sent,
      reply,
      accept(index: number, subscriptionId: string, throughSeq = 10) {
        const request = sent[index]
        if (request?.method !== 'thread/subscribe')
          throw new Error('预期发送订阅 RPC')
        reply(index, {
          result: {
            ...scope,
            threadId: request.params.threadId,
            status: 'subscribed',
            subscriptionId,
            afterSeq: request.params.afterSeq,
            throughSeq,
          },
        })
      },
      deliver(
        subscriptionId: string,
        afterSeq: number,
        eventThreadId?: string,
      ) {
        try {
          subscriptions.receive(
            connection,
            delivery(subscriptionId, afterSeq, eventThreadId),
          )
        } catch (reason) {
          disconnect(connection, reason)
        }
      },
      disconnect() {
        disconnect(connection, new Error('测试断开连接'))
      },
    }
  }

  return { subscriptions, open }
}

test('订阅响应同步安装绑定，替换失败后原绑定继续接收', async () => {
  const { subscriptions, open } = fixture()
  const peer = open('connection-1')
  const applied: number[] = []
  const consumer = {
    applyEvent(event: ThreadEventParams['event']) {
      applied.push(event.seq)
    },
  }
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    consumer,
  )
  peer.accept(0, 'first')
  peer.deliver('first', 2)
  peer.deliver('first', 2)
  const watch = await subscribing
  expect(watch.binding?.throughSeq).toBe(10)
  await waitFor(() => watch.appliedSeq === 3)
  const replacing = subscriptions.subscribeThread(
    { threadId, afterSeq: 3 },
    consumer,
  )
  peer.reply(1, {
    error: {
      code: HARNESS_RPC_ERROR_CODE,
      message: 'Unavailable',
      data: { code: 'HOST_UNAVAILABLE', retryable: true },
    },
  })
  expect((await Promise.allSettled([replacing]))[0]?.status).toBe('rejected')
  peer.deliver('first', 3)
  await waitFor(() => watch.appliedSeq === 4)

  const replacement = subscriptions.subscribeThread(
    { threadId, afterSeq: 3 },
    consumer,
  )
  expect(peer.sent[2]?.params).toEqual({ threadId, afterSeq: 4 })
  peer.accept(2, 'second')
  peer.deliver('first', 4)
  peer.deliver('second', 4)
  const next = await replacement
  await watch.unsubscribe()
  expect(peer.sent).toHaveLength(3)
  await waitFor(() => next.appliedSeq === 5)
  expect(applied).toEqual([3, 4, 5])
  const unsubscribing = next.unsubscribe()
  expect(peer.sent[3]).toMatchObject({
    method: 'thread/unsubscribe',
    params: { threadId, subscriptionId: 'second' },
  })
  peer.reply(3, {
    result: { threadId, subscriptionId: 'second', status: 'unsubscribed' },
  })
  await unsubscribing
  peer.deliver('second', 5)
  expect(next.binding).toBeUndefined()
  expect(next.appliedSeq).toBe(5)
})

test('同一消费者换绑时，回补跳过旧绑定已成功应用的增量', async () => {
  const { subscriptions, open } = fixture()
  const peer = open('connection-1')
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const applied: string[] = []
  async function applyEvent(event: ThreadEventParams['event']) {
    if (event.seq === 3) {
      entered.resolve()
      await finish.promise
    }
    applied.push(event.eventId)
  }

  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    { applyEvent },
  )
  peer.accept(0, 'first')
  const watch = await subscribing
  peer.deliver('first', 2)
  await entered.promise

  try {
    const replacing = subscriptions.subscribeThread(
      { threadId, afterSeq: watch.appliedSeq },
      { applyEvent },
    )
    expect(peer.sent[1]?.params).toEqual({ threadId, afterSeq: 2 })
    peer.accept(1, 'second')
    const next = await replacing
    // 新绑定先收到回补，旧回调此时还没有确认应用。
    peer.deliver('second', 2)
    peer.deliver('second', 3)
    expect(next.binding?.subscriptionId).toBe('second')
    expect(next.appliedSeq).toBe(2)
    await watch.unsubscribe()
    expect(peer.sent).toHaveLength(2)

    finish.resolve()
    await waitFor(() => next.appliedSeq === 4)
    expect(applied).toEqual(['event-3', 'event-4'])
  } finally {
    finish.resolve()
  }
})

test('替换为不同的消费者时，从该视图的边界应用回补', async () => {
  const { subscriptions, open } = fixture()
  const peer = open('connection-1')
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    { applyEvent() {} },
  )
  peer.accept(0, 'first')
  const watch = await subscribing
  peer.deliver('first', 2)
  await waitFor(() => watch.appliedSeq === 3)

  const applied: string[] = []
  const replacing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      applyEvent(event) {
        applied.push(event.eventId)
      },
    },
  )
  expect(peer.sent[1]?.params).toEqual({ threadId, afterSeq: 2 })
  peer.accept(1, 'second')
  const next = await replacing
  peer.deliver('second', 2)
  await waitFor(() => next.appliedSeq === 3)
  expect(applied).toEqual(['event-3'])
})

test('退订确认后旧回调失败，同一连接的其他 Thread 继续接收', async () => {
  const { subscriptions, open } = fixture()
  const peer = open('connection-1')
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const first = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      async applyEvent() {
        entered.resolve()
        await finish.promise
        throw new Error('已退订的回调失败')
      },
    },
  )
  peer.accept(0, 'first')
  const retired = await first
  const otherThreadId = 'thread-2'
  const second = subscriptions.subscribeThread(
    { threadId: otherThreadId, afterSeq: 2 },
    { applyEvent() {} },
  )
  peer.accept(1, 'second')
  const active = await second
  peer.deliver('first', 2)
  await entered.promise

  try {
    const unsubscribing = retired.unsubscribe()
    peer.reply(2, {
      result: { threadId, subscriptionId: 'first', status: 'unsubscribed' },
    })
    await unsubscribing
    expect(retired.binding).toBeUndefined()

    finish.resolve()
    // 等旧回调的拒绝完成传播，再向另一条订阅投递事件。
    await Bun.sleep(0)
    expect(peer.connection.signal.aborted).toBe(false)
    expect(active.binding?.subscriptionId).toBe('second')
    expect(retired.appliedSeq).toBe(2)
    peer.deliver('second', 2, otherThreadId)
    await waitFor(() => active.appliedSeq === 3)
  } finally {
    finish.resolve()
  }
})

test('当前绑定的回调失败时关闭连接并保留已应用游标', async () => {
  const { subscriptions, open } = fixture()
  const peer = open('connection-1')
  const failure = new Error('当前绑定的回调失败')
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      async applyEvent(event) {
        if (event.seq === 4) throw failure
      },
    },
  )
  peer.accept(0, 'first')
  const watch = await subscribing
  peer.deliver('first', 2)
  await waitFor(() => watch.appliedSeq === 3)
  peer.deliver('first', 3)
  await waitFor(() => peer.connection.signal.aborted)
  expect(peer.connection.signal.reason).toBe(failure)
  expect(watch.binding).toBeUndefined()
  expect(watch.appliedSeq).toBe(3)
})

test('队列满时断开，重连等待已开始的应用并按成功游标回补', async () => {
  const { subscriptions, open } = fixture(1)
  const peer = open('connection-1')
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const applied: number[] = []
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      async applyEvent(event) {
        if (event.seq === 3) {
          entered.resolve()
          await finish.promise
        }
        applied.push(event.seq)
      },
    },
  )
  peer.accept(0, 'first')
  const watch = await subscribing
  peer.deliver('first', 2)
  await entered.promise
  peer.deliver('first', 3)
  peer.deliver('first', 4)
  expect(peer.connection.signal.aborted).toBe(true)
  expect(watch.appliedSeq).toBe(2)
  const interrupted = open('connection-2')
  const interruptedRestore = Promise.allSettled([
    subscriptions.restore(interrupted.connection),
  ])
  interrupted.disconnect()
  expect((await interruptedRestore)[0]?.status).toBe('rejected')
  expect(interrupted.sent).toEqual([])
  const next = open('connection-3')
  const restoring = subscriptions.restore(next.connection)
  expect(next.sent).toEqual([])
  finish.resolve()
  await waitFor(() => next.sent.length === 1)
  expect(next.sent[0]?.params).toEqual({ threadId, afterSeq: 3 })
  next.accept(0, 'second')
  await restoring
  peer.deliver('first', 3)
  next.deliver('second', 3)
  await waitFor(() => watch.appliedSeq === 4)
  expect(applied).toEqual([3, 4])
})

test('恢复订阅请求在途时可以退订，迟到绑定只做服务端清理', async () => {
  const { subscriptions, open } = fixture()
  const first = open('connection-1')
  const applied: number[] = []
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      applyEvent: (event) => {
        applied.push(event.seq)
      },
    },
  )
  first.accept(0, 'first')
  const watch = await subscribing
  first.disconnect()
  const next = open('connection-2')
  const restoring = subscriptions.restore(next.connection)
  await waitFor(() => next.sent.length === 1)
  await watch.unsubscribe()
  expect(watch.binding).toBeUndefined()

  next.accept(0, 'late')
  next.deliver('late', 2)
  await waitFor(() => next.sent.length === 2)
  expect(next.sent[1]).toMatchObject({
    method: 'thread/unsubscribe',
    params: { threadId, subscriptionId: 'late' },
  })
  expect(watch.binding).toBeUndefined()
  next.reply(1, {
    result: { threadId, subscriptionId: 'late', status: 'unsubscribed' },
  })
  await restoring
  expect(next.connection.signal.aborted).toBe(false)
  expect(applied).toEqual([])
  expect(watch.appliedSeq).toBe(2)
  next.disconnect()
  const last = open('connection-3')
  await subscriptions.restore(last.connection)
  expect(last.sent).toEqual([])
})

test('恢复响应刚安装绑定时退订，立即移除本地绑定并精确清理', async () => {
  const { subscriptions, open } = fixture()
  const first = open('connection-1')
  const applied: number[] = []
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      applyEvent: (event) => {
        applied.push(event.seq)
      },
    },
  )
  first.accept(0, 'first')
  const watch = await subscribing
  first.disconnect()
  const next = open('connection-2')
  const restoring = subscriptions.restore(next.connection)
  await waitFor(() => next.sent.length === 1)
  next.accept(0, 'second')
  // 响应同步安装绑定，恢复任务仍在等待 RPC Promise。
  expect(watch.binding?.subscriptionId).toBe('second')
  const unsubscribing = watch.unsubscribe()
  expect(watch.binding).toBeUndefined()
  next.deliver('second', 2)

  await waitFor(() => next.sent.length === 2)
  expect(next.sent[1]).toMatchObject({
    method: 'thread/unsubscribe',
    params: { threadId, subscriptionId: 'second' },
  })
  next.reply(1, {
    result: { threadId, subscriptionId: 'second', status: 'unsubscribed' },
  })
  await Promise.all([unsubscribing, restoring])
  expect(next.connection.signal.aborted).toBe(false)
  expect(applied).toEqual([])
})

test('恢复读取历史期间退订会结束等待并跳过历史安装', async () => {
  const { subscriptions, open } = fixture()
  const first = open('connection-1')
  const installed: number[] = []
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      applyEvent() {},
      installHistory(history) {
        installed.push(history.throughSeq)
      },
    },
  )
  first.accept(0, 'first')
  const watch = await subscribing
  first.disconnect()
  const next = open('connection-2')
  const restoring = subscriptions.restore(next.connection)
  await waitFor(() => next.sent.length === 1)
  next.reply(0, {
    error: {
      code: HARNESS_RPC_ERROR_CODE,
      message: 'Expired',
      data: { code: 'CURSOR_EXPIRED', retryable: true, snapshotThroughSeq: 7 },
    },
  })
  await waitFor(() => next.sent.length === 2)
  expect(next.sent[1]?.method).toBe('history/read')

  await watch.unsubscribe()
  await restoring
  next.reply(1, {
    result: { ...scope, throughSeq: 7, items: [], nextCursor: null },
  })
  expect(next.sent).toHaveLength(2)
  expect(next.connection.signal.aborted).toBe(false)
  expect(installed).toEqual([])
  expect(watch.appliedSeq).toBe(2)
})

test('游标过期时读完固定历史并安装后，再用快照水位订阅', async () => {
  const { subscriptions, open } = fixture()
  const first = open('connection-1')
  const installed = Promise.withResolvers<void>()
  const installing = Promise.withResolvers<void>()
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    {
      applyEvent() {},
      async installHistory(history) {
        expect(history).toEqual({
          ...scope,
          throughSeq: 7,
          items: [],
          nextCursor: null,
        })
        installing.resolve()
        await installed.promise
      },
    },
  )
  first.accept(0, 'first')
  const watch = await subscribing
  first.disconnect()
  const next = open('connection-2')
  const restoring = subscriptions.restore(next.connection)
  await waitFor(() => next.sent.length === 1)
  next.reply(0, {
    error: {
      code: HARNESS_RPC_ERROR_CODE,
      message: 'Expired',
      data: { code: 'CURSOR_EXPIRED', retryable: true, snapshotThroughSeq: 7 },
    },
  })
  await waitFor(() => next.sent.length === 2)
  expect(next.sent[1]).toMatchObject({
    method: 'history/read',
    params: { throughSeq: 7 },
  })
  next.reply(1, {
    result: { ...scope, throughSeq: 7, items: [], nextCursor: null },
  })
  await installing.promise
  expect(next.sent).toHaveLength(2)
  expect(watch.appliedSeq).toBe(2)
  installed.resolve()
  await waitFor(() => next.sent.length === 3)
  expect(next.sent[2]?.params).toEqual({ threadId, afterSeq: 7 })
  next.accept(2, 'second')
  await restoring
  expect(watch.appliedSeq).toBe(7)
})

test('主体变更后不恢复旧订阅，退订回包丢失也不重新订阅', async () => {
  const { subscriptions, open } = fixture()
  const first = open('connection-1')
  const initial = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    { applyEvent() {} },
  )
  first.accept(0, 'first')
  const old = await initial
  first.disconnect()
  const next = open('connection-2', 'another')
  await subscriptions.restore(next.connection)
  expect(next.sent).toEqual([])
  await old.unsubscribe()
  const subscribing = subscriptions.subscribeThread(
    { threadId, afterSeq: 2 },
    { applyEvent() {} },
  )
  next.accept(0, 'second')
  const watch = await subscribing
  const unsubscribing = Promise.allSettled([watch.unsubscribe()])
  expect(next.sent[1]?.method).toBe('thread/unsubscribe')
  next.disconnect()
  expect((await unsubscribing)[0]?.status).toBe('rejected')
  const last = open('connection-3', 'another')
  await subscriptions.restore(last.connection)
  expect(last.sent).toEqual([])
})
