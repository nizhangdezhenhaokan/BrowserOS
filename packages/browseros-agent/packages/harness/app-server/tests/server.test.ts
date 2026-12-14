import { expect, mock, test } from 'bun:test'
import type {
  RuntimeEventStream,
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { PendingApprovalSchema } from '@browseros/harness-protocol/app/approval'
import { TurnReadResultSchema } from '@browseros/harness-protocol/app/turn'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import approvalFixture from '../../protocol/tests/app/fixtures/approval.json'
import turnFixture from '../../protocol/tests/app/fixtures/turn.json'
import {
  createHarnessAppServer,
  type HarnessAppPeer,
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

/** 授予监听测试复用真实分派，其他工作区入口保持拒绝。 */
function workspaceWithWatch(
  watchGrantChanges: NonNullable<
    NonNullable<HarnessAppPeer['workspaceRead']>['watchGrantChanges']
  >,
): NonNullable<HarnessAppPeer['workspaceRead']> {
  return {
    watchGrantChanges,
    readCurrentGrant: () => denied,
    createThread: async () => denied,
    start: async () => denied,
    readAdmission: async () => denied,
    readResult: async () => denied,
    readTurn: async () => denied,
    interruptTurn: async () => denied,
  }
}

/** 用可控 RPC 端口验证连接所有权和断线竞态。 */
function fixture(
  overrides: Partial<HarnessAppServerOptions['runtime']> = {},
  peer: Partial<
    Pick<HarnessAppPeer, 'send' | 'workspaceRead' | 'browserTurn'>
  > = {},
) {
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
    ...peer,
  })
  const send = (frame: object) =>
    connection.receive(JSON.stringify({ jsonrpc: '2.0', ...frame }))
  return { server, connection, createThread, startTurn, session, frames, send }
}

test.each(['preview', 'grant', 'empty-grant'])(
  '首帧发布前核对原授予 (%s)',
  async (kind) => {
    const queued = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let current = true
    const target = { threadId: 'thread', turnId: 'turn' }
    const workspaceId = crypto.randomUUID()
    const frames: JsonRpcMessage[] = []
    const { send, server } = fixture(
      {},
      {
        workspaceRead: {
          readCurrentGrant: () => ({
            ok: true,
            value: {
              grant: {
                workspaceId: kind === 'empty-grant' ? null : workspaceId,
              },
              canDeliver: () => current,
            },
          }),
          createThread: async () => denied,
          start: async () => denied,
          readAdmission: async () => denied,
          readTurn: async () => denied,
          interruptTurn: async () => denied,
          async readResult() {
            return {
              ok: true,
              value: {
                preview: { ...target, text: '隐私', bytes: 6, omittedBytes: 0 },
                canDeliver: () => current,
              },
            }
          },
        },
        async send(frame, replaceRevoked) {
          if (replaceRevoked) {
            queued.resolve()
            await release.promise
          }
          frames.push(replaceRevoked?.() ?? frame)
          return true
        },
      },
    )
    try {
      await send({ id: 1, method: 'initialize', params: initialize })
      await send({ method: 'initialized' })
      const request = send(
        kind === 'preview'
          ? { id: kind, method: 'workspace/read/result', params: target }
          : { id: kind, method: 'workspace/read/grant/current' },
      )
      await Promise.race([
        queued.promise,
        request.then(() => {
          throw new Error('工作区查询未进入发送队列')
        }),
      ])
      current = false
      release.resolve()
      await request
      expect(frames.at(-1)).toMatchObject({
        id: kind,
        error: { data: { code: 'STALE_RESOURCE' } },
      })
      expect(JSON.stringify(frames)).not.toContain('隐私')
      expect(JSON.stringify(frames)).not.toContain(workspaceId)
      expect(frames.at(-1)).not.toHaveProperty('result')
    } finally {
      release.resolve()
      await server.close()
    }
  },
)

test('原 Tab 授予在首帧前撤回时只发同一 Turn 快照', async () => {
  const queued = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let current = true
  const snapshot = TurnReadResultSchema.parse(turnFixture.read.response.result)
  const params = {
    threadId: snapshot.turn.threadId,
    turnId: snapshot.turn.turnId,
  }
  const approval = PendingApprovalSchema.parse({
    ...approvalFixture.pending,
    ...params,
    toolName: 'delegate_agent',
  })
  const frames: JsonRpcMessage[] = []
  const { send, server } = fixture(
    {},
    {
      browserTurn: {
        createThread: async () => denied,
        start: async () => denied,
        readApproval: async () => ({
          ok: true,
          value: {
            data: { snapshot, pendingApproval: approval },
            canDeliver: () => current,
          },
        }),
      },
      async send(frame, replaceRevoked) {
        if (replaceRevoked) {
          queued.resolve()
          await release.promise
        }
        frames.push(replaceRevoked?.() ?? frame)
        return true
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    const id = 'browser-read'
    const request = send({ id, method: 'browser/turn/approval/read', params })
    await Promise.race([
      queued.promise,
      request.then(() => {
        throw new Error('Browser 审批查询未进入发送队列')
      }),
    ])
    current = false
    release.resolve()
    await request
    expect(frames.at(-1)).toEqual({
      jsonrpc: '2.0',
      id,
      result: { snapshot, pendingApproval: null },
    })
  } finally {
    release.resolve()
    await server.close()
  }
})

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

test('授予提示等回执写出，合并背压期间变更并随连接释放', async () => {
  const beginAck = Promise.withResolvers<void>()
  const releaseAck = Promise.withResolvers<void>()
  const firstHint = Promise.withResolvers<void>()
  const releaseHint = Promise.withResolvers<void>()
  const nextHint = Promise.withResolvers<void>()
  const unsubscribe = mock(() => {})
  let change: (() => void) | undefined
  const observe = mock((listener: () => void) => {
    change = listener
    return unsubscribe
  })
  const frames: JsonRpcMessage[] = []
  let hints = 0
  const { send, server, connection } = fixture(
    {},
    {
      workspaceRead: workspaceWithWatch(observe),
      async send(frame) {
        if (frame.id === 'watch') {
          beginAck.resolve()
          await releaseAck.promise
        }
        frames.push(frame)
        if (frame.method === 'workspace/read/grant/changed') {
          if (++hints === 1) {
            firstHint.resolve()
            await releaseHint.promise
          } else nextHint.resolve()
        }
        return true
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ id: 'early', method: 'workspace/read/grant/watch' })
    expect(observe).not.toHaveBeenCalled()
    await send({ method: 'initialized' })
    const watching = send({ id: 'watch', method: 'workspace/read/grant/watch' })
    await beginAck.promise
    change?.()
    change?.()
    expect(hints).toBe(0)
    releaseAck.resolve()
    await watching
    await firstHint.promise
    expect(frames.slice(-2)).toEqual([
      { jsonrpc: '2.0', id: 'watch', result: { status: 'watching' } },
      { jsonrpc: '2.0', method: 'workspace/read/grant/changed' },
    ])
    change?.()
    change?.()
    expect(hints).toBe(1)
    await send({ id: 'again', method: 'workspace/read/grant/watch' })
    expect(observe).toHaveBeenCalledTimes(1)
    await send({
      id: 'thread',
      method: 'thread/subscribe',
      params: { threadId: 'thread', afterSeq: 0 },
    })
    expect(frames.at(-1)).toMatchObject({
      id: 'thread',
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    releaseHint.resolve()
    await nextHint.promise
    await connection.disconnect()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    change?.()
    expect(hints).toBe(2)
  } finally {
    releaseAck.resolve()
    releaseHint.resolve()
    await server.close()
  }
})

test('普通连接无法监听，已占用的 Thread 订阅名额也不能重复使用', async () => {
  const ordinary = fixture()
  const preparing = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<typeof denied>()
  const observe = mock(() => () => {})
  const signed = fixture(
    {
      openThreadEvents() {
        preparing.resolve()
        return finish.promise
      },
    },
    { workspaceRead: workspaceWithWatch(observe) },
  )
  try {
    for (const context of [ordinary, signed]) {
      await context.send({ id: 1, method: 'initialize', params: initialize })
      await context.send({ method: 'initialized' })
    }
    await ordinary.send({ id: 2, method: 'workspace/read/grant/watch' })
    expect(ordinary.frames.at(-1)).toMatchObject({
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
    const thread = signed.send({
      id: 2,
      method: 'thread/subscribe',
      params: { threadId: 'thread', afterSeq: 0 },
    })
    await preparing.promise
    await signed.send({ id: 3, method: 'workspace/read/grant/watch' })
    expect(signed.frames.at(-1)).toMatchObject({
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(observe).not.toHaveBeenCalled()
    finish.resolve(denied)
    await thread
    await signed.send({ id: 4, method: 'workspace/read/grant/watch' })
    expect(signed.frames.at(-1)).toMatchObject({
      result: { status: 'watching' },
    })
    expect(observe).toHaveBeenCalledTimes(1)
  } finally {
    finish.resolve(denied)
    await Promise.all([ordinary.server.close(), signed.server.close()])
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
