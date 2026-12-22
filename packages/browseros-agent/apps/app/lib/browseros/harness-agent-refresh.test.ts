import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  AgentDiscoveryChanged,
  AgentListResult,
} from '@browseros/harness-protocol/app/agent'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
} from '@browseros/harness-protocol/rpc/errors'

const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const identity = {
  hostEpoch: 'host',
  session: { profileId: 'profile', subjectId: 'owner', connectionId: 'socket' },
  capabilities: { transport: { subscriptions: true } },
}
const scope = JSON.stringify({
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'owner',
})
const first = crypto.randomUUID()
const second = crypto.randomUUID()
const third = crypto.randomUUID()
const target = { scope, afterDiscoveryId: first }
const receipt = { previousDiscoveryId: first, discoveryId: second }
const directory: AgentListResult = {
  catalogRevision: 1,
  builtins: ['orchestrator'],
  experts: [],
}
const ready = { ...receipt, status: 'ready', catalogRevision: 1 } as const
const pending = { ...ready, status: 'discovering' } as const
const refresh = 'agent/discovery/refresh'
const watch = 'agent/discovery/watch'
const list = 'agent/list'
const readSettings = 'agent/expert/settings/read'
const setEnabled = 'agent/expert/enabled/set'
const item = {
  expertId: 'reports',
  configRevision: 'trusted.1',
  revision: 0,
  enabled: true,
}
const disabled = { ...item, revision: 1, enabled: false }
const snapshot = { discoveryId: second, items: [disabled] }
const off = { ...receipt, ...disabled }
const command = {
  expertId: item.expertId,
  configRevision: item.configRevision,
  expectedRevision: 0,
  enabled: false,
  afterDiscoveryId: first,
}
const activate = {
  ...command,
  afterDiscoveryId: second,
  expectedRevision: 1,
  enabled: true,
}
const connect = mock(async () => identity)
const request = mock(
  async (method: string, _params: object): Promise<unknown> => {
    if (method === refresh) return receipt
    if (method === watch) return ready
    if (method === list) return directory
    if (method === readSettings) return snapshot
    if (method === setEnabled) return off
    throw new Error(method)
  },
)
const sockets: {
  disconnect(): void
  notify(data: AgentDiscoveryChanged): void
  close(): void
}[] = []
const create = mock((receive: (frame: HarnessServerNotification) => void) => {
  const controller = new AbortController()
  const disconnect = () => controller.abort()
  const close = mock(disconnect)
  sockets.push({
    close,
    disconnect,
    notify(params) {
      receive({ jsonrpc: '2.0', method: 'agent/discovery/changed', params })
    },
  })
  // 第二十一片 Host 没有运行时注册查询。旧启停序列和断线位置应保持不变。
  return {
    connect,
    close,
    request: (method: string, params: object) =>
      method === 'agent/expert/registration/list'
        ? Promise.reject(rpcError(HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED))
        : request(method, params),
    connectionSignal: controller.signal,
  }
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
mock.module('@wxt-dev/storage', () => ({ storage: {} }))
const { watchHarnessAgentList, harnessAgentDiscovery } = await import(
  './harness-agent-list-watch'
)
const report = mock((_value: unknown) => {})
const methods = () => request.mock.calls.map(([method]) => method)
const run = (signal = new AbortController().signal) =>
  harnessAgentDiscovery.rediscover(target, signal, report)
const settings = harnessAgentDiscovery.settings
if (!settings) throw new Error('缺少专家管理控制')
const change = (signal = new AbortController().signal) =>
  settings.change({ ...target, setting: item }, signal, report)
const rpcError = (code: string) =>
  new JsonRpcResponseError({
    code: HARNESS_RPC_ERROR_CODE,
    message: 'private',
    data: { code, retryable: false },
  })

beforeEach(() => {
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      extension: { inIncognitoContext: false },
      windows: { getCurrent: async () => ({ incognito: false }) },
    },
  })
})
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'chrome', original)
  else Reflect.deleteProperty(globalThis, 'chrome')
  for (const socket of sockets) expect(socket.close).toHaveBeenCalledTimes(1)
  for (const [method, params] of request.mock.calls)
    if (method === setEnabled)
      expect(params).toEqual(
        'enabled' in params && params.enabled === true ? activate : command,
      )
    else
      expect(params).toEqual(
        method === refresh ? { afterDiscoveryId: first } : {},
      )
  sockets.length = 0
  mock.clearAllMocks()
})

test('显式管理同一连接先观察再取签名目录和配置，跨页只发送原批次失效提示', async () => {
  const received = Promise.withResolvers<unknown>()
  const channel = new BroadcastChannel('browseros.harness.expert-discovery')
  channel.onmessage = (event) => received.resolve(event.data)
  try {
    expect(
      await settings.read(scope, new AbortController().signal, report),
    ).toEqual({
      scope,
      directory,
      discoveryId: second,
      settings: snapshot,
    })
    expect(await change()).toEqual({
      scope,
      directory,
      settings: snapshot,
      discoveryId: second,
      confirmation: 'disabled',
    })
    expect(await received.promise).toEqual({ afterDiscoveryId: first })
    expect(methods()).toEqual([
      watch,
      list,
      readSettings,
      setEnabled,
      watch,
      list,
      readSettings,
    ])
    expect(create).toHaveBeenCalledTimes(2)
  } finally {
    channel.close()
  }
})

test.each(['before', 'after'] as const)(
  '设置回执 %s 断线只核对原行、版本和批次，重挂不重发',
  async (phase) => {
    const lost = async () => {
      sockets.at(-1)?.disconnect()
      throw new Error('receipt lost')
    }
    if (phase === 'after') request.mockResolvedValueOnce(off)
    request.mockImplementationOnce(lost)
    expect(await change()).toMatchObject({
      settings: snapshot,
      confirmation: 'disabled',
    })
    expect(report).toHaveBeenCalledWith('reconnecting')
    expect(create).toHaveBeenCalledTimes(2)
    expect(
      await settings.read(scope, new AbortController().signal, report),
    ).toMatchObject({ settings: snapshot })
    expect(methods().filter((method) => method === setEnabled)).toHaveLength(1)
    expect(methods()).not.toContain(refresh)
  },
)

test.each(['failed', 'ready'] as const)(
  '重新启用回执未知，配置允许仍须核对同批实际可用性 %s',
  async (status) => {
    const active = { ...item, revision: 2 }
    const later = {
      ...ready,
      previousDiscoveryId: second,
      discoveryId: third,
      status,
    }
    const current = {
      ...directory,
      experts: status === 'ready' ? [{ expertId: item.expertId }] : [],
    }
    request
      .mockRejectedValueOnce(rpcError(HARNESS_ERROR_CODES.RESULT_INDETERMINATE))
      .mockResolvedValueOnce(later)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ discoveryId: third, items: [active] })
    expect(
      await settings.change(
        { scope, afterDiscoveryId: second, setting: disabled },
        new AbortController().signal,
        report,
      ),
    ).toMatchObject({
      confirmation: status === 'ready' ? 'enabled' : 'enable-failed',
      settings: { discoveryId: third, items: [active] },
    })
    expect(methods()).toEqual([setEnabled, watch, list, readSettings])
    expect(request.mock.calls[0]?.[1]).toEqual(activate)
  },
)

test('配置已改变、行版本有跳跃或回执和管理快照相悖时不能确认为本次成功', async () => {
  for (const extra of [
    { expertId: 'other' },
    { configRevision: 'other' },
    { enabled: true },
    { revision: 3 },
  ]) {
    request.mockResolvedValueOnce({ ...off, ...extra })
    await expect(change()).rejects.toThrow('回执')
  }
  expect(methods()).toEqual(Array(4).fill(setEnabled))
  request
    .mockResolvedValueOnce(off)
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(directory)
    .mockResolvedValueOnce({ ...snapshot, items: [item] })
  await expect(change()).rejects.toThrow('原设置')
  request
    .mockRejectedValueOnce(new Error('unknown'))
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(directory)
    .mockResolvedValueOnce({
      ...snapshot,
      items: [{ ...disabled, revision: 3 }],
    })
  expect(await change()).toMatchObject({ confirmation: 'superseded' })
})

test('未确认时不能由旧管理快照、其他主体或断线后的普通目录推断成功', async () => {
  request
    .mockRejectedValueOnce(new Error('unknown'))
    .mockResolvedValueOnce({
      ...ready,
      previousDiscoveryId: null,
      discoveryId: first,
    })
    .mockResolvedValueOnce(directory)
    .mockResolvedValueOnce({ discoveryId: first, items: [item] })
  expect(await change()).toMatchObject({ confirmation: 'setting-unconfirmed' })
  request
    .mockRejectedValueOnce(rpcError(HARNESS_ERROR_CODES.RESULT_INDETERMINATE))
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(directory)
    .mockRejectedValueOnce(rpcError(HARNESS_ERROR_CODES.PERMISSION_DENIED))
  expect(await change()).toMatchObject({ confirmation: 'setting-unconfirmed' })
  const other = {
    ...identity,
    session: { ...identity.session, subjectId: 'another' },
  }
  connect.mockResolvedValueOnce(identity).mockResolvedValueOnce(other)
  request.mockImplementationOnce(async () => {
    sockets.at(-1)?.disconnect()
    throw new Error('disconnected')
  })
  const result = await change()
  expect(result).toMatchObject({ confirmation: 'superseded' })
  expect(result?.settings).toBeUndefined()
  expect(methods().slice(-3)).toEqual([setEnabled, watch, list])
  expect(methods().filter((value) => value === setEnabled)).toHaveLength(3)
})

test('不支持管理或无管理读权时保留普通目录，拒绝写权限与观察容量时不自动重试', async () => {
  for (const code of [
    HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
  ]) {
    request
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(directory)
      .mockRejectedValueOnce(rpcError(code))
    expect(
      await settings.read(scope, new AbortController().signal, report),
    ).toEqual({ scope, directory, discoveryId: second })
  }
  for (const code of [
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
  ]) {
    const error = rpcError(code)
    request.mockRejectedValueOnce(error)
    await expect(change()).rejects.toBe(error)
  }
  expect(methods().slice(-2)).toEqual([setEnabled, setEnabled])
  expect(create).toHaveBeenCalledTimes(4)
})

test('跨页启停恰落在目录与管理读取之间，同版不同批只读补查一次', async () => {
  const current = { ...ready, previousDiscoveryId: second, discoveryId: third }
  const latest = { ...snapshot, discoveryId: third }
  request
    .mockResolvedValueOnce(off)
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(directory)
    .mockResolvedValueOnce(latest)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(directory)
    .mockResolvedValueOnce(latest)
  expect(await change()).toMatchObject({
    confirmation: 'superseded',
    settings: latest,
    discoveryId: third,
  })
  expect(methods()).toEqual([
    setEnabled,
    watch,
    list,
    readSettings,
    watch,
    list,
    readSettings,
  ])
})

test('读取目录不能把已停用的专家留在同一批投影中', async () => {
  request.mockResolvedValueOnce(ready).mockResolvedValueOnce({
    ...directory,
    experts: [{ expertId: item.expertId }],
  })
  await expect(
    settings.read(scope, new AbortController().signal, report),
  ).rejects.toThrow('启停设置不符')
  expect(report).not.toHaveBeenCalled()
})

test('读操作不触发发现，同一连接显式刷新只广播旧批次 ID，同版也可核对', async () => {
  const received = Promise.withResolvers<string>()
  const listener = mock((id: string) => received.resolve(id))
  const unsubscribe = harnessAgentDiscovery.subscribe(listener)
  try {
    const current = await watchHarnessAgentList(
      new AbortController().signal,
      report,
    )
    expect(current).toEqual({ scope, directory, discoveryId: second })
    expect(listener).not.toHaveBeenCalled()
    expect(await run()).toEqual({
      scope,
      directory,
      discoveryId: second,
      confirmation: 'completed',
    })
    expect(await received.promise).toBe(first)
    expect(methods()).toEqual([watch, list, refresh, watch, list])
    expect(create).toHaveBeenCalledTimes(2)
  } finally {
    unsubscribe()
  }
  await run()
  await Bun.sleep(0)
  expect(listener).toHaveBeenCalledTimes(1)
})

test('发现期间仍按权限读取原版，失败不提升版本，也不能用结束通知拼装目录', async () => {
  request.mockResolvedValueOnce(receipt).mockResolvedValueOnce(pending)
  report.mockImplementationOnce(() =>
    sockets[0]?.notify({ ...ready, status: 'failed' }),
  )
  expect(await run()).toEqual({
    scope,
    directory,
    discoveryId: second,
    discovery: 'failed',
  })
  expect(report.mock.calls[0]?.[0]).toEqual({
    scope,
    directory,
    discoveryId: second,
    discovery: 'discovering',
  })
  expect(methods()).toEqual([refresh, watch, list, list])
})

test('提前送达的同批换版提示仅触发授权读取，原快照不闪回', async () => {
  const next = { ...directory, catalogRevision: 2 }
  request
    .mockResolvedValueOnce(receipt)
    .mockImplementationOnce(async () => {
      sockets[0]?.notify({ ...ready, catalogRevision: 2 })
      return pending
    })
    .mockResolvedValueOnce(next)
  expect(await run()).toMatchObject({
    directory: next,
    confirmation: 'completed',
  })
  expect(methods()).toEqual([refresh, watch, list])
  expect(report).not.toHaveBeenCalled()
})

test.each(['receipt', 'id', 'predecessor', 'revision', 'failure'] as const)(
  '拒绝与原批次不符的回执或结束提示 %s',
  async (scenario) => {
    if (scenario === 'receipt')
      request.mockResolvedValueOnce({ ...receipt, previousDiscoveryId: third })
    else {
      request.mockResolvedValueOnce(receipt).mockResolvedValueOnce(pending)
      report.mockImplementationOnce(() =>
        sockets[0]?.notify({
          ...ready,
          ...(scenario === 'id' && { discoveryId: third }),
          ...(scenario === 'predecessor' && { previousDiscoveryId: third }),
          ...(scenario === 'revision' && { catalogRevision: 3 }),
          ...(scenario === 'failure' && {
            status: 'failed',
            catalogRevision: 2,
          }),
        }),
      )
    }
    await expect(run()).rejects.toThrow('批次')
    expect(methods()).toEqual(
      scenario === 'receipt' ? [refresh] : [refresh, watch, list],
    )
  },
)

test.each(['before', 'after'] as const)(
  '回执 %s 断线只恢复观察，重挂只读且不重放',
  async (mode) => {
    if (mode === 'before') {
      request.mockImplementationOnce(async () => {
        sockets[0]?.disconnect()
        throw new Error('lost receipt')
      })
    } else {
      request.mockResolvedValueOnce(receipt).mockResolvedValueOnce(pending)
      report.mockImplementationOnce(() => sockets[0]?.disconnect())
    }
    expect(await run()).toMatchObject({
      discoveryId: second,
      confirmation: 'completed',
    })
    expect(report).toHaveBeenCalledWith('reconnecting')
    expect(
      await watchHarnessAgentList(new AbortController().signal, report),
    ).toEqual({
      scope,
      directory,
      discoveryId: second,
    })
    expect(methods()).toEqual([
      refresh,
      ...(mode === 'after' ? [watch, list] : []),
      watch,
      list,
      watch,
      list,
    ])
    expect(create).toHaveBeenCalledTimes(3)
  },
)

test('回执未知时原批不作成功，已被超越只读当前批，不能错认其他后继', async () => {
  request.mockRejectedValueOnce(new Error('unknown')).mockResolvedValueOnce({
    ...ready,
    previousDiscoveryId: null,
    discoveryId: first,
  })
  expect(await run()).toMatchObject({ confirmation: 'unconfirmed' })
  request
    .mockRejectedValueOnce(rpcError(HARNESS_ERROR_CODES.STALE_RESOURCE))
    .mockResolvedValueOnce({
      ...ready,
      previousDiscoveryId: second,
      discoveryId: third,
    })
  expect(await run()).toMatchObject({ confirmation: 'superseded' })
  request
    .mockResolvedValueOnce(receipt)
    .mockResolvedValueOnce({ ...ready, discoveryId: third })
  await expect(run()).rejects.toThrow('批次不符')
  expect(methods()).toEqual(Array(3).fill([refresh, watch, list]).flat())
})

test.each(['stale', 'advanced'] as const)(
  '终态核对时目录换版 %s 只补读一次，不能重复发送',
  async (mode) => {
    const newer = {
      ...ready,
      previousDiscoveryId: second,
      discoveryId: third,
      catalogRevision: 2,
    }
    const published = { ...directory, catalogRevision: 2 }
    request.mockResolvedValueOnce(receipt).mockResolvedValueOnce(ready)
    if (mode === 'stale')
      request.mockRejectedValueOnce(
        rpcError(HARNESS_ERROR_CODES.STALE_RESOURCE),
      )
    else request.mockResolvedValueOnce(published)
    request.mockResolvedValueOnce(newer).mockResolvedValueOnce(published)
    expect(await run()).toMatchObject({
      directory: published,
      discoveryId: third,
      confirmation: 'superseded',
    })
    expect(methods()).toEqual([refresh, watch, list, watch, list])
  },
)

test('主体和能力改变时不提交，写授权、观察容量、读取权限被拒均不重试或降级', async () => {
  connect
    .mockResolvedValueOnce({
      ...identity,
      session: { ...identity.session, profileId: 'other' },
    })
    .mockResolvedValueOnce({
      ...identity,
      capabilities: { transport: { subscriptions: false } },
    })
  await expect(run()).rejects.toThrow('变更')
  await expect(run()).rejects.toThrow('变更')
  expect(request).not.toHaveBeenCalled()
  const denied = rpcError(HARNESS_ERROR_CODES.PERMISSION_DENIED)
  const busy = rpcError(HARNESS_ERROR_CODES.HOST_UNAVAILABLE)
  request.mockRejectedValueOnce(denied)
  await expect(run()).rejects.toBe(denied)
  request.mockResolvedValueOnce(receipt).mockRejectedValueOnce(busy)
  await expect(run()).rejects.toBe(busy)
  request
    .mockResolvedValueOnce(receipt)
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(denied)
  await expect(run()).rejects.toBe(denied)
  expect(methods()).toEqual([refresh, refresh, watch, refresh, watch, list])
})

test('回执丢失后恢复到缺少批次观察的 Host 时只读目录且保留未确认提示', async () => {
  connect.mockResolvedValueOnce(identity).mockResolvedValueOnce({
    ...identity,
    capabilities: { transport: { subscriptions: false } },
  })
  request.mockImplementationOnce(async () => {
    sockets[0]?.disconnect()
    throw new Error('unknown')
  })
  expect(await run()).toEqual({ scope, directory, confirmation: 'unconfirmed' })
  expect(methods()).toEqual([refresh, list])
})

test('断线取票后身份变化无法确认原接纳，卸载后迟到的回执不再读取', async () => {
  connect
    .mockResolvedValueOnce(identity)
    .mockResolvedValueOnce({ ...identity, hostEpoch: 'next' })
  request.mockImplementationOnce(async () => {
    sockets[0]?.disconnect()
    throw new Error('disconnect')
  })
  expect(await run()).toMatchObject({ confirmation: 'superseded' })
  const lifetime = new AbortController()
  request.mockImplementationOnce(async () => {
    lifetime.abort()
    return receipt
  })
  await expect(run(lifetime.signal)).rejects.toThrow()
  expect(methods()).toEqual([refresh, watch, list, refresh])
})
