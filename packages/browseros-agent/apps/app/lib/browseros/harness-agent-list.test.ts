import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { AgentListResult } from '@browseros/harness-protocol/app/agent'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'

const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const current = mock(async () => ({ incognito: false }))
const binding = {
  hostEpoch: 'host',
  session: { connectionId: 'one', profileId: 'profile', subjectId: 'subject' },
}
const directory: AgentListResult = {
  builtins: ['native-workspace-read'],
  experts: [],
  catalogRevision: 0,
}
const connect = mock(async () => binding)
const close = mock(() => {})
const request = mock(
  async (
    _method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ) => directory,
)
const create = mock(() => ({ connect, close, request }))
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
mock.module('@wxt-dev/storage', () => ({ storage: {} }))
const { readHarnessAgentList } = await import('./harness-agent-list')
const read = (signal = new AbortController().signal) =>
  readHarnessAgentList(signal)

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
  expect(close).toHaveBeenCalledTimes(create.mock.calls.length)
  mock.clearAllMocks()
})

test('每次读取只发空参数，换票后保留 Host、Profile、主体联合身份，不用连接 ID', async () => {
  const first = await read()
  expect(first?.directory).toEqual(directory)
  connect.mockResolvedValueOnce({
    ...binding,
    session: { ...binding.session, connectionId: 'next' },
  })
  expect((await read())?.scope).toBe(first?.scope)
  for (const changed of [
    { ...binding, hostEpoch: 'new-host' },
    { ...binding, session: { ...binding.session, profileId: 'other' } },
    { ...binding, session: { ...binding.session, subjectId: 'other' } },
  ]) {
    connect.mockResolvedValueOnce(changed)
    expect((await read())?.scope).not.toBe(first?.scope)
  }
  expect(create).toHaveBeenCalledTimes(5)
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual(Array.from({ length: 5 }, () => ['agent/list', {}]))
})

test('共享隐身窗口、无法识别的窗口和已撤销视图均不换票', async () => {
  current
    .mockResolvedValueOnce({ incognito: true })
    .mockRejectedValueOnce(new Error('missing window'))
  await expect(read()).rejects.toThrow()
  await expect(read()).rejects.toThrow()
  await expect(read(AbortSignal.abort())).rejects.toThrow()
  expect(create).not.toHaveBeenCalled()
})

test('仅旧 Host 和明确缺少能力降级，拒绝或容量耗尽时不自动重连', async () => {
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
      message: 'old',
    }),
  )
  expect(await read()).toBeNull()
  const denied = new JsonRpcResponseError({
    code: HARNESS_RPC_ERROR_CODE,
    message: 'denied',
    data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
  })
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'unsupported',
      data: {
        code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
        retryable: false,
      },
    }),
  )
  expect(await read()).toBeNull()
  request.mockRejectedValueOnce(denied)
  await expect(read()).rejects.toBe(denied)
  connect.mockRejectedValueOnce(new Error('capacity'))
  await expect(read()).rejects.toThrow('capacity')
  expect(request).toHaveBeenCalledTimes(3)
  expect(create).toHaveBeenCalledTimes(4)
})

test.each(['connect', 'request'])(
  '在 %s 时卸载关闭独占连接，迟到结果无法提交',
  async (phase) => {
    const controller = new AbortController()
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    if (phase === 'connect')
      connect.mockImplementationOnce(async () => {
        entered.resolve()
        await resume.promise
        return binding
      })
    else
      request.mockImplementationOnce(async () => {
        entered.resolve()
        await resume.promise
        return directory
      })
    const job = read(controller.signal)
    await entered.promise
    controller.abort()
    expect(close).toHaveBeenCalledTimes(1)
    if (phase === 'connect') expect(request).not.toHaveBeenCalled()
    else expect(request.mock.calls[0]?.[2].signal.aborted).toBe(true)
    resume.resolve()
    await expect(job).rejects.toThrow()
  },
)
