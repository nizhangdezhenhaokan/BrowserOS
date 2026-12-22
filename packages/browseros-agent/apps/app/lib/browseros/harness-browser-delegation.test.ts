import { afterEach, expect, mock, test } from 'bun:test'
import type { RecentHarnessBrowserReceipt } from './harness-browser-receipt'

const target = { threadId: 'thread', turnId: 'turn', acceptedSeq: 3 }
const saved: RecentHarnessBrowserReceipt = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'owner',
  receipt: { ...target, status: 'created' },
}
const connection = {
  hostEpoch: saved.hostEpoch,
  session: {
    profileId: saved.profileId,
    subjectId: saved.subjectId,
    connectionId: 'fresh',
  },
}
const child = {
  status: 'running',
  throughSeq: 51,
  axStatus: 'dispatched',
  settled: false,
} as const
const delegation = {
  approval: 'approve_once',
  status: 'dispatched',
  child,
} as const
const response = { ...target, throughSeq: 12, delegation }
const connect = mock(async () => connection)
const close = mock(() => {})
const request = mock(
  async (
    _method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => response,
)
const create = mock(() => ({ connect, close, request }))
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
const { createBrowserDelegationReader } = await import(
  './harness-browser-delegation'
)
const signal = new AbortController().signal

afterEach(() => {
  expect(close).toHaveBeenCalledTimes(create.mock.calls.length)
  for (const [method, params, options] of request.mock.calls) {
    expect(method).toBe('browser/turn/delegation/read')
    expect(params).toEqual(target)
    expect(options.signal).toBeInstanceOf(AbortSignal)
  }
  mock.clearAllMocks()
})

test('每次显式查询独占签名连接，父水位不动时允许子水位独立前进，返回值不含控制身份', async () => {
  const read = createBrowserDelegationReader(saved)
  expect(connect).not.toHaveBeenCalled()
  request.mockResolvedValueOnce({
    ...response,
    throughSeq: 6,
    delegation: null,
  })
  expect(await read(signal, 6)).toBeNull()
  expect(await read(signal, 8)).toEqual(delegation)
  const completed = {
    ...child,
    throughSeq: 55,
    status: 'completed',
    axStatus: 'failed',
  } as const
  request.mockResolvedValueOnce({
    ...response,
    delegation: { ...delegation, child: completed },
  })
  expect(await read(signal, 12)).toEqual({ ...delegation, child: completed })
  const next = {
    ...delegation,
    status: 'succeeded',
    child: { ...completed, settled: true },
  } as const
  request.mockResolvedValueOnce({
    ...response,
    throughSeq: 16,
    delegation: next,
  })
  expect(await read(signal, 15)).toEqual(next)
  await expect(read(signal, 12)).rejects.toThrow()
  expect(create).toHaveBeenCalledTimes(5)
})

test.each([
  { ...connection, hostEpoch: 'rotated' },
  { ...connection, session: { ...connection.session, profileId: 'foreign' } },
  { ...connection, session: { ...connection.session, subjectId: 'foreign' } },
])('身份变化不能向新连接发送旧身份的委派查询 %#', async (other) => {
  connect.mockResolvedValueOnce(other)
  await expect(
    createBrowserDelegationReader(saved)(signal, 5),
  ).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})

test('拒绝串任务、过旧结果、同水位冲突、终态回退和意外的子正文', async () => {
  const read = createBrowserDelegationReader(saved)
  for (const delta of [
    { threadId: 'other' },
    { turnId: 'other' },
    { acceptedSeq: 4 },
    { throughSeq: 7 },
    { delegation: { ...delegation, child: { ...child, output: 'private' } } },
  ]) {
    request.mockResolvedValueOnce({ ...response, ...delta })
    await expect(read(signal, 8)).rejects.toThrow()
  }
  expect(await read(signal, 8)).toEqual(delegation)
  for (const delta of [
    { throughSeq: 11 },
    { throughSeq: 13, delegation: null },
    { delegation: { ...delegation, status: 'failed' } },
    {
      throughSeq: 13,
      delegation: { approval: 'reject', status: 'failed', child: null },
    },
    { throughSeq: 13, delegation: { ...delegation, child: null } },
    { throughSeq: 13, delegation: { ...delegation, status: 'authorized' } },
    ...[
      { throughSeq: 50 },
      { axStatus: 'succeeded' },
      { status: 'cancelling' },
      { throughSeq: 55, axStatus: 'authorized' },
      { throughSeq: 55, axStatus: null },
    ].map((patch) => ({
      delegation: { ...delegation, child: { ...child, ...patch } },
    })),
  ]) {
    request.mockResolvedValueOnce({ ...response, ...delta })
    await expect(read(signal, 8)).rejects.toThrow()
  }
  const done = {
    ...child,
    throughSeq: 61,
    axStatus: 'succeeded',
    status: 'completed',
    settled: true,
  }
  request.mockResolvedValueOnce({
    ...response,
    throughSeq: 15,
    delegation: { ...delegation, child: done },
  })
  await read(signal, 12)
  for (const patch of [
    { settled: false },
    { throughSeq: 62 },
    { throughSeq: 65, axStatus: 'failed' },
    { throughSeq: 66, status: 'cancelled' },
  ]) {
    request.mockResolvedValueOnce({
      ...response,
      throughSeq: 17,
      delegation: { ...delegation, child: { ...done, ...patch } },
    })
    await expect(read(signal, 12)).rejects.toThrow()
  }
})

test('收起时释放未完成的签名读取，迟到返回不能推进下一次查询的水位', async () => {
  const late = Promise.withResolvers<unknown>()
  const view = new AbortController()
  const read = createBrowserDelegationReader(saved)
  request.mockReturnValueOnce(late.promise)
  const waiting = read(view.signal, 12)
  await Bun.sleep(0)
  view.abort()
  expect(close).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]?.[2].signal.aborted).toBe(true)
  late.resolve({ ...response, throughSeq: 38 })
  await expect(waiting).rejects.toThrow()
  expect(await read(signal, 12)).toEqual(delegation)
  await expect(read(view.signal, 12)).rejects.toThrow()
  expect(create).toHaveBeenCalledTimes(2)
})
