import { expect, mock, test } from 'bun:test'
import type {
  RuntimeEventStream,
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { AgentListChanged } from '@browseros/harness-protocol/app/agent'
import { PendingApprovalSchema } from '@browseros/harness-protocol/app/approval'
import type { BrowserTurnDelegationWatchResult } from '@browseros/harness-protocol/app/browser-turn'
import { ExpertTaskViewSchema } from '@browseros/harness-protocol/app/expert-task'
import { inspectionResults } from '@browseros/harness-protocol/app/inspection'
import { TurnReadResultSchema } from '@browseros/harness-protocol/app/turn'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import approvalFixture from '../../protocol/tests/app/fixtures/approval.json'
import { expertTaskFixture } from '../../protocol/tests/app/fixtures/expert-task'
import { inspectionFixtures } from '../../protocol/tests/app/fixtures/inspection'
import { jobFixtures } from '../../protocol/tests/app/fixtures/jobs'
import turnFixture from '../../protocol/tests/app/fixtures/turn.json'
import { workflowFixtures } from '../../protocol/tests/app/fixtures/workflow'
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
    Pick<
      HarnessAppPeer,
      | 'send'
      | 'listAgents'
      | 'readExpertSkills'
      | 'watchAgents'
      | 'inspection'
      | 'watchHistory'
      | 'watchThreadList'
      | 'watchDiscovery'
      | 'refreshAgents'
      | 'expertRegistration'
      | 'expertTurn'
      | 'workspaceRead'
      | 'browserTurn'
      | 'transport'
    >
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

test('原专家任务要求签名装配，写出前撤权不交付观察，读取不发起查询、取消或审批', async () => {
  const { read, refresh, cancel, cancelApproval } = expertTaskFixture
  const plain = fixture()
  await plain.send({ id: 1, method: 'initialize', params: initialize })
  await plain.send({ method: 'initialized' })
  for (const { request } of [read, refresh, cancel, cancelApproval]) {
    await plain.send(request)
    expect(plain.frames.at(-1)).toMatchObject({
      id: request.id,
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
  }
  await plain.server.close()
  const frames: JsonRpcMessage[] = []
  const blocked = async () => denied
  const refreshTask = mock(blocked)
  const cancelTask = mock(blocked)
  const respondCancel = mock(blocked)
  let deliver = true
  let reads = 0
  const { send, session, server, startTurn, createThread } = fixture(
    {},
    {
      expertTurn: {
        capability: blocked,
        createThread: blocked,
        start: blocked,
        admission: blocked,
        read: blocked,
        respond: blocked,
        interrupt: blocked,
        refreshTask,
        cancelTask,
        respondCancel,
        async readTask(caller, params, options) {
          reads++
          expect(caller).toEqual({
            type: 'connection',
            hostEpoch: 'host',
            session,
          })
          expect(params).toEqual(read.request.params)
          expect(options.signal?.aborted).toBe(false)
          return {
            ok: true,
            value: {
              data: ExpertTaskViewSchema.parse(read.response.result),
              canDeliver: () => deliver,
            },
          }
        },
      },
      send(message, replace) {
        if (replace) deliver = false
        frames.push(replace?.() ?? message)
        return true
      },
    },
  )
  await send({ id: 1, method: 'initialize', params: initialize })
  await send({ method: 'initialized' })
  await send({
    ...refresh.request,
    params: { ...refresh.request.params, profileId: 'foreign' },
  })
  expect(frames.at(-1)).toMatchObject({ error: { code: -32602 } })
  await send(read.request)
  expect(reads).toBe(1)
  expect(frames.at(-1)).toMatchObject({
    error: { data: { code: 'STALE_RESOURCE' } },
  })
  expect(JSON.stringify(frames)).not.toContain('处理中')
  expect(refreshTask).not.toHaveBeenCalled()
  await send({
    ...cancel.request,
    params: { ...cancel.request.params, confirmed: false },
  })
  expect(frames.at(-1)).toMatchObject({ error: { code: -32602 } })
  expect(cancelTask).not.toHaveBeenCalled()
  expect(respondCancel).not.toHaveBeenCalled()
  await send(cancel.request)
  expect(cancelTask).toHaveBeenCalledTimes(1)
  await send(cancelApproval.request)
  expect(respondCancel).toHaveBeenCalledTimes(1)
  await send(refresh.request)
  expect(refreshTask).toHaveBeenCalledTimes(1)
  expect(frames.at(-1)).toMatchObject({
    error: { data: { code: 'PERMISSION_DENIED' } },
  })
  expect(createThread).not.toHaveBeenCalled()
  expect(startTurn).not.toHaveBeenCalled()
  await server.close()
})

test('agent/list 仅签名入口可用，拒绝自报 Profile，写出前撤权不交付原目录', async () => {
  const method = 'agent/list'
  const plain = fixture()
  await plain.send({ id: 1, method: 'initialize', params: initialize })
  await plain.send({ method: 'initialized' })
  await plain.send({ id: 2, method, params: {} })
  expect(plain.frames.at(-1)).toMatchObject({
    id: 2,
    error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
  })
  await plain.server.close()

  const frames: JsonRpcMessage[] = []
  let allowed = true
  let reads = 0
  const { send, session, server, createThread, startTurn } = fixture(
    {},
    {
      async listAgents(caller, params, options) {
        reads++
        expect(caller).toEqual({
          type: 'connection',
          hostEpoch: 'host',
          session,
        })
        expect(params).toEqual({})
        expect(options.signal?.aborted).toBe(false)
        return {
          ok: true,
          value: {
            data: {
              builtins: ['native-workspace-read'],
              catalogRevision: 0,
              experts: [],
            },
            canDeliver: () => allowed,
          },
        }
      },
      send(message, replace) {
        if (replace) allowed = false
        frames.push(replace?.() ?? message)
        return true
      },
    },
  )
  await send({ id: 1, method: 'initialize', params: initialize })
  await send({ method: 'initialized' })
  await send({ id: 2, method, params: { profileId: 'untrusted' } })
  expect(frames.at(-1)).toMatchObject({ id: 2, error: { code: -32602 } })
  expect(reads).toBe(0)
  await send({ id: 3, method, params: {} })
  expect(reads).toBe(1)
  expect(frames.at(-1)).toMatchObject({
    id: 3,
    error: { data: { code: 'STALE_RESOURCE' } },
  })
  expect(JSON.stringify(frames)).not.toContain('native-workspace-read')
  expect(createThread).not.toHaveBeenCalled()
  expect(startTurn).not.toHaveBeenCalled()
  await server.close()
})

test('技能明细只走签名入口，原版本在写出前失效时替换响应，不创建任务', async () => {
  const method = 'agent/expert/skills/read'
  const params = { expertId: 'knowledge', expertRevision: crypto.randomUUID() }
  const request = { id: 2, method, params }
  const plain = fixture()
  await plain.send({ id: 1, method: 'initialize', params: initialize })
  await plain.send({ method: 'initialized' })
  await plain.send(request)
  expect(plain.frames.at(-1)).toMatchObject({
    id: 2,
    error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
  })
  await plain.server.close()

  const frames: JsonRpcMessage[] = []
  let allowed = true
  let reads = 0
  const { send, session, server, createThread, startTurn } = fixture(
    {},
    {
      async readExpertSkills(caller, target, options) {
        reads++
        expect(caller).toEqual({
          type: 'connection',
          hostEpoch: 'host',
          session,
        })
        expect(target).toEqual(params)
        expect(options.signal?.aborted).toBe(false)
        return {
          ok: true,
          value: {
            data: {
              ...params,
              catalogRevision: 2,
              skills: [{ name: 'Read', description: 'private', tags: [] }],
            },
            canDeliver: () => allowed,
          },
        }
      },
      send(message, replace) {
        if (replace) allowed = false
        frames.push(replace?.() ?? message)
        return true
      },
    },
  )
  await send({ id: 1, method: 'initialize', params: initialize })
  await send({ method: 'initialized' })
  await send({ ...request, params: { ...params, profileId: 'other' } })
  expect(frames.at(-1)).toMatchObject({ id: 2, error: { code: -32602 } })
  expect(reads).toBe(0)
  await send({ ...request, id: 3 })
  expect(reads).toBe(1)
  expect(frames.at(-1)).toMatchObject({
    id: 3,
    error: { data: { code: 'STALE_RESOURCE' } },
  })
  expect(JSON.stringify(frames)).not.toContain('private')
  expect(createThread).not.toHaveBeenCalled()
  expect(startTurn).not.toHaveBeenCalled()
  await server.close()
})

const watchAgents = { id: 'agents', method: 'agent/list/watch', params: {} }
const discovering = { status: 'discovering', catalogRevision: 0 } as const
const published = { status: 'ready', catalogRevision: 1 } as const

test('专家管理需独立签名控制和订阅能力，管理快照写出前复核，拒绝客户端附带路由', async () => {
  const previousDiscoveryId = crypto.randomUUID()
  const setting = {
    expertId: 'reports',
    configRevision: 'v1',
    enabled: true,
    revision: 0,
  }
  const read = { id: 2, method: 'agent/expert/settings/read', params: {} }
  const set = {
    id: 3,
    method: 'agent/expert/enabled/set',
    params: {
      afterDiscoveryId: previousDiscoveryId,
      expertId: 'reports',
      configRevision: 'v1',
      enabled: false,
      expectedRevision: 0,
    },
  }
  const receipt = {
    ...setting,
    enabled: false,
    revision: 1,
    previousDiscoveryId,
    discoveryId: crypto.randomUUID(),
  }
  const write = mock<NonNullable<HarnessAppPeer['setExpertEnabled']>>(
    async () => ({ ok: true, value: receipt }),
  )
  let current = true
  const controls = {
    watchDiscovery: async () => denied,
    readExpertSettings: async () => ({
      ok: true as const,
      value: {
        data: { discoveryId: previousDiscoveryId, items: [setting] },
        canDeliver: () => current,
      },
    }),
    setExpertEnabled: write,
  }
  for (const peer of [
    {},
    {
      ...controls,
      transport: {
        kind: 'websocket' as const,
        subscriptions: false,
        maxMessageBytes: 1024,
        maxSubscriptionsPerConnection: 0,
      },
    },
  ]) {
    const plain = fixture({}, peer)
    await plain.send({ id: 1, method: 'initialize', params: initialize })
    await plain.send({ method: 'initialized' })
    for (const request of [read, set]) {
      await plain.send(request)
      expect(plain.frames.at(-1)).toMatchObject({
        error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
      })
    }
    await plain.server.close()
  }
  const { send, frames, server } = fixture({}, controls)
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    await send(read)
    expect(frames.at(-1)).toMatchObject({ result: { items: [setting] } })
    current = false
    await send(read)
    expect(frames.at(-1)).toMatchObject({
      error: { data: { code: 'STALE_RESOURCE' } },
    })
    await send({
      ...set,
      params: { ...set.params, cardUrl: 'https://untrusted.invalid' },
    })
    expect(write).not.toHaveBeenCalled()
    await send(set)
    expect(frames.at(-1)).toMatchObject({ result: receipt })
    expect(write).toHaveBeenCalledTimes(1)
  } finally {
    await server.close()
  }
})

test('刷新要求签名观察控制，拒绝普通连接和自报配置，批次观察与旧目录观察共用名额', async () => {
  const previousDiscoveryId = crypto.randomUUID()
  const receipt = { previousDiscoveryId, discoveryId: crypto.randomUUID() }
  const refresh = {
    method: 'agent/discovery/refresh',
    id: 2,
    params: { afterDiscoveryId: previousDiscoveryId },
  }
  const watch = { method: 'agent/discovery/watch', id: 3, params: {} }
  const plain = fixture()
  await plain.send({ id: 1, method: 'initialize', params: initialize })
  await plain.send({ method: 'initialized' })
  for (const request of [refresh, watch]) {
    await plain.send(request)
    expect(plain.frames.at(-1)).toMatchObject({
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
  }
  await plain.server.close()
  const detach = Promise.withResolvers<void>()
  const observed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const start = mock<NonNullable<HarnessAppPeer['refreshAgents']>>(
    async () => ({ ok: true, value: receipt }),
  )
  const failed = { ...receipt, status: 'failed', catalogRevision: 5 } as const
  const { send, frames, server, session } = fixture(
    {},
    {
      refreshAgents: start,
      watchAgents: async () => denied,
      async watchDiscovery(_caller, _params, notify) {
        notify(failed)
        notify(failed)
        observed.resolve()
        await release.promise
        return {
          ok: true,
          value: {
            data: { ...failed, status: 'discovering' },
            unsubscribe: () => detach.resolve(),
          },
        }
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    await send({ ...refresh, params: { ...refresh.params, cardUrl: 'secret' } })
    expect(frames.at(-1)).toMatchObject({ error: { code: -32602 } })
    expect(start).not.toHaveBeenCalled()
    await send(refresh)
    expect(start.mock.calls[0]?.[0]).toEqual({
      type: 'connection',
      hostEpoch: 'host',
      session,
    })
    expect(frames.at(-1)).toMatchObject({ result: receipt })
    const pending = send(watch)
    await observed.promise
    await send(watchAgents)
    expect(frames.at(-1)).toMatchObject({
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    release.resolve()
    await pending
    await detach.promise
    expect(frames.slice(-2)).toEqual([
      { jsonrpc: '2.0', id: 3, result: { ...failed, status: 'discovering' } },
      { jsonrpc: '2.0', method: 'agent/discovery/changed', params: failed },
    ])
    await send(watchAgents)
    expect(frames.at(-1)).toMatchObject({
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
  } finally {
    release.resolve()
    await server.close()
  }
})

test('目录观察仅签名且支持订阅的连接可用，拒绝自报目标和未授权读取', async () => {
  const watch = mock(async () => denied)
  for (const peer of [
    {},
    {
      watchAgents: watch,
      transport: {
        kind: 'websocket' as const,
        subscriptions: false,
        maxMessageBytes: 1024,
        maxSubscriptionsPerConnection: 0,
      },
    },
  ]) {
    const plain = fixture({}, peer)
    await plain.send({ id: 1, method: 'initialize', params: initialize })
    await plain.send({ method: 'initialized' })
    await plain.send(watchAgents)
    expect(plain.frames.at(-1)).toMatchObject({
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
    await plain.server.close()
  }
  const signed = fixture({}, { watchAgents: watch })
  await signed.send({ id: 1, method: 'initialize', params: initialize })
  await signed.send({ method: 'initialized' })
  await signed.send({ ...watchAgents, params: { profileId: 'other' } })
  expect(signed.frames.at(-1)).toMatchObject({ error: { code: -32602 } })
  expect(watch).not.toHaveBeenCalled()
  for (let i = 0; i < 2; i++) {
    await signed.send(watchAgents)
    expect(signed.frames.at(-1)).toMatchObject({
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
  }
  expect(watch).toHaveBeenCalledTimes(2)
  await signed.server.close()
})

test('目录观察在核权前占位，回执先于原子发布，交付后归还共享名额', async () => {
  const entered = Promise.withResolvers<void>()
  const acknowledge = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const detached = Promise.withResolvers<void>()
  const unsubscribe = mock(() => detached.resolve())
  const grant = mock(() => () => {})
  const frames: JsonRpcMessage[] = []
  let changed!: (hint: AgentListChanged) => void
  const { server, send, session } = fixture(
    {},
    {
      workspaceRead: workspaceWithWatch(grant),
      browserTurn: {
        createThread: async () => denied,
        start: async () => denied,
        watchDelegation: async () => denied,
      },
      async watchAgents(caller, params, notify, { signal }) {
        expect(caller).toEqual({
          type: 'connection',
          hostEpoch: 'host',
          session,
        })
        expect(params).toEqual({})
        expect(signal?.aborted).toBe(false)
        changed = notify
        return { ok: true, value: { data: discovering, unsubscribe } }
      },
      async send(frame) {
        if (frame.id === 'agents') {
          entered.resolve()
          await acknowledge.promise
        }
        frames.push(frame)
        if (frame.method === 'agent/list/changed') {
          delivered.resolve()
          await release.promise
        }
        return true
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    const pending = send(watchAgents)
    await entered.promise
    changed(published)
    changed({ status: 'failed', catalogRevision: 0 })
    expect(frames).toHaveLength(1)
    for (const conflict of [
      { ...watchAgents, id: 2 },
      observeRequest,
      {
        id: 3,
        method: 'thread/subscribe',
        params: { threadId: 'thread', afterSeq: 0 },
      },
      { id: 4, method: 'workspace/read/grant/watch' },
    ]) {
      await send(conflict)
      expect(frames.at(-1)).toMatchObject({
        id: conflict.id,
        error: { data: { code: 'HOST_UNAVAILABLE' } },
      })
    }
    acknowledge.resolve()
    await pending
    await delivered.promise
    expect(frames.slice(-2)).toEqual([
      { jsonrpc: '2.0', id: 'agents', result: discovering },
      { jsonrpc: '2.0', method: 'agent/list/changed', params: published },
    ])
    await send({ id: 5, method: 'workspace/read/grant/watch' })
    expect(grant).not.toHaveBeenCalled()
    release.resolve()
    await detached.promise
    await send({ id: 6, method: 'workspace/read/grant/watch' })
    expect(grant).toHaveBeenCalledTimes(1)
    await send(watchAgents)
    expect(frames.at(-1)).toMatchObject({
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    changed(published)
    expect(
      frames.filter((frame) => frame.method === 'agent/list/changed'),
    ).toHaveLength(1)
  } finally {
    acknowledge.resolve()
    release.resolve()
    await server.close()
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

test.each(['disconnect', 'rejected', 'invalid'] as const)(
  '目录观察 %s 在途关闭或提示异常均回收监听',
  async (mode) => {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const detached = Promise.withResolvers<void>()
    const unsubscribe = mock(() => detached.resolve())
    let notify!: (hint: AgentListChanged) => void
    const changed = mock(() => false)
    const { send, connection, server } = fixture(
      {},
      {
        async watchAgents(_caller, _params, callback) {
          notify = callback
          entered.resolve()
          await resume.promise
          return { ok: true, value: { data: discovering, unsubscribe } }
        },
        send: (frame) => frame.method !== 'agent/list/changed' || changed(),
      },
    )
    try {
      await send({ id: 1, method: 'initialize', params: initialize })
      await send({ method: 'initialized' })
      const pending = send(watchAgents)
      await entered.promise
      const closing = mode === 'disconnect' && connection.disconnect()
      resume.resolve()
      await pending
      notify(
        mode === 'invalid'
          ? { status: 'ready', catalogRevision: 0 }
          : published,
      )
      await detached.promise
      await closing
      expect(changed).toHaveBeenCalledTimes(mode === 'rejected' ? 1 : 0)
    } finally {
      resume.resolve()
      await server.close()
    }
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  },
)

test('委派查询仅交付签名控制器，断开只取消本次读取并丢弃迟到结果', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const params = { threadId: 'thread', turnId: 'root', acceptedSeq: 2 }
  const method = 'browser/turn/delegation/read'
  const readTurn = mock(async () => denied)
  const { server, connection, send, frames } = fixture(
    { readTurn },
    {
      browserTurn: {
        createThread: async () => denied,
        start: async () => denied,
        async readDelegation(target, { signal }) {
          expect(target).toEqual(params)
          if (!signal) throw new Error('签名查询必须绑定连接')
          entered.resolve(signal)
          await release.promise
          return {
            ok: true,
            value: { ...target, throughSeq: 3, delegation: null },
          }
        },
      },
    },
  )
  await send({ id: 1, method: 'initialize', params: initialize })
  await send({ method: 'initialized' })
  await send({ id: 2, method, params: { ...params, childTurnId: 'other' } })
  expect(frames.at(-1)).toMatchObject({ id: 2, error: { code: -32602 } })
  const waiting = send({ id: 3, method, params })
  const signal = await entered.promise
  const closing = connection.disconnect()
  expect(signal.aborted).toBe(true)
  release.resolve()
  await Promise.all([waiting, closing, server.close()])
  expect(frames).toHaveLength(2)
  expect(readTurn).not.toHaveBeenCalled()
})

const observeRequest = {
  id: 'observe',
  method: 'browser/turn/delegation/watch',
  params: { threadId: 'root', turnId: 'original', acceptedSeq: 3 },
}

test('委派观察独占一个订阅名额，回执先于提示，背压合并，结束后归还名额', async () => {
  const started = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  const first = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const close = mock(async () => closed.resolve())
  const frames: JsonRpcMessage[] = []
  let notify!: (hint: BrowserTurnDelegationWatchResult) => void
  const grant = mock(() => () => {})
  const { server, send } = fixture(
    {},
    {
      workspaceRead: workspaceWithWatch(grant),
      browserTurn: {
        createThread: async () => denied,
        start: async () => denied,
        async watchDelegation(params, changed) {
          expect(params).toEqual(observeRequest.params)
          notify = changed
          return { ok: true, value: { close } }
        },
      },
      async send(frame) {
        if (frame.id === 'observe') {
          started.resolve()
          await ready.promise
        }
        frames.push(frame)
        if (frame.method === 'browser/turn/delegation/changed') {
          first.resolve()
          await release.promise
        }
        return true
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    const observing = send(observeRequest)
    await started.promise
    notify({ status: 'watching' })
    notify({ status: 'watching' })
    expect(frames).toHaveLength(1)
    for (const conflict of [
      {
        ...observeRequest,
        id: 2,
        params: { ...observeRequest.params, turnId: 'other' },
      },
      { id: 3, method: 'workspace/read/grant/watch' },
      {
        id: 4,
        method: 'thread/subscribe',
        params: { threadId: 'thread', afterSeq: 0 },
      },
    ]) {
      await send(conflict)
      expect(frames.at(-1)).toMatchObject({
        id: conflict.id,
        error: { data: { code: 'HOST_UNAVAILABLE' } },
      })
    }
    expect(grant).not.toHaveBeenCalled()
    ready.resolve()
    await observing
    await first.promise
    notify({ status: 'watching' })
    notify({ status: 'ended' })
    notify({ status: 'watching' })
    expect(frames.slice(-2)).toEqual([
      { jsonrpc: '2.0', id: 'observe', result: { status: 'watching' } },
      {
        jsonrpc: '2.0',
        method: 'browser/turn/delegation/changed',
        params: { status: 'watching' },
      },
    ])
    release.resolve()
    await closed.promise
    await Bun.sleep(0)
    expect(frames.at(-1)).toEqual({
      jsonrpc: '2.0',
      method: 'browser/turn/delegation/changed',
      params: { status: 'ended' },
    })
    await send({ id: 5, method: 'workspace/read/grant/watch' })
    expect(grant).toHaveBeenCalledTimes(1)
    notify({ status: 'watching' })
    await Bun.sleep(0)
    expect(frames.at(-1)).toMatchObject({
      id: 5,
      result: { status: 'watching' },
    })
  } finally {
    ready.resolve()
    release.resolve()
    await server.close()
  }
  expect(close).toHaveBeenCalledTimes(1)
})

test.each(['invalid', 'injected-id', 'failed', 'blocked'] as const)(
  '委派观察失效或提示不能交付时终止连接并释放监听 %s',
  async (mode) => {
    const close = mock(async () => {})
    let changed!: (hint: BrowserTurnDelegationWatchResult) => void
    let fail!: () => void
    const sendHint = mock(() => false)
    const signed = fixture(
      {},
      {
        browserTurn: {
          createThread: async () => denied,
          start: async () => denied,
          async watchDelegation(_params, notify, failed) {
            changed = notify
            fail = failed
            return { ok: true, value: { close } }
          },
        },
        send(frame) {
          return frame.method === 'browser/turn/delegation/changed'
            ? sendHint()
            : true
        },
      },
    )
    try {
      await signed.send({ id: 1, method: 'initialize', params: initialize })
      await signed.send({ method: 'initialized' })
      await signed.send(observeRequest)
      const malformed = {
        status: 'watching',
        childThreadId: 'private',
      } as const
      if (mode === 'failed') fail()
      else if (mode === 'injected-id')
        changed({ status: 'watching', watchId: crypto.randomUUID() })
      else changed(mode === 'invalid' ? malformed : { status: 'watching' })
      await Bun.sleep(0)
      expect(close).toHaveBeenCalledTimes(1)
      changed({ status: 'ended' })
      await Bun.sleep(0)
      expect(sendHint).toHaveBeenCalledTimes(mode === 'blocked' ? 1 : 0)
    } finally {
      await signed.server.close()
    }
  },
)

test('委派准备期间断线释放迟到句柄，未签名或名额已满时不能进入观察', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<void>()
  const close = mock(async () => {})
  const ordinary = fixture()
  const signed = fixture(
    {},
    {
      browserTurn: {
        createThread: async () => denied,
        start: async () => denied,
        async watchDelegation(_params, changed, _fail, { signal }) {
          if (!signal) throw new Error('缺少断线信号')
          entered.resolve(signal)
          await late.promise
          changed({ status: 'watching' })
          return { ok: true, value: { close } }
        },
      },
    },
  )
  try {
    for (const page of [ordinary, signed]) {
      await page.send({ id: 1, method: 'initialize', params: initialize })
      await page.send({ method: 'initialized' })
    }
    await ordinary.send(observeRequest)
    expect(ordinary.frames.at(-1)).toMatchObject({
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
    const request = signed.send(observeRequest)
    const signal = await entered.promise
    await signed.send({ ...observeRequest, id: 'second' })
    expect(signed.frames.at(-1)).toMatchObject({
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    const closing = signed.connection.disconnect()
    expect(signal.aborted).toBe(true)
    late.resolve()
    await Promise.all([request, closing])
    expect(signed.frames).toHaveLength(2)
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    late.resolve()
    await Promise.all([ordinary.server.close(), signed.server.close()])
  }
})

test('网页摘要取消缺少签名入口时不回落到通用或工作区取消', async () => {
  const interruptTurn = mock(async () => denied)
  const { server, send, frames } = fixture(
    { interruptTurn },
    { workspaceRead: { ...workspaceWithWatch(() => () => {}), interruptTurn } },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    await send({
      id: 2,
      method: 'browser/turn/interrupt',
      params: { threadId: 'thread', turnId: 'root', acceptedSeq: 2 },
    })
    expect(frames.at(-1)).toMatchObject({
      id: 2,
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
    expect(interruptTurn).not.toHaveBeenCalled()
  } finally {
    await server.close()
  }
})

test('普通请求占满时签名根取消仍可用，并与通用取消共用唯一控制名额', async () => {
  const release = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const readThread = mock(async () => {
    await release.promise
    return denied
  })
  const target = { threadId: 'thread', turnId: 'root' }
  const result = { ...target, status: 'cancelling', throughSeq: 4 } as const
  const interrupt = mock(async () => {
    entered.resolve()
    await release.promise
    return { ok: true, value: result } as const
  })
  const { server, send, frames } = fixture(
    { readThread },
    {
      browserTurn: {
        createThread: async () => denied,
        start: async () => denied,
        interrupt,
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    const reads = [2, 3, 4, 5].map((id) =>
      send({ id, method: 'thread/read', params: { threadId: 'thread' } }),
    )
    const params = { ...target, acceptedSeq: 2 }
    const waiting = send({ id: 6, method: 'browser/turn/interrupt', params })
    await entered.promise
    expect(readThread).toHaveBeenCalledTimes(4)
    expect(interrupt).toHaveBeenCalledWith(params)
    await send({ id: 7, method: 'turn/interrupt', params: target })
    expect(frames.at(-1)).toMatchObject({
      id: 7,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    release.resolve()
    await Promise.all([...reads, waiting])
    expect(frames).toContainEqual({ jsonrpc: '2.0', id: 6, result })
  } finally {
    release.resolve()
    await server.close()
  }
})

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

test('工作区观察按本连接和实例归还名额，旧退订、跨连接及旧变化都不影响新订阅', async () => {
  const listeners: (() => void)[] = []
  const detach = mock(() => {})
  const workspaceRead = workspaceWithWatch((notify) => {
    listeners.push(notify)
    return detach
  })
  const a = fixture({}, { workspaceRead })
  const b = fixture({}, { workspaceRead })
  let id = 1
  async function watch(peer: typeof a) {
    await peer.send({
      id: ++id,
      method: 'workspace/read/grant/watch',
      params: { releasable: true },
    })
    const result = peer.frames.at(-1)?.result as {
      status: string
      watchId: string
    }
    expect(result.status).toBe('watching')
    expect(result.watchId).toBeString()
    return result.watchId
  }
  async function release(peer: typeof a, watchId: string, status: string) {
    await peer.send({
      id: ++id,
      method: 'workspace/read/grant/unwatch',
      params: { watchId },
    })
    expect(peer.frames.at(-1)).toMatchObject({ result: { status } })
  }
  try {
    for (const peer of [a, b]) {
      await peer.send({ id: 1, method: 'initialize', params: initialize })
      await peer.send({ method: 'initialized' })
    }
    const first = await watch(a)
    const other = await watch(b)
    await release(b, first, 'not_found')
    await a.send({ id: ++id, method: 'workspace/read/grant/watch' })
    expect(a.frames.at(-1)).toMatchObject({
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(detach).not.toHaveBeenCalled()
    await release(a, first, 'unsubscribed')
    const next = await watch(a)
    expect(next).not.toBe(first)
    await release(a, first, 'not_found')
    const before = a.frames.length
    expect(listeners).toHaveLength(3)
    listeners[0]?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(a.frames.length).toBe(before)
    listeners[2]?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(a.frames.at(-1)).toEqual({
      jsonrpc: '2.0',
      method: 'workspace/read/grant/changed',
    })
    await release(a, next, 'unsubscribed')
    await release(b, other, 'unsubscribed')
    expect(detach).toHaveBeenCalledTimes(3)
  } finally {
    await Promise.all([a.server.close(), b.server.close()])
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

test('注册和候选仅在签名批次观察可用时开放，两个快照都在交付前核权', async () => {
  const previousDiscoveryId = crypto.randomUUID()
  const candidate = { expertId: 'archive', configRevision: 'v1' }
  const requestId = crypto.randomUUID()
  const params = {
    ...candidate,
    requestId,
    afterDiscoveryId: previousDiscoveryId,
  }
  const receipt = {
    ...candidate,
    requestId,
    previousDiscoveryId,
    discoveryId: crypto.randomUUID(),
  }
  const read = { id: 2, method: 'agent/expert/candidates/read', params: {} }
  const lookup = { id: 3, method: 'agent/expert/registration/read', params }
  const register = { id: 4, method: 'agent/expert/register', params }
  const ref = { ...candidate, registrationId: receipt.discoveryId }
  const removeTarget = {
    ...ref,
    requestId: crypto.randomUUID(),
    expectedRevision: 0,
  }
  const removeReceipt = {
    ...removeTarget,
    previousDiscoveryId: ref.registrationId,
    discoveryId: crypto.randomUUID(),
  }
  const list = { id: 5, method: 'agent/expert/registration/list', params: {} }
  const remove = {
    id: 6,
    method: 'agent/expert/unregister',
    params: { ...removeTarget, afterDiscoveryId: ref.registrationId },
  }
  const check = { ...remove, id: 7, method: 'agent/expert/unregistration/read' }
  const next = { ...ref, targetConfigRevision: 'next' }
  const choices = {
    id: 8,
    method: 'agent/expert/config/candidates/read',
    params: {},
  }
  const change = {
    id: 9,
    method: 'agent/expert/config/change',
    params: { ...remove.params, ...next },
  }
  const changed = {
    ...change,
    id: 10,
    method: 'agent/expert/config/change/read',
  }
  const configReceipt = { ...removeReceipt, ...next }
  const apply = mock(async () => ({ ok: true as const, value: configReceipt }))
  const unregister = mock(async () => ({
    ok: true as const,
    value: removeReceipt,
  }))
  let current = true
  const write = mock<
    NonNullable<HarnessAppPeer['expertRegistration']>['register']
  >(async () => ({ ok: true, value: receipt }))
  const expertRegistration: NonNullable<HarnessAppPeer['expertRegistration']> =
    {
      candidates: async () => ({
        ok: true,
        value: {
          data: {
            discoveryId: previousDiscoveryId,
            discovering: false,
            items: [candidate],
          },
          canDeliver: () => current,
        },
      }),
      read: async () => ({
        ok: true,
        value: { data: { receipt }, canDeliver: () => current },
      }),
      register: write,
      config: {
        candidates: async () => ({
          ok: true,
          value: {
            data: { discoveryId: ref.registrationId, items: [next] },
            canDeliver: () => current,
          },
        }),
        change: apply,
        read: async () => ({
          ok: true,
          value: {
            data: { receipt: configReceipt },
            canDeliver: () => current,
          },
        }),
      },
      removal: {
        list: async () => ({
          ok: true,
          value: {
            data: { discoveryId: ref.registrationId, items: [ref] },
            canDeliver: () => current,
          },
        }),
        unregister,
        read: async () => ({
          ok: true,
          value: {
            data: { receipt: removeReceipt },
            canDeliver: () => current,
          },
        }),
      },
    }
  const watchDiscovery = async () => denied
  for (const peer of [
    { watchDiscovery },
    { expertRegistration },
    {
      watchDiscovery,
      expertRegistration,
      transport: {
        kind: 'websocket' as const,
        subscriptions: false,
        maxMessageBytes: 2048,
        maxSubscriptionsPerConnection: 0,
      },
    },
  ]) {
    const f = fixture({}, peer)
    try {
      await f.send({ id: 1, method: 'initialize', params: initialize })
      await f.send({ method: 'initialized' })
      for (const req of [
        read,
        lookup,
        register,
        list,
        remove,
        check,
        choices,
        change,
        changed,
      ]) {
        await f.send(req)
        expect(f.frames.at(-1)).toMatchObject({
          error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
        })
      }
    } finally {
      await f.server.close()
    }
  }
  const { send, frames, server } = fixture(
    {},
    { watchDiscovery, expertRegistration },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    await send(read)
    expect(frames.at(-1)).toMatchObject({ result: { items: [candidate] } })
    await send({
      ...register,
      params: { ...params, endpoints: ['https://outside.invalid/'] },
    })
    expect(frames.at(-1)).toMatchObject({ error: { code: -32602 } })
    expect(write).not.toHaveBeenCalled()
    await send(register)
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]?.[1]).toEqual(params)
    expect(frames.at(-1)).toMatchObject({ result: receipt })
    await send(lookup)
    expect(frames.at(-1)).toMatchObject({ result: { receipt } })
    await send(list)
    expect(frames.at(-1)).toMatchObject({ result: { items: [ref] } })
    await send({ ...remove, params: { ...remove.params, profileId: 'x' } })
    expect(frames.at(-1)).toMatchObject({ error: { code: -32602 } })
    expect(unregister).not.toHaveBeenCalled()
    await send(remove)
    expect(unregister).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)).toMatchObject({ result: removeReceipt })
    await send(check)
    expect(frames.at(-1)).toMatchObject({ result: { receipt: removeReceipt } })
    await send(choices)
    expect(frames.at(-1)).toMatchObject({ result: { items: [next] } })
    await send({
      ...change,
      params: { ...change.params, cardUrl: 'https://forbidden.invalid' },
    })
    expect(frames.at(-1)).toMatchObject({ error: { code: -32602 } })
    expect(apply).not.toHaveBeenCalled()
    await send(change)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)).toMatchObject({ result: configReceipt })
    await send(changed)
    expect(frames.at(-1)).toMatchObject({ result: { receipt: configReceipt } })
    current = false
    for (const req of [read, lookup, list, check, choices, changed]) {
      await send(req)
      expect(frames.at(-1)).toMatchObject({
        error: { data: { code: 'STALE_RESOURCE' } },
      })
    }
  } finally {
    await server.close()
  }
})

const historyWatch = {
  id: 'watch-root',
  method: 'history/watch',
  params: { threadId: 'root', throughSeq: 4 },
}
type OpenHistory = NonNullable<HarnessAppPeer['watchHistory']>

test('历史观察与既有订阅共享容量，先发回执，合并背压提示，撤权后归还名额', async () => {
  const ready = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const first = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const close = mock(async () => {})
  const grant = mock(() => () => {})
  let notify: Parameters<OpenHistory>[2] = () => {}
  const frames: JsonRpcMessage[] = []
  const watchHistory = mock<OpenHistory>(async (caller, params, changed) => {
    expect(caller.session.profileId).toBe('trusted')
    expect(params).toEqual(historyWatch.params)
    notify = changed
    notify({ status: 'changed' })
    return { ok: true, value: { close } }
  })
  const { server, send } = fixture(
    {},
    {
      workspaceRead: workspaceWithWatch(grant),
      watchHistory,
      async send(frame) {
        if (frame.id === 'watch-root') {
          started.resolve()
          await ready.promise
        }
        frames.push(frame)
        if (frame.method === 'history/changed') {
          first.resolve()
          await release.promise
        }
        return true
      },
    },
  )
  try {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
    const opening = send(historyWatch)
    await started.promise
    expect(frames).toHaveLength(1)
    for (const op of [
      {
        ...historyWatch,
        id: 2,
        params: { ...historyWatch.params, threadId: 'other' },
      },
      { id: 3, method: 'workspace/read/grant/watch' },
      {
        id: 4,
        method: 'thread/subscribe',
        params: { threadId: 'root', afterSeq: 4 },
      },
    ]) {
      await send(op)
      expect(frames.at(-1)).toMatchObject({
        id: op.id,
        error: { data: { code: 'HOST_UNAVAILABLE' } },
      })
    }
    expect(grant).not.toHaveBeenCalled()
    expect(watchHistory).toHaveBeenCalledTimes(1)
    ready.resolve()
    await opening
    await first.promise
    notify({ status: 'changed' })
    notify({ status: 'unavailable' })
    notify({ status: 'changed' })
    release.resolve()
    await Bun.sleep(0)
    expect(frames.slice(-3)).toEqual([
      { jsonrpc: '2.0', id: historyWatch.id, result: { status: 'watching' } },
      {
        jsonrpc: '2.0',
        method: 'history/changed',
        params: { status: 'changed' },
      },
      {
        jsonrpc: '2.0',
        method: 'history/changed',
        params: { status: 'unavailable' },
      },
    ])
    expect(close).toHaveBeenCalledTimes(1)
    await send({ id: 5, method: 'workspace/read/grant/watch' })
    expect(grant).toHaveBeenCalledTimes(1)
    await send(historyWatch)
    expect(frames.at(-1)).toMatchObject({
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
  } finally {
    ready.resolve()
    release.resolve()
    await server.close()
  }
  expect(close).toHaveBeenCalledTimes(1)
})

test('未签名、未公告订阅及未授权观察都不能交付通知，准备时断线释放迟到句柄', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const wait = Promise.withResolvers<void>()
  const close = mock(async () => {})
  const open = mock<OpenHistory>(
    async (_caller, _target, notify, _failed, { signal }) => {
      if (!signal) throw new Error('缺少断线信号')
      entered.resolve(signal)
      await wait.promise
      notify({ status: 'changed' })
      return { ok: true, value: { close } }
    },
  )
  for (const peer of [
    {},
    {
      watchHistory: open,
      transport: {
        kind: 'websocket' as const,
        subscriptions: false,
        maxSubscriptionsPerConnection: 0,
        maxMessageBytes: 1024,
      },
    },
  ]) {
    const page = fixture({}, peer)
    await page.send({ id: 1, method: 'initialize', params: initialize })
    await page.send({ method: 'initialized' })
    await page.send(historyWatch)
    expect(page.frames.at(-1)).toMatchObject({
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
    await page.server.close()
  }
  expect(open).not.toHaveBeenCalled()
  const page = fixture({}, { watchHistory: open })
  try {
    await page.send({ id: 1, method: 'initialize', params: initialize })
    await page.send({ method: 'initialized' })
    open.mockImplementationOnce(async (_caller, _target, notify) => {
      notify({ status: 'changed' })
      return denied
    })
    await page.send(historyWatch)
    expect(page.frames.at(-1)).toMatchObject({
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
    const request = page.send(historyWatch)
    const signal = await entered.promise
    const closing = page.connection.disconnect()
    expect(signal.aborted).toBe(true)
    wait.resolve()
    await Promise.all([request, closing])
    expect(page.frames).toHaveLength(2)
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    wait.resolve()
    await page.server.close()
  }
})

test('根目录与历史观察共享连接名额，先回执再提示，重复挂接被拒，失效后释放', async () => {
  type Watch = NonNullable<HarnessAppPeer['watchThreadList']>
  let emit: Parameters<Watch>[2] = () => {}
  const close = mock(async () => {})
  const open = mock<Watch>(async (caller, params, changed) => {
    expect(caller.session.subjectId).toBe('operator')
    expect(params).toEqual({})
    emit = changed
    changed({ status: 'changed' })
    changed({ status: 'changed' })
    return { ok: true, value: { close } }
  })
  const history = mock<OpenHistory>(async () => ({
    ok: true,
    value: { close },
  }))
  const page = fixture({}, { watchThreadList: open, watchHistory: history })
  const operation = { id: 'listing', method: 'thread/list/watch', params: {} }
  try {
    await page.send({ id: 1, method: 'initialize', params: initialize })
    await page.send({ method: 'initialized' })
    await page.send(operation)
    await Bun.sleep(0)
    expect(page.frames.slice(1)).toEqual([
      { jsonrpc: '2.0', id: 'listing', result: { status: 'watching' } },
      {
        jsonrpc: '2.0',
        method: 'thread/list/changed',
        params: { status: 'changed' },
      },
    ])
    for (const req of [{ ...operation, id: 'duplicate' }, historyWatch]) {
      await page.send(req)
      expect(page.frames.at(-1)).toMatchObject({
        id: req.id,
        error: { data: { code: 'HOST_UNAVAILABLE' } },
      })
    }
    expect(history).not.toHaveBeenCalled()
    emit({ status: 'unavailable' })
    emit({ status: 'changed' })
    await Bun.sleep(0)
    expect(page.frames.at(-1)).toMatchObject({
      method: 'thread/list/changed',
      params: { status: 'unavailable' },
    })
    expect(close).toHaveBeenCalledTimes(1)
    await page.send({ ...historyWatch, id: 'body' })
    expect(history).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
  } finally {
    await page.server.close()
  }
  expect(close).toHaveBeenCalledTimes(2)
})

test('专家任务定位首帧写出前撤权不泄露原请求，并释放名额供后继观察使用', async () => {
  const ref = { threadId: 'original', turnId: 'first', acceptedSeq: 3 }
  const target = {
    ...ref,
    expertId: 'reports',
    expertRevision: crypto.randomUUID(),
    clientRequestId: 'private-request',
    textDigest: 'a'.repeat(64),
  }
  const method = 'expert/turn/watch'
  const plain = fixture()
  const initializePeer = async ({ send }: typeof plain) => {
    await send({ id: 1, method: 'initialize', params: initialize })
    await send({ method: 'initialized' })
  }
  await initializePeer(plain)
  await plain.send({ id: 2, method, params: ref })
  expect(plain.frames.at(-1)).toMatchObject({
    error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
  })
  await plain.server.close()
  let current = true
  const close = mock(async () => {})
  const blocked = mock(async () => denied)
  const queued = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const frames: JsonRpcMessage[] = []
  const signed = fixture(
    {},
    {
      expertTurn: {
        capability: blocked,
        createThread: blocked,
        start: blocked,
        admission: blocked,
        read: blocked,
        respond: blocked,
        interrupt: blocked,
        async watch(caller, params, changed) {
          expect(caller.type).toBe('connection')
          expect(params).toEqual(ref)
          changed({ status: 'changed' })
          return {
            ok: true,
            value: { target, canDeliver: () => current, close },
          }
        },
      },
      async send(frame, replace) {
        if (replace) {
          queued.resolve()
          await release.promise
        }
        frames.push(replace?.() ?? frame)
        return true
      },
    },
  )
  try {
    await initializePeer(signed)
    const pending = signed.send({ id: 2, method, params: ref })
    await Promise.race([
      queued.promise,
      pending.then(() => {
        throw new Error('未进入首帧队列')
      }),
    ])
    current = false
    release.resolve()
    await pending
    expect(frames.at(-1)).toMatchObject({
      id: 2,
      error: { data: { code: 'STALE_RESOURCE' } },
    })
    expect(JSON.stringify(frames)).not.toContain(target.clientRequestId)
    expect(JSON.stringify(frames)).not.toContain('expert/turn/changed')
    expect(close).toHaveBeenCalledTimes(1)
    current = true
    await signed.send({ id: 3, method, params: ref })
    expect(frames).toContainEqual(
      expect.objectContaining({
        id: 3,
        result: { target, watchId: expect.any(String) },
      }),
    )
    expect(blocked).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    await signed.server.close()
  }
  expect(close).toHaveBeenCalledTimes(2)
})

test('未装配原生能力时拒绝后台读写、观察、上下文和产物，不借普通执行权限', async () => {
  const host = fixture()
  await host.send({ id: 1, method: 'initialize', params: initialize })
  await host.send({ method: 'initialized' })
  for (const { request } of Object.values({
    ...jobFixtures,
    ...workflowFixtures,
    ...inspectionFixtures,
  })) {
    await host.send(request)
    expect(host.frames.at(-1)).toMatchObject({
      id: request.id,
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
  }
  expect(host.startTurn).not.toHaveBeenCalled()
  expect(host.createThread).not.toHaveBeenCalled()
  await host.server.close()
})

test('交付前撤权按原请求替换诊断授权、上下文和产物分块，清空连接生命周期', async () => {
  const frames: JsonRpcMessage[] = []
  let life: AbortSignal | undefined
  let enabled = true
  const blocked = async () => denied
  function guarded<T>(data: T) {
    return Promise.resolve({
      ok: true as const,
      value: { data, canDeliver: () => enabled },
    })
  }
  const host = fixture(
    {},
    {
      inspection(signal) {
        life = signal
        return {
          'diagnostics/access': () =>
            guarded(
              inspectionResults['diagnostics/access'].parse(
                inspectionFixtures['diagnostics/access'].response.result,
              ),
            ),
          'context/read': () =>
            guarded(
              inspectionResults['context/read'].parse(
                inspectionFixtures['context/read'].response.result,
              ),
            ),
          'artifact/read': () =>
            guarded(
              inspectionResults['artifact/read'].parse(
                inspectionFixtures['artifact/read'].response.result,
              ),
            ),
          'artifact/release': () =>
            guarded(
              inspectionResults['artifact/release'].parse(
                inspectionFixtures['artifact/release'].response.result,
              ),
            ),
          'diagnostics/read': blocked,
          'diagnostics/export': blocked,
          'rollout/export': blocked,
        }
      },
      send(message, replace) {
        if (replace) enabled = false
        frames.push(replace?.() ?? message)
        return true
      },
    },
  )
  await host.send({ id: 1, method: 'initialize', params: initialize })
  await host.send({ method: 'initialized' })
  for (const { request } of Object.values(inspectionFixtures)) {
    enabled = true
    await host.send(request)
    expect(frames.at(-1)).toMatchObject({
      id: request.id,
      error: { data: { code: 'STALE_RESOURCE' } },
    })
    expect(enabled).toBe(false)
  }
  expect(JSON.stringify(frames)).not.toMatch(
    /thread-1|2349aaec|latestThroughSeq|e30=/,
  )
  expect(life?.aborted).toBe(false)
  await host.server.close()
  expect(life?.aborted).toBe(true)
})
