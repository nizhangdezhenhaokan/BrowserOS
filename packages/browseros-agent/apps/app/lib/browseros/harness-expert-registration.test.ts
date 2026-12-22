import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { AgentExpertRegistrationParams as Request } from '@browseros/harness-protocol/app/agent'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
} from '@browseros/harness-protocol/rpc/errors'

const identity = {
  hostEpoch: 'host',
  session: {
    profileId: 'profile',
    subjectId: 'user',
    connectionId: 'connection',
  },
  capabilities: { transport: { subscriptions: true } },
}
const scope = JSON.stringify({
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'user',
})
const first = crypto.randomUUID()
const next = crypto.randomUUID()
const entry = { expertId: 'reports', configRevision: 'trusted.v1' }
const target = { scope, ...entry, afterDiscoveryId: first }
const listing = { discoveryId: first, items: [entry], discovering: false }
const list = 'agent/expert/candidates/read'
const write = 'agent/expert/register'
const read = 'agent/expert/registration/read'
const registry = new Map<string, unknown>()
const save = mock(async (key: string, value: unknown) => {
  registry.set(key, structuredClone(value))
})
const load = mock(async (key: string) => structuredClone(registry.get(key)))
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: load,
    setItem: save,
    removeItem: async (key: string) => {
      registry.delete(key)
    },
  },
}))
const receipt = (original: Request) => ({
  expertId: original.expertId,
  configRevision: original.configRevision,
  requestId: original.requestId,
  previousDiscoveryId: original.afterDiscoveryId,
  discoveryId: next,
})
const request = mock(
  async (method: string, params: Request): Promise<unknown> => {
    if (method === list) return listing
    if (method === write) return receipt(params)
    if (method === read) return { receipt: receipt(params) }
    if (method === 'agent/discovery/watch')
      return {
        discoveryId: next,
        previousDiscoveryId: first,
        catalogRevision: 1,
        status: 'ready',
      }
    if (method === 'agent/list')
      return { catalogRevision: 1, builtins: ['orchestrator'], experts: [] }
    throw new Error(method)
  },
)
const connect = mock(async () => identity)
const closed: ReturnType<typeof mock>[] = []
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: () => {
    const connection = new AbortController()
    const close = mock(() => connection.abort())
    closed.push(close)
    return { connect, request, close, connectionSignal: connection.signal }
  },
}))
const { harnessExpertRegistration: actions } = await import(
  './harness-expert-registration'
)
const original = ['navigator', 'chrome'].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
)
const error = (code: string) =>
  new JsonRpcResponseError({
    code: HARNESS_RPC_ERROR_CODE,
    message: 'private',
    data: { code, retryable: false },
  })
const methods = () => request.mock.calls.map(([method]) => method)
const signal = () => new AbortController().signal
const register = (s = signal()) => actions.register(target, s)
const success = { state: 'registered', expert: entry } as const
const regular = mock(async () => ({ incognito: false }))
beforeEach(() => {
  let queue = Promise.resolve<unknown>(null)
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      extension: { inIncognitoContext: false },
      windows: { getCurrent: regular },
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: (_name: string, ...args: unknown[]) => {
          const cb = args.at(-1) as () => Promise<unknown>
          queue = queue.then(cb, cb)
          return queue
        },
      },
    },
  })
})
afterEach(() => {
  for (const [name, previous] of original) {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  }
  for (const close of closed) expect(close).toHaveBeenCalledTimes(1)
  closed.length = 0
  registry.clear()
  mock.clearAllMocks()
})

test('只读候选不触发注册，确认后只发送原版本与批次，跨页提示无身份或专家内容', async () => {
  expect(await actions.read(signal())).toEqual({
    state: 'ready',
    scope,
    candidates: listing,
  })
  expect(request.mock.calls[0]?.[0]).toBe(list)
  expect<unknown>(request.mock.calls[0]?.[1]).toEqual({})
  expect(save).not.toHaveBeenCalled()
  const broadcast = Promise.withResolvers<unknown>()
  const channel = new BroadcastChannel('browseros.harness.expert-discovery')
  channel.onmessage = (event) => broadcast.resolve(event.data)
  try {
    expect(await register()).toEqual(success)
    expect(await broadcast.promise).toEqual({ afterDiscoveryId: first })
  } finally {
    channel.close()
  }
  const original = request.mock.calls[1]?.[1]
  assert(original)
  expect(original).toEqual({
    ...entry,
    requestId: expect.any(String),
    afterDiscoveryId: first,
  })
  expect(save.mock.calls[0]?.[1]).toEqual(original)
  expect(methods()).toEqual([list, write])
  expect(registry.size).toBe(0)
})

test('两页竞争只写一次，第二页只得到原请求。旧回调不能清掉后来登记', async () => {
  const started = Promise.withResolvers<Request>()
  const response = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(async (_method, params) => {
    started.resolve(params)
    return response.promise
  })
  const firstPage = register()
  const other = register()
  const original = await started.promise
  try {
    expect(await other).toMatchObject({
      state: 'pending',
      original: { request: original },
    })
    expect(methods()).toEqual([write])
    const newer = { ...original, requestId: crypto.randomUUID() }
    registry.set([...registry.keys()][0] as string, newer)
    response.resolve(receipt(original))
    expect(await firstPage).toEqual(success)
    expect([...registry.values()]).toEqual([newer])
  } finally {
    response.resolve(receipt(original))
  }
})

test('写出后断线换票只查原键，网络失败没有第二次注册', async () => {
  request.mockRejectedValueOnce(new Error('socket lost'))
  expect(await register()).toEqual(success)
  expect(methods()).toEqual([write, read])
  expect(request.mock.calls[0]?.[1]).toEqual(request.mock.calls[1]?.[1])
  expect(registry.size).toBe(0)
  expect(connect).toHaveBeenCalledTimes(2)
})

test('卸载后保留原键，不把记录发给另一主体，Host 重启仍能核对', async () => {
  const view = new AbortController()
  request.mockImplementationOnce(async () => {
    view.abort()
    throw new Error('gone')
  })
  await expect(register(view.signal)).rejects.toThrow()
  expect(methods()).toEqual([write])
  expect(registry.size).toBe(1)
  for (const session of [
    { ...identity.session, profileId: 'other' },
    { ...identity.session, subjectId: 'other' },
  ]) {
    connect.mockResolvedValueOnce({ ...identity, session })
    expect((await actions.read(signal())).state).toBe('ready')
  }
  connect.mockResolvedValueOnce({ ...identity, hostEpoch: 'new' })
  expect(await actions.read(signal())).toEqual(success)
  expect(methods()).toEqual([write, list, list, read])
  expect(request.mock.calls.at(-1)?.[1]).toEqual(request.mock.calls[0]?.[1])
  expect(registry.size).toBe(0)
})

test('错回执和空回执都保留原请求，用户主动放弃前再次核对。释放不提交', async () => {
  request.mockImplementationOnce(async (_m, p) => ({
    ...receipt(p),
    configRevision: 'fake',
  }))
  const pending = await register()
  assert(pending.state === 'pending')
  for (const extra of [
    { requestId: crypto.randomUUID() },
    { expertId: 'other' },
    { previousDiscoveryId: next },
    { discoveryId: first },
  ]) {
    request.mockResolvedValueOnce({
      receipt: { ...receipt(pending.original.request), ...extra },
    })
    expect(await actions.read(signal())).toEqual(pending)
  }
  request.mockResolvedValueOnce({ receipt: null })
  const missing = await actions.read(signal())
  expect(missing).toMatchObject({ state: 'pending', missing: true })
  expect(registry.size).toBe(1)
  request.mockResolvedValueOnce({ receipt: null })
  expect(await actions.read(signal(), pending.original, 'release')).toEqual({
    state: 'ready',
    scope,
    candidates: listing,
  })
  expect(methods().filter((m) => m === write)).toHaveLength(1)
  expect(registry.size).toBe(0)
})

test('提交未明且回读失败时只允许重查，主动结束核对前已落库则显示原回执', async () => {
  request.mockRejectedValueOnce(error(HARNESS_ERROR_CODES.RESULT_INDETERMINATE))
  request.mockRejectedValueOnce(new Error('timeout'))
  const waiting = await register()
  assert(waiting.state === 'pending')
  expect(waiting.missing).toBe(false)
  request.mockResolvedValueOnce({ receipt: null })
  expect(await actions.read(signal())).toEqual({ ...waiting, missing: true })
  expect(await actions.read(signal(), waiting.original, 'release')).toEqual(
    success,
  )
  expect(methods()).toEqual([write, read, read, read])
  expect(registry.size).toBe(0)
})

test('弹窗跨页补读保留原键，核对时不释放新记录，退避期间卸载不取票', async () => {
  const original = {
    owner: JSON.stringify([
      identity.session.profileId,
      identity.session.subjectId,
    ]),
    request: {
      ...entry,
      requestId: crypto.randomUUID(),
      afterDiscoveryId: first,
    },
  }
  const abort = new AbortController()
  const checking = actions.read(abort.signal, original, 'sync')
  abort.abort()
  await expect(checking).rejects.toThrow()
  expect(connect).not.toHaveBeenCalled()
  const later = { ...original.request, requestId: crypto.randomUUID() }
  registry.set(
    `session:harness.expert.registration.${encodeURIComponent(original.owner)}`,
    later,
  )
  expect(await actions.read(signal(), original, 'sync')).toEqual(success)
  expect(methods()).toEqual([read])
  expect(request.mock.calls[0]?.[1]).toEqual(original.request)
  expect([...registry.values()]).toEqual([later])
})

test('其他批次在途沿用只读订阅，完成后补读已授权候选', async () => {
  request.mockResolvedValueOnce({ ...listing, discovering: true })
  expect((await actions.read(signal())).state).toBe('ready')
  expect(methods()).toEqual([list, 'agent/discovery/watch', 'agent/list', list])
})

test('隐身、换代、无订阅、会话存储不可用时拒绝发起注册', async () => {
  regular.mockResolvedValueOnce({ incognito: true })
  await expect(register()).rejects.toThrow()
  expect(connect).not.toHaveBeenCalled()
  connect.mockResolvedValueOnce({ ...identity, hostEpoch: 'other' })
  expect(await register()).toEqual({ state: 'stale' })
  connect.mockResolvedValueOnce({
    ...identity,
    capabilities: { transport: { subscriptions: false } },
  })
  expect(await register()).toEqual({ state: 'unsupported' })
  save.mockRejectedValueOnce(new Error('quota'))
  await expect(register()).rejects.toThrow()
  load.mockResolvedValueOnce({ expertId: 'malformed' })
  await expect(register()).rejects.toThrow()
  expect(methods()).toEqual([])
})

test.each([
  ['STALE_RESOURCE', 'stale'],
  ['REQUEST_ID_CONFLICT', 'stale'],
  ['PERMISSION_DENIED', 'unsupported'],
  ['CAPABILITY_UNSUPPORTED', 'unsupported'],
  ['HOST_UNAVAILABLE', 'failed'],
] as const)('明确拒绝 %s 不转旧服务，不保留多余记录', async (code, state) => {
  request.mockRejectedValueOnce(error(code))
  expect(await register()).toEqual({ state })
  expect(registry.size).toBe(0)
  expect(methods()).toEqual([write])
})
