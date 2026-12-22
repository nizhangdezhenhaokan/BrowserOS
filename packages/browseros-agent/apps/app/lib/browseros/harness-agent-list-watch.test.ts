import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  AgentListChanged,
  AgentListResult,
} from '@browseros/harness-protocol/app/agent'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'

const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const current = mock(async () => ({ incognito: false }))
const identity = {
  hostEpoch: 'host',
  session: { profileId: 'profile', subjectId: 'owner', connectionId: 'socket' },
  capabilities: { transport: { subscriptions: true } },
}
const observe = 'agent/list/watch'
const list = 'agent/list'
const discovering = { status: 'discovering', catalogRevision: 0 } as const
const ready = { status: 'ready', catalogRevision: 1 } as const
const failed = { status: 'failed', catalogRevision: 0 } as const
const empty: AgentListResult = {
  builtins: ['orchestrator'],
  catalogRevision: 0,
  experts: [],
}
const directory: AgentListResult = { ...empty, catalogRevision: 1 }
const connect = mock(async () => identity)
const unsupportedBatch = mock(async () => {
  throw new JsonRpcResponseError({
    code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
    message: 'old',
  })
})
const request = mock(
  async (
    method: string,
    _params: object,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => (method === observe ? ready : directory),
)
const sockets: {
  disconnect(): void
  notify(data: AgentListChanged): void
  close(): void
}[] = []
const create = mock((receive: (frame: HarnessServerNotification) => void) => {
  const connection = new AbortController()
  const disconnect = () => connection.abort()
  const close = mock(disconnect)
  sockets.push({
    disconnect,
    close,
    notify(params) {
      receive({ jsonrpc: '2.0', method: 'agent/list/changed', params })
    },
  })
  return {
    connect,
    close,
    request: (...args: Parameters<typeof request>) =>
      args[0] === 'agent/discovery/watch'
        ? unsupportedBatch()
        : request(...args),
    connectionSignal: connection.signal,
  }
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
mock.module('@wxt-dev/storage', () => ({ storage: {} }))
const { watchHarnessAgentList } = await import('./harness-agent-list-watch')
const methods = () => request.mock.calls.map(([method]) => method)
const report = mock((_value: unknown) => {})
const run = (signal = new AbortController().signal) =>
  watchHarnessAgentList(signal, report)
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
      windows: { getCurrent: current },
    },
  })
})
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'chrome', original)
  else Reflect.deleteProperty(globalThis, 'chrome')
  for (const socket of sockets) expect(socket.close).toHaveBeenCalledTimes(1)
  for (const [, params] of request.mock.calls) expect(params).toEqual({})
  sockets.length = 0
  report.mockImplementation(() => {})
  mock.clearAllMocks()
})

test('先观察再读，内置入口可用，收到唯一结束提示后用同一连接重新核权', async () => {
  const shown = Promise.withResolvers<void>()
  report.mockImplementationOnce(() => shown.resolve())
  request.mockResolvedValueOnce(discovering).mockResolvedValueOnce(empty)
  const pending = run()
  await shown.promise
  expect(report.mock.calls[0]?.[0]).toMatchObject({
    discovery: 'discovering',
    directory: empty,
  })
  expect(sockets[0]?.close).not.toHaveBeenCalled()
  expect(methods()).toEqual([observe, list])
  sockets[0]?.notify(ready)
  sockets[0]?.notify(failed)
  const value = await pending
  expect(value?.directory).toEqual(directory)
  expect(value?.scope).toBe(
    JSON.stringify({
      hostEpoch: 'host',
      profileId: 'profile',
      subjectId: 'owner',
    }),
  )
  expect(methods()).toEqual([observe, list, list])
  expect(create).toHaveBeenCalledTimes(1)
})

test.each(['before', 'pending', 'stale'] as const)(
  '发布与初始快照交错 %s 不回写旧目录',
  async (mode) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    if (mode !== 'before') request.mockResolvedValueOnce(discovering)
    request.mockImplementationOnce(async () => {
      entered.resolve()
      await release.promise
      if (mode === 'stale') throw rpcError(HARNESS_ERROR_CODES.STALE_RESOURCE)
      return mode === 'before' ? discovering : empty
    })
    const pending = run()
    await entered.promise
    if (mode === 'stale') {
      release.resolve()
      await Bun.sleep(0)
    }
    sockets[0]?.notify(ready)
    expect(methods()).toEqual(mode === 'before' ? [observe] : [observe, list])
    release.resolve()
    expect((await pending)?.directory).toEqual(directory)
    expect(methods()).toEqual(
      mode === 'before' ? [observe, list] : [observe, list, list],
    )
    expect(report).not.toHaveBeenCalled()
  },
)

test('失败不推进目录版本，也须完成等待，重新展开读取同一次失败', async () => {
  request
    .mockResolvedValueOnce(discovering)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(empty)
  report.mockImplementationOnce(() => sockets[0]?.notify(failed))
  for (let i = 0; i < 2; i++)
    expect(await run()).toMatchObject({ directory: empty, discovery: 'failed' })
  expect(methods()).toEqual([observe, list, list, observe, list])
})

test('已断开的连接重新取票并建立新基线，丢弃原代迟到提示', async () => {
  request
    .mockResolvedValueOnce(discovering)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(discovering)
    .mockResolvedValueOnce(empty)
  connect
    .mockResolvedValueOnce(identity)
    .mockResolvedValueOnce({ ...identity, hostEpoch: 'new' })
  report
    .mockImplementationOnce(() => sockets[0]?.disconnect())
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      sockets[0]?.notify(failed)
      sockets[1]?.notify(ready)
    })
  const next = await run()
  expect(next?.scope).toContain('new')
  expect(next?.directory).toEqual(directory)
  expect(methods()).toEqual([observe, list, observe, list, list])
  expect(report.mock.calls[1]?.[0]).toBe('reconnecting')
  expect(current).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledTimes(2)
})

test.each(['waiting', 'backoff', 'reading'] as const)(
  '在 %s 离开页面，释放本代且不再取票',
  async (mode) => {
    const lifetime = new AbortController()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    request
      .mockResolvedValueOnce(discovering)
      .mockImplementationOnce(async () => {
        if (mode === 'reading') {
          entered.resolve()
          await release.promise
        }
        return empty
      })
    report.mockImplementation((next) => {
      if (mode === 'backoff' && next !== 'reconnecting')
        sockets[0]?.disconnect()
      else entered.resolve()
    })
    const pending = run(lifetime.signal)
    await entered.promise
    lifetime.abort()
    sockets[0]?.notify(ready)
    release.resolve()
    await expect(pending).rejects.toThrow()
    expect(create).toHaveBeenCalledTimes(1)
    expect(methods()).toEqual([observe, list])
  },
)

test('无订阅能力或旧 Host 仍在同一连接按需读目录，缺少目录时局部降级', async () => {
  connect.mockResolvedValueOnce({
    ...identity,
    capabilities: { transport: { subscriptions: false } },
  })
  expect((await run())?.directory).toEqual(directory)
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
      message: 'old',
    }),
  )
  expect((await run())?.directory).toEqual(directory)
  const unsupported = rpcError(HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED)
  request.mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported)
  expect(await run()).toBeNull()
  expect(methods()).toEqual([list, observe, list, observe, list])
  expect(unsupportedBatch).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledTimes(3)
})

test('窗口不可核对、握手失败、授权拒绝、容量和版本冲突均不自动绕过或重试', async () => {
  current.mockResolvedValueOnce({ incognito: true })
  await expect(run()).rejects.toThrow()
  await expect(run(AbortSignal.abort())).rejects.toThrow()
  expect(create).not.toHaveBeenCalled()
  connect.mockRejectedValueOnce(new Error('capacity'))
  await expect(run()).rejects.toThrow('capacity')
  for (const code of [
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
  ]) {
    const error = rpcError(code)
    request.mockRejectedValueOnce(error)
    await expect(run()).rejects.toBe(error)
  }
  request.mockResolvedValueOnce(ready).mockResolvedValueOnce(empty)
  await expect(run()).rejects.toThrow('专家目录版本')
  expect(methods()).toEqual([observe, observe, observe, list])
  expect(create).toHaveBeenCalledTimes(4)
})

test('发布提示不能替代目录授权，补读被拒后不交付条目或再次换票', async () => {
  const denied = rpcError(HARNESS_ERROR_CODES.PERMISSION_DENIED)
  request
    .mockResolvedValueOnce(discovering)
    .mockResolvedValueOnce(empty)
    .mockRejectedValueOnce(denied)
  report.mockImplementationOnce(() => sockets[0]?.notify(ready))
  await expect(run()).rejects.toBe(denied)
  expect(report).toHaveBeenCalledTimes(1)
  expect(report.mock.calls[0]?.[0]).toMatchObject({ directory: empty })
  expect(create).toHaveBeenCalledTimes(1)
})

test('等待发布时反复断连只尝试三次恢复，每次重新检查窗口并使用新连接', async () => {
  for (let i = 0; i < 4; i++)
    request.mockResolvedValueOnce(discovering).mockResolvedValueOnce(empty)
  report.mockImplementation((update) => {
    if (update !== 'reconnecting') sockets.at(-1)?.disconnect()
  })
  await expect(run()).rejects.toThrow('专家目录连接已断开')
  expect(current).toHaveBeenCalledTimes(4)
  expect(create).toHaveBeenCalledTimes(4)
  expect(methods()).toEqual(Array(4).fill([observe, list]).flat())
}, 8000)
