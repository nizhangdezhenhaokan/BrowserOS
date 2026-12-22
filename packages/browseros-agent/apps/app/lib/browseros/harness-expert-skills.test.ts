import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'

const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const current = mock(async () => ({ incognito: false }))
const identity = { hostEpoch: 'host', profileId: 'profile', subjectId: 'owner' }
const binding = {
  hostEpoch: 'host',
  session: { connectionId: 'one', profileId: 'profile', subjectId: 'owner' },
}
const params = { expertId: 'archive', expertRevision: crypto.randomUUID() }
const target = {
  ...params,
  catalogRevision: 3,
  scope: JSON.stringify(identity),
  skillNames: ['Read'],
}
const skills = [{ name: 'Read', description: 'Summarize', tags: ['read'] }]
const result = { ...params, catalogRevision: 3, skills }
const connect = mock(async () => binding)
const request = mock(
  async (_method: string, _params: object, _options: { signal: AbortSignal }) =>
    result,
)
const sockets: AbortController[] = []
const close = mock(() => {})
const create = mock(() => {
  const controller = new AbortController()
  sockets.push(controller)
  return {
    connect,
    request,
    close: () => {
      close()
      controller.abort()
    },
    connectionSignal: controller.signal,
  }
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
mock.module('@wxt-dev/storage', () => ({ storage: {} }))
const { readHarnessExpertSkills } = await import('./harness-expert-skills')
const reconnecting = mock(() => {})
const read = (signal = new AbortController().signal) =>
  readHarnessExpertSkills(target, signal, reconnecting)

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
  expect(close).toHaveBeenCalledTimes(sockets.length)
  expect(sockets.every((socket) => socket.signal.aborted)).toBe(true)
  sockets.length = 0
  mock.clearAllMocks()
})

test('仅发送原版本引用，不把目录或连接身份作为业务参数，核对目录版本、技能名称和顺序', async () => {
  expect(await read()).toEqual(skills)
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
    'agent/expert/skills/read',
    params,
  ])
  for (const change of [
    { expertId: 'other' },
    { expertRevision: crypto.randomUUID() },
    { catalogRevision: 4 },
    { skills: [] },
    { skills: [{ name: 'Changed', description: '', tags: [] }] },
  ]) {
    request.mockResolvedValueOnce({ ...result, ...change })
    expect(await read()).toBe('stale')
  }
  request.mockResolvedValueOnce({
    ...result,
    skills: [{ name: 'Next', description: '', tags: [] }, ...skills],
  })
  expect(
    await readHarnessExpertSkills(
      { ...target, skillNames: ['Read', 'Next'] },
      new AbortController().signal,
      reconnecting,
    ),
  ).toBe('stale')
  expect(reconnecting).not.toHaveBeenCalled()
})

test('隐身及已卸载视图不取票，Host、Profile、主体变化不查询', async () => {
  current.mockResolvedValueOnce({ incognito: true })
  expect(await read()).toBe('stale')
  await expect(read(AbortSignal.abort())).rejects.toThrow()
  expect(create).not.toHaveBeenCalled()
  for (const changed of [
    { ...binding, hostEpoch: 'new-host' },
    { ...binding, session: { ...binding.session, profileId: 'other' } },
    { ...binding, session: { ...binding.session, subjectId: 'other' } },
  ]) {
    connect.mockResolvedValueOnce(changed)
    expect(await read()).toBe('stale')
  }
  expect(request).not.toHaveBeenCalled()
})

test('已握手断线换票重读原版本，新连接 ID 不改变身份，重连时换主体会停止', async () => {
  const disconnect = async () => {
    sockets.at(-1)?.abort()
    throw new Error('disconnected')
  }
  request.mockImplementationOnce(disconnect)
  connect.mockResolvedValueOnce(binding).mockResolvedValueOnce({
    ...binding,
    session: { ...binding.session, connectionId: 'next' },
  })
  expect(await read()).toEqual(skills)
  expect(request.mock.calls.map((c) => c.slice(0, 2))).toEqual(
    Array(2).fill(['agent/expert/skills/read', params]),
  )
  request.mockImplementationOnce(disconnect)
  connect
    .mockResolvedValueOnce(binding)
    .mockResolvedValueOnce({ ...binding, hostEpoch: 'other' })
  expect(await read()).toBe('stale')
  expect(request).toHaveBeenCalledTimes(3)
  expect(reconnecting).toHaveBeenCalledTimes(2)
})

test('连续断线只重连三次，离开正在退避的标签终止后续取票', async () => {
  const disconnect = async () => {
    sockets.at(-1)?.abort()
    throw new Error('disconnected')
  }
  for (let i = 0; i < 4; i++) request.mockImplementationOnce(disconnect)
  await expect(read()).rejects.toThrow('专家技能连接已断开')
  expect(reconnecting).toHaveBeenCalledTimes(3)
  expect(close).toHaveBeenCalledTimes(4)

  const controller = new AbortController()
  request.mockImplementationOnce(disconnect)
  reconnecting.mockImplementationOnce(() =>
    queueMicrotask(() => controller.abort()),
  )
  await expect(read(controller.signal)).rejects.toThrow()
  expect(reconnecting).toHaveBeenCalledTimes(4)
  expect(create).toHaveBeenCalledTimes(5)
  expect(close).toHaveBeenCalledTimes(5)
}, 10_000)

test('旧 Host 降级，撤权与换版清除，容量拒绝和握手失败不自动重连', async () => {
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
      message: 'old',
    }),
  )
  expect(await read()).toBe('unsupported')
  for (const code of [
    HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    HARNESS_ERROR_CODES.RESOURCE_EXHAUSTED,
  ]) {
    const error = new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'no',
      data: { code, retryable: false },
    })
    request.mockRejectedValueOnce(error)
    if (code === HARNESS_ERROR_CODES.RESOURCE_EXHAUSTED)
      await expect(read()).rejects.toBe(error)
    else
      expect(await read()).toBe(
        code === HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED
          ? 'unsupported'
          : 'stale',
      )
  }
  connect.mockRejectedValueOnce(new Error('no ticket'))
  await expect(read()).rejects.toThrow('no ticket')
  expect(reconnecting).not.toHaveBeenCalled()
})

test('在途卸载立即交还连接，忽略迟到的技能明细', async () => {
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<typeof result>()
  request.mockImplementationOnce(() => {
    entered.resolve()
    return held.promise
  })
  const job = read(controller.signal)
  await entered.promise
  controller.abort()
  expect(close).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]?.[2].signal.aborted).toBe(true)
  held.resolve(result)
  await expect(job).rejects.toThrow()
  expect(reconnecting).not.toHaveBeenCalled()
})
