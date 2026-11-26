import { expect, mock, test } from 'bun:test'
import type {
  RuntimeEventStream,
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import {
  createHarnessAppServer,
  type HarnessAppServerOptions,
} from '../src/server'

const denied = {
  ok: false,
  error: {
    message: 'Denied',
    data: { code: 'PERMISSION_DENIED', retryable: false },
  },
} as const
const initialize = {
  protocolVersion: HARNESS_PROTOCOL_VERSION,
  clientInfo: { name: 'client', version: '1' },
}

/** 用可控 RPC 端口验证连接所有权和断线竞态。 */
function fixture(overrides: Partial<HarnessAppServerOptions['runtime']> = {}) {
  const createThread = mock<RuntimeFacade['createThread']>(async () => denied)
  const startTurn = mock<RuntimeFacade['startTurn']>(async () => denied)
  const server = createHarnessAppServer({
    hostEpoch: 'host',
    serverInfo: { name: 'test', version: '1' },
    drivers: [],
    maxPendingRequests: 4,
    runtime: {
      createThread,
      startTurn,
      readThread: async () => denied,
      listThreads: async () => denied,
      readTurn: async () => denied,
      interruptTurn: async () => denied,
      readHistory: async () => denied,
      readEvents: async () => denied,
      openThreadEvents: async () => denied,
      ...overrides,
    },
  })
  const frames: JsonRpcMessage[] = []
  const session = {
    connectionId: 'socket',
    profileId: 'trusted',
    subjectId: 'operator',
  }
  const connection = server.connect({
    session,
    transport: {
      kind: 'websocket',
      subscriptions: true,
      maxMessageBytes: 1024,
      maxSubscriptionsPerConnection: 1,
    },
    send(message) {
      frames.push(message)
      return true
    },
    close() {},
  })
  const send = (frame: object) =>
    connection.receive(JSON.stringify({ jsonrpc: '2.0', ...frame }))
  return { server, connection, createThread, startTurn, session, frames, send }
}

test('握手由 Host 绑定身份，业务方法只接收可信 Caller 和验证后的参数', async () => {
  const { server, createThread, startTurn, session, frames, send } = fixture()
  try {
    await send({ id: 0, method: 'thread/create', params: {} })
    await send({
      id: 1,
      method: 'initialize',
      params: { ...initialize, profileId: 'forged' },
    })
    await send({ id: 2, method: 'initialize', params: initialize })
    await send({ method: 'initialized', params: {} })
    await send({ id: 3, method: 'thread/create', params: {} })
    await send({ method: 'initialized' })
    await send({ id: 4, method: 'initialize', params: initialize })
    await send({
      id: 5,
      method: 'thread/create',
      params: { profileId: 'forged' },
    })
    await send({ id: 6, method: 'thread/create', params: {} })
    const turn = {
      threadId: 'thread',
      clientRequestId: 'request',
      input: [{ type: 'text', text: 'go' }],
    } as const
    await send({ id: 'turn', method: 'turn/start', params: turn })
    expect(frames).toMatchObject([
      { id: 0, error: { code: -32600 } },
      { id: 1, error: { code: -32602 } },
      { id: 2, result: { hostEpoch: 'host', session } },
      { id: 3, error: { code: -32600 } },
      { id: 4, error: { code: -32600 } },
      { id: 5, error: { code: -32602 } },
      { id: 6, error: { code: -32000, data: denied.error.data } },
      { id: 'turn', error: { code: -32000, data: denied.error.data } },
    ])
    const caller = { type: 'connection', hostEpoch: 'host', session } as const
    expect(createThread.mock.calls).toEqual([[caller, {}]])
    expect(startTurn.mock.calls).toEqual([[caller, turn]])
  } finally {
    await server.close()
  }
})

test('连接关闭取消订阅准备并释放迟到的句柄，无响应或通知发出', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const prepared = Promise.withResolvers<RuntimeResult<RuntimeEventStream>>()
  const dispose = mock(async () => {})
  const consume = mock(() => {
    throw new Error('已断线的句柄不能开始消费')
  })
  const { server, connection, frames, send } = fixture({
    async openThreadEvents(_caller, _params, options) {
      if (!options?.signal) throw new Error('订阅准备必须可取消')
      entered.resolve(options.signal)
      return prepared.promise
    },
  })
  await send({ id: 1, method: 'initialize', params: initialize })
  await send({ method: 'initialized' })
  const subscribing = send({
    id: 2,
    method: 'thread/subscribe',
    params: { threadId: 't', afterSeq: 0 },
  })
  const signal = await entered.promise
  const closing = connection.disconnect()
  expect(signal.aborted).toBe(true)
  prepared.resolve({
    ok: true,
    value: {
      hostEpoch: 'host',
      boundary: {
        profileId: 'trusted',
        threadId: 't',
        afterSeq: 0,
        throughSeq: 1,
      },
      events: { [Symbol.asyncIterator]: consume },
      dispose,
    },
  })
  await Promise.all([subscribing, closing, server.close()])
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(consume).toHaveBeenCalledTimes(0)
  expect(frames).toHaveLength(1)
})
