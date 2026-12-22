import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ExpertConfigChangeTarget,
  PendingExpertConfigChange,
} from '@browseros/harness-client-ui/agent-list'
import type { AgentExpertConfigChangeParams as Request } from '@browseros/harness-protocol/app/agent'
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
const candidate = { ...registration, targetConfigRevision: 'trusted.v3' }
const setting = {
  expertId: registration.expertId,
  configRevision: registration.configRevision,
  enabled: true,
  revision: 4,
}
const target: ExpertConfigChangeTarget = {
  scope,
  afterDiscoveryId: first,
  configChange: {
    kind: 'change',
    registration: candidate,
    expectedRevision: setting.revision,
  },
}
const watch = 'agent/discovery/watch'
const directory = 'agent/list'
const settings = 'agent/expert/settings/read'
const list = 'agent/expert/registration/list'
const write = 'agent/expert/config/change'
const read = 'agent/expert/config/change/read'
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
const choices = 'agent/expert/config/candidates/read'
const updated = {
  ...registration,
  configRevision: candidate.targetConfigRevision,
}
const current = mock(async () => updated)
const options = mock(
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
        return {
          discoveryId: next,
          items: [
            { ...setting, configRevision: (await current()).configRevision },
          ],
        }
      case list:
        return { discoveryId: next, items: [await current()] }
      case choices:
        return options()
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
assert(controls?.changeConfig)
const submit = controls.changeConfig
const report = mock(() => {})
const apply = (s = signal()) => submit(target, s, report)
const manage = (s = signal()) => controls.read(scope, s, report)
const check = (original: PendingExpertConfigChange, release = false) =>
  submit(
    {
      ...target,
      configChange: { kind: release ? 'release' : 'check', original },
    },
    signal(),
    report,
  )

const success = { state: 'changed' as const, expert: candidate, current: true }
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

test('普通目录不查后继，管理操作借用同一连接，旧 Host 及只读拒绝只隐藏换版入口', async () => {
  await watchHarnessAgentList(signal(), report)
  expect(methods()).toEqual([watch, directory])
  for (const code of [
    HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
  ]) {
    options.mockRejectedValueOnce(error(code))
    const snapshot = await manage()
    expect(snapshot?.configCandidates).toBeUndefined()
    expect(snapshot?.registrations?.items).toEqual([updated])
    expect(snapshot?.settings?.items).toHaveLength(1)
    expect(methods().slice(-5)).toEqual([
      watch,
      directory,
      settings,
      list,
      choices,
    ])
  }
  expect(closed).toHaveLength(3)
  expect(send).not.toHaveBeenCalled()
})

test('显式换版先持久化精确原请求，广播只含失效批次，不传端点或密钥', async () => {
  const channel = new BroadcastChannel('browseros.harness.expert-discovery')
  const notice = Promise.withResolvers<unknown>()
  channel.onmessage = (e) => notice.resolve(e.data)
  send.mockImplementationOnce(async (input) => {
    expect(Array.from(registry.values())).toEqual([input])
    expect(Array.from(registry.keys())[0]).toContain(
      'harness.expert.config-change.',
    )
    return committed(input)
  })
  try {
    expect((await apply())?.configChange).toEqual(success)
    expect(await notice.promise).toEqual({ afterDiscoveryId: first })
  } finally {
    channel.close()
  }
  const input = send.mock.calls[0]?.[0]
  assert(input)
  expect(input).toEqual({
    ...candidate,
    expectedRevision: 4,
    afterDiscoveryId: first,
    requestId: input.requestId,
  })
  expect(methods()).toEqual([write, watch, directory, settings, list, choices])
  expect(registry.size).toBe(0)
})

test('同主体双面板并发只写一次，第二页只能查原请求并保留新会话记录', async () => {
  const arrived = Promise.withResolvers<Request>()
  const held = Promise.withResolvers<void>()
  send.mockImplementationOnce(async (input) => {
    arrived.resolve(input)
    await held.promise
    return committed(input)
  })
  const old = apply()
  const request = await arrived.promise
  const key = Array.from(registry.keys())[0]
  assert(key)
  try {
    const other = await apply()
    expect(other?.configChange).toEqual(success)
    expect(proof.mock.calls).toEqual([[request]])
    expect(registry.size).toBe(0)
    registry.set(key, { ...request, requestId: crypto.randomUUID() })
  } finally {
    held.resolve()
  }
  expect((await old)?.configChange).toEqual(success)
  expect(send).toHaveBeenCalledTimes(1)
  expect(registry.size).toBe(1)
})

test('签名写回执丢失和 Host 重启只换票读取原换版键，无第二次写入', async () => {
  connect
    .mockResolvedValueOnce(identity)
    .mockResolvedValueOnce({ ...identity, hostEpoch: 'restart' })
  send.mockImplementationOnce(async () => {
    disconnect()
    throw new Error('lost')
  })
  const result = await apply()
  expect(result?.configChange).toEqual(success)
  expect(report).toHaveBeenCalledWith('reconnecting')
  expect(methods()).toEqual([
    write,
    watch,
    directory,
    settings,
    list,
    choices,
    read,
  ])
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
  await expect(apply(controller.signal)).rejects.toThrow()
  expect(registry.size).toBe(1)
  const session = { ...identity.session, subjectId: 'other' }
  connect.mockResolvedValueOnce({ ...identity, session })
  const other = await apply()
  expect(other?.registrations).toBeUndefined()
  expect(other?.configChange).toBeUndefined()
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
  expect(restored?.configChange).toEqual(success)
  expect(proof.mock.calls).toEqual(send.mock.calls)
  expect(registry.size).toBe(0)
})

test('空回执只能显式结束，再核对时出现回执优先采用，不能根据当前版本猜测成功', async () => {
  send.mockRejectedValueOnce(error(HARNESS_ERROR_CODES.RESULT_INDETERMINATE))
  proof.mockResolvedValueOnce({ receipt: null })
  const status = (await apply())?.configChange
  assert(status?.state === 'pending' && status.missing)
  expect(registry.size).toBe(1)
  const released = await check(status.original, true)
  expect(released?.configChange).toEqual(success)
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
  const status = (await apply())?.configChange
  assert(status?.state === 'pending' && !status.missing)
  const missing = (await check(status.original))?.configChange
  assert(missing?.state === 'pending' && missing.missing)
  expect(registry.size).toBe(1)
  expect((await check(missing.original, true))?.configChange).toEqual({
    state: 'released',
  })
  expect(send).toHaveBeenCalledTimes(1)
  expect(registry.size).toBe(0)
})

test('核对时可信配置已漂移或原请求冲突不能视作查空，禁止释放原键', async () => {
  send.mockRejectedValueOnce(new Error('lost'))
  proof
    .mockRejectedValueOnce(error(HARNESS_ERROR_CODES.STALE_RESOURCE))
    .mockRejectedValueOnce(error(HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT))
  const status = (await apply())?.configChange
  assert(status?.state === 'pending' && !status.missing)
  expect((await check(status.original, true))?.configChange).toEqual(status)
  expect(registry.size).toBe(1)
  expect(send).toHaveBeenCalledTimes(1)
})

test('任一字段不符都要保留原键，成功证明与旧配置交错时只补读一次', async () => {
  for (const extra of [
    { configRevision: 'other' },
    { targetConfigRevision: 'other' },
    { registrationId: crypto.randomUUID() },
    { expectedRevision: 2 },
    { requestId: crypto.randomUUID() },
    { previousDiscoveryId: next },
    { discoveryId: first },
    { discoveryId: registration.registrationId },
  ]) {
    const bad = (input: Request) => ({ ...committed(input), ...extra })
    send.mockImplementationOnce(async (input) => bad(input))
    proof.mockImplementationOnce(async (input) => ({ receipt: bad(input) }))
    expect((await apply())?.configChange?.state).toBe('pending')
    expect(registry.size).toBe(1)
    registry.clear()
  }
  current
    .mockResolvedValueOnce(registration)
    .mockResolvedValueOnce(registration)
  const count = methods().length
  expect((await apply())?.configChange).toEqual(success)
  expect(methods().slice(count)).toEqual([
    write,
    ...Array(2).fill([watch, directory, settings, list, choices]).flat(),
  ])
  expect(registry.size).toBe(0)
})

test('后继与原注册、前驱版本或批次不符时不能拼接或发送，历史回执也不能改写新的同名注册', async () => {
  for (const invalid of [
    { discoveryId: first, items: [] },
    { discoveryId: next, items: [{ ...candidate, configRevision: 'other' }] },
    {
      discoveryId: next,
      items: [
        {
          ...candidate,
          configRevision: updated.configRevision,
          registrationId: crypto.randomUUID(),
        },
      ],
    },
  ]) {
    options.mockResolvedValueOnce(invalid).mockResolvedValueOnce(invalid)
    await expect(manage()).rejects.toThrow('再次换版')
  }
  expect(send).not.toHaveBeenCalled()
  send.mockRejectedValueOnce(new Error('lost'))
  proof.mockResolvedValueOnce({ receipt: null })
  await apply()
  const fresh = { ...registration, registrationId: crypto.randomUUID() }
  // 同一发布批次不可能已是另一份注册。不能把拼接的快照当作历史成功。
  current
    .mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce(fresh)
  await expect(manage()).rejects.toThrow('再次换版')
  expect(registry.size).toBe(1)
  current.mockResolvedValueOnce(fresh).mockResolvedValueOnce(fresh)
  proof.mockImplementationOnce(async (request) => ({
    receipt: { ...committed(request), discoveryId: crypto.randomUUID() },
  }))
  const historical = await manage()
  expect(historical?.registrations?.items).toEqual([fresh])
  expect(historical?.configChange).toEqual({ ...success, current: false })
  expect(send).toHaveBeenCalledTimes(1)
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
    expect((await apply())?.configChange?.state).toBe(status)
    expect(registry.size).toBe(0)
  }
  connect.mockResolvedValueOnce({ ...identity, hostEpoch: 'other' })
  expect((await apply())?.configChange).toBeUndefined()
  regular.mockResolvedValueOnce({ incognito: true })
  await expect(apply()).rejects.toThrow('当前窗口')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {},
  })
  expect((await apply())?.configChange?.state).toBe('storage-unavailable')
  expect(send).toHaveBeenCalledTimes(5)
  expect(proof).not.toHaveBeenCalled()
})

test('损坏的换版记录不能改写、影响启停或移除。无会话锁时禁止发送', async () => {
  const key =
    'session:harness.expert.config-change.' +
    encodeURIComponent(JSON.stringify(['profile', 'user']))
  registry.set(key, {
    ...candidate,
    afterDiscoveryId: first,
    requestId: crypto.randomUUID(),
    expectedRevision: 4,
    cardUrl: 'private',
  })
  const snapshot = await apply()
  expect(snapshot?.configChange).toEqual({ state: 'storage-unavailable' })
  expect(snapshot?.registrations?.items).toEqual([updated])
  expect(snapshot?.removal).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(JSON.stringify(snapshot)).not.toContain('private')
})
