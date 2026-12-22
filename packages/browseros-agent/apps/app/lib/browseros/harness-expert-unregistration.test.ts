import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ExpertRemovalTarget,
  PendingExpertRemoval,
} from '@browseros/harness-client-ui/agent-list'
import type { AgentExpertUnregistrationParams as Request } from '@browseros/harness-protocol/app/agent'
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

const registration = {
  expertId: 'reports',
  configRevision: 'trusted.v2',
  registrationId: crypto.randomUUID(),
}
const setting = {
  expertId: registration.expertId,
  configRevision: registration.configRevision,
  enabled: false,
  revision: 4,
}
const target: ExpertRemovalTarget = {
  scope,
  afterDiscoveryId: first,
  removal: { kind: 'remove', registration, expectedRevision: setting.revision },
}
const watch = 'agent/discovery/watch'
const directory = 'agent/list'
const settings = 'agent/expert/settings/read'
const list = 'agent/expert/registration/list'
const write = 'agent/expert/unregister'
const read = 'agent/expert/unregistration/read'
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

const committed = ({ afterDiscoveryId, ...rest }: Request) => ({
  ...rest,
  previousDiscoveryId: afterDiscoveryId,
  discoveryId: next,
})
const proof = mock(
  async (request: Request): Promise<unknown> => ({
    receipt: committed(request),
  }),
)
const send = mock(
  async (request: Request): Promise<unknown> => committed(request),
)
const state = {
  discoveryId: next,
  previousDiscoveryId: first,
  catalogRevision: 1,
  status: 'ready',
}
const readList = mock(
  async (): Promise<unknown> => ({ discoveryId: next, items: [] }),
)
const request = mock(
  async (method: string, params: Request): Promise<unknown> => {
    switch (method) {
      case watch:
        return state
      case directory:
        return { catalogRevision: 1, builtins: ['orchestrator'], experts: [] }
      case settings:
        throw error(HARNESS_ERROR_CODES.PERMISSION_DENIED)
      case list:
        return readList()
      case 'agent/expert/config/candidates/read':
        throw error(HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED)
      case write:
        return send(params)
      case read:
        return proof(params)
      default:
        throw new Error(method)
    }
  },
)
const connect = mock(async () => identity)
let disconnect: () => void
const closed: ReturnType<typeof mock>[] = []
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: () => {
    const connection = new AbortController()
    disconnect = () => connection.abort()
    const close = mock(() => connection.abort())
    closed.push(close)
    return { connect, request, close, connectionSignal: connection.signal }
  },
}))

const { harnessAgentDiscovery: actions, watchHarnessAgentList } = await import(
  './harness-agent-list-watch'
)
const controls = actions.settings
assert(controls?.remove)
const submit = controls.remove
const report = mock(() => {})
const remove = (s = signal()) => submit(target, s, report)
const manage = (s = signal()) => controls.read(scope, s, report)
const check = (original: PendingExpertRemoval, release = false) =>
  submit(
    { ...target, removal: { kind: release ? 'release' : 'check', original } },
    signal(),
    report,
  )
const success = {
  state: 'removed' as const,
  expert: { expertId: 'reports', configRevision: 'trusted.v2' },
}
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

test('仅展开管理才取已授权的运行时注册。只读旧 Host 降级且不保留额外连接', async () => {
  await watchHarnessAgentList(signal(), report)
  expect(methods()).toEqual([watch, directory])
  readList.mockRejectedValueOnce(
    error(HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED),
  )
  expect((await manage())?.registrations).toBeUndefined()
  expect(methods()).toEqual([
    watch,
    directory,
    watch,
    directory,
    settings,
    list,
  ])
  expect(load).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(closed).toHaveLength(2)
})

test('移除最后一条禁用注册，先落会话后写出，广播只有失效批次，回执与签名空列表相符', async () => {
  const channel = new BroadcastChannel('browseros.harness.expert-discovery')
  const frame = Promise.withResolvers<unknown>()
  channel.onmessage = (e) => frame.resolve(e.data)
  send.mockImplementationOnce(async (input) => {
    expect(Array.from(registry.values())).toEqual([input])
    return committed(input)
  })
  try {
    const result = await remove()
    expect(result?.removal).toEqual(success)
    expect(result?.registrations).toEqual({ discoveryId: next, items: [] })
    expect(await frame.promise).toEqual({ afterDiscoveryId: first })
  } finally {
    channel.close()
  }
  const request = send.mock.calls[0]?.[0]
  assert(request)
  expect(request).toEqual({
    ...registration,
    expectedRevision: 4,
    requestId: request.requestId,
    afterDiscoveryId: first,
  })
  expect(methods()).toEqual([write, watch, directory, settings, list])
  expect(registry.size).toBe(0)
  expect(closed).toHaveLength(1)
})

test('同主体双面板并发只写一次，第二页只能查原请求并保留新会话记录', async () => {
  const arrived = Promise.withResolvers<Request>()
  const held = Promise.withResolvers<void>()
  send.mockImplementationOnce(async (input) => {
    arrived.resolve(input)
    await held.promise
    return committed(input)
  })
  const old = remove()
  const request = await arrived.promise
  const key = Array.from(registry.keys())[0]
  assert(key)
  try {
    const other = await remove()
    expect(other?.removal).toEqual(success)
    expect(proof.mock.calls).toEqual([[request]])
    expect(registry.size).toBe(0)
    registry.set(key, { ...request, requestId: crypto.randomUUID() })
  } finally {
    held.resolve()
  }
  expect((await old)?.removal).toEqual(success)
  expect(send).toHaveBeenCalledTimes(1)
  expect(registry.size).toBe(1)
})

test('签名写回执丢失和 Host 重启只换票读取原移除键，无第二次写入', async () => {
  connect
    .mockResolvedValueOnce(identity)
    .mockResolvedValueOnce({ ...identity, hostEpoch: 'restart' })
  send.mockImplementationOnce(async () => {
    disconnect()
    throw new Error('lost')
  })
  const result = await remove()
  expect(result?.removal).toEqual(success)
  expect(report).toHaveBeenCalledWith('reconnecting')
  expect(methods()).toEqual([write, watch, directory, settings, list, read])
  expect(proof.mock.calls).toEqual(send.mock.calls)
  expect(registry.size).toBe(0)
  expect(closed).toHaveLength(2)
})

test('卸载后同一主体重挂按原请求恢复。异主体不加载原条目，也不沿用旧确认', async () => {
  const controller = new AbortController()
  send.mockImplementationOnce(async () => {
    controller.abort()
    throw new Error('unmounted')
  })
  await expect(remove(controller.signal)).rejects.toThrow()
  expect(registry.size).toBe(1)
  const session = { ...identity.session, subjectId: 'other' }
  connect.mockResolvedValueOnce({ ...identity, session })
  const other = await remove()
  expect(other?.registrations).toBeUndefined()
  expect(other?.removal).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(1)
  expect(proof).not.toHaveBeenCalled()
  const restarted = { ...identity, hostEpoch: 'restart' }
  connect.mockResolvedValueOnce(restarted)
  const restored = await controls.read(
    JSON.stringify({
      hostEpoch: 'restart',
      profileId: 'profile',
      subjectId: 'user',
    }),
    signal(),
    report,
  )
  expect(restored?.removal).toEqual(success)
  expect(proof.mock.calls).toEqual(send.mock.calls)
  expect(registry.size).toBe(0)
})

test('空回执只能显式结束，再核对时出现回执优先采用，不能根据空目录猜测成功', async () => {
  send.mockRejectedValueOnce(error(HARNESS_ERROR_CODES.RESULT_INDETERMINATE))
  proof.mockResolvedValueOnce({ receipt: null })
  const status = (await remove())?.removal
  assert(status?.state === 'pending' && status.missing)
  expect(registry.size).toBe(1)
  const released = await check(status.original, true)
  expect(released?.removal).toEqual(success)
  expect(send).toHaveBeenCalledTimes(1)
  expect(proof.mock.calls).toEqual([
    [status.original.request],
    [status.original.request],
  ])
  expect(registry.size).toBe(0)
})

test('核对失败保留原键，显式结束只释放仍匹配的空回执', async () => {
  send.mockRejectedValueOnce(new Error('lost'))
  proof
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ receipt: null })
    .mockResolvedValueOnce({ receipt: null })
  const status = (await remove())?.removal
  assert(status?.state === 'pending' && !status.missing)
  const missing = (await check(status.original))?.removal
  assert(missing?.state === 'pending' && missing.missing)
  expect(registry.size).toBe(1)
  expect((await check(missing.original, true))?.removal).toEqual({
    state: 'released',
  })
  expect(send).toHaveBeenCalledTimes(1)
  expect(registry.size).toBe(0)
})

test('写响应与只读证明的任一原始字段不符均保留待核对记录，原注册仍可见时拒绝旧列表', async () => {
  for (const extra of [
    { expertId: 'different' },
    { configRevision: 'other' },
    { expectedRevision: 8 },
    { registrationId: crypto.randomUUID() },
    { requestId: crypto.randomUUID() },
    { previousDiscoveryId: crypto.randomUUID() },
    { discoveryId: first },
    { discoveryId: registration.registrationId },
  ]) {
    const bad = (request: Request) => ({ ...committed(request), ...extra })
    send.mockImplementationOnce(async (request) => bad(request))
    proof.mockImplementationOnce(async (request) => ({ receipt: bad(request) }))
    expect((await remove())?.removal?.state).toBe('pending')
    expect(registry.size).toBe(1)
    registry.clear()
  }
  request
    .mockResolvedValueOnce(
      committed({
        ...registration,
        requestId: crypto.randomUUID(),
        expectedRevision: 4,
        afterDiscoveryId: first,
      }),
    )
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ catalogRevision: 1, builtins: [], experts: [] })
    .mockResolvedValueOnce({ discoveryId: next, items: [setting] })
    .mockResolvedValueOnce({ discoveryId: next, items: [registration] })
  const start = methods().length
  expect((await remove())?.removal).toEqual(success)
  expect(methods().slice(start)).toEqual([
    write,
    watch,
    directory,
    settings,
    list,
    'agent/expert/config/candidates/read',
    read,
    watch,
    directory,
    settings,
    list,
    read,
  ])
  expect(registry.size).toBe(0)
})

test('历史证明不覆盖同名新注册。列表与设置的配置或批次冲突时拒绝拼接', async () => {
  send.mockRejectedValueOnce(new Error('lost'))
  proof.mockResolvedValueOnce({ receipt: null })
  await remove()
  const current = { ...registration, registrationId: crypto.randomUUID() }
  const latest = crypto.randomUUID()
  const snapshot = { discoveryId: latest, items: [current] }
  const fixture = () =>
    request
      .mockResolvedValueOnce({
        ...state,
        discoveryId: latest,
        previousDiscoveryId: next,
      })
      .mockResolvedValueOnce({ catalogRevision: 1, builtins: [], experts: [] })
      .mockResolvedValueOnce({
        discoveryId: latest,
        items: [{ ...setting, revision: 0 }],
      })
  // 另一面板更新后继批次时必须整组重读。不能提前消费旧列表上的移除回执。
  for (let i = 0; i < 2; i++)
    fixture().mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      discoveryId: first,
      items: [],
    })
  await expect(manage()).rejects.toThrow('已再次换版')
  expect(registry.size).toBe(1)
  expect(proof).toHaveBeenCalledTimes(1)
  fixture().mockResolvedValueOnce(snapshot)
  const restored = await manage()
  expect(restored?.registrations).toEqual(snapshot)
  expect(restored?.removal).toEqual(success)
  expect(send).toHaveBeenCalledTimes(1)
  fixture().mockResolvedValueOnce({
    ...snapshot,
    items: [{ ...current, configRevision: 'v3' }],
  })
  await expect(manage()).rejects.toThrow('注册与启停设置不符')
  for (let i = 0; i < 2; i++)
    fixture().mockResolvedValueOnce({ ...snapshot, discoveryId: first })
  await expect(manage()).rejects.toThrow('已再次换版')
})

test('预提交拒绝、无会话锁、隐私窗口和身份改变不自动降级或恢复写请求', async () => {
  for (const [code, status] of [
    [HARNESS_ERROR_CODES.PERMISSION_DENIED, 'unsupported'],
    [HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED, 'unsupported'],
    [HARNESS_ERROR_CODES.STALE_RESOURCE, 'stale'],
    [HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT, 'stale'],
    [HARNESS_ERROR_CODES.HOST_UNAVAILABLE, 'failed'],
  ] as const) {
    send.mockRejectedValueOnce(error(code))
    expect((await remove())?.removal?.state).toBe(status)
    expect(registry.size).toBe(0)
  }
  connect.mockResolvedValueOnce({ ...identity, hostEpoch: 'other' })
  expect((await remove())?.removal).toBeUndefined()
  regular.mockResolvedValueOnce({ incognito: true })
  await expect(remove()).rejects.toThrow('当前窗口')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {},
  })
  expect((await remove())?.removal?.state).toBe('storage-unavailable')
  expect(send).toHaveBeenCalledTimes(5)
  expect(proof).not.toHaveBeenCalled()
})

test('损坏的会话记录只关闭移除操作，保留受信目录和启停行，不覆盖记录', async () => {
  const original = { requestId: 'damaged' }
  load.mockResolvedValueOnce(original)
  request
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({
      catalogRevision: 1,
      builtins: ['orchestrator'],
      experts: [],
    })
    .mockResolvedValueOnce({ discoveryId: next, items: [setting] })
    .mockResolvedValueOnce({ discoveryId: next, items: [registration] })
  const current = await manage()
  expect(current?.removal?.state).toBe('storage-unavailable')
  expect(current?.directory.builtins).toEqual(['orchestrator'])
  expect(current?.settings?.items).toEqual([setting])
  expect(save).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(proof).not.toHaveBeenCalled()
})
