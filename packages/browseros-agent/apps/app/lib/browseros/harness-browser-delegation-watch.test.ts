import { afterEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  BrowserDelegation,
  WatchTaskDetail,
} from '@browseros/harness-client-ui/browser-progress'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import type { RecentHarnessBrowserReceipt } from './harness-browser-receipt'

const target = { threadId: 'thread', turnId: 'turn', acceptedSeq: 3 }
const saved: RecentHarnessBrowserReceipt = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'owner',
  receipt: { ...target, status: 'created' },
}
const identity = {
  hostEpoch: saved.hostEpoch,
  session: {
    profileId: saved.profileId,
    subjectId: saved.subjectId,
    connectionId: 'first',
  },
  capabilities: {
    transport: { subscriptions: true, maxSubscriptionsPerConnection: 2 },
  },
}
const child = {
  status: 'running',
  throughSeq: 14,
  settled: false,
  axStatus: 'authorized',
} as const
const delegation = {
  approval: 'approve_once',
  status: 'dispatched',
  child,
} as const
const response = { ...target, throughSeq: 12, delegation }
const dispatched = {
  ...response,
  delegation: {
    ...delegation,
    child: { ...child, throughSeq: 15, axStatus: 'dispatched' },
  },
} as const
const ended = {
  ...response,
  throughSeq: 17,
  delegation: {
    ...delegation,
    status: 'succeeded',
    child: {
      status: 'completed',
      throughSeq: 21,
      settled: true,
      axStatus: 'failed',
    },
  },
} as const
const watchMethod = 'browser/turn/delegation/watch'
const readMethod = 'browser/turn/delegation/read'
const watching = { status: 'watching' }
type Notify = (notification: HarnessServerNotification) => void
const connect = mock(async () => identity)
const request = mock(
  async (
    method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => (method === watchMethod ? watching : response),
)
function socket(notify: Notify) {
  const live = new AbortController()
  const close = mock(() => live.abort())
  return {
    connectionSignal: live.signal,
    disconnect: () => live.abort(),
    close,
    connect,
    request,
    notify,
    changed(status: 'watching' | 'ended' = 'watching') {
      notify({
        jsonrpc: '2.0',
        method: 'browser/turn/delegation/changed',
        params: { status },
      })
    },
  }
}
const sockets: ReturnType<typeof socket>[] = []
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient(notify: Notify) {
    const next = socket(notify)
    sockets.push(next)
    return next
  },
}))
const { createBrowserDelegationReader } = await import(
  './harness-browser-delegation'
)
const { createBrowserDelegationWatch } = await import(
  './harness-browser-delegation-watch'
)
const { createBrowserTurnWatch } = await import('./harness-browser-turn-watch')
const { withOriginalBrowserConnection } = await import('./harness-browser-turn')
const views: AbortController[] = []
const tick = () => Bun.sleep(0)
function page(read = createBrowserDelegationReader(saved)) {
  const lifetime = new AbortController()
  views.push(lifetime)
  const update = mock<Parameters<WatchTaskDetail<BrowserDelegation>>[1]>(
    () => {},
  )
  let floor = 8
  const watch = createBrowserDelegationWatch(
    createBrowserTurnWatch(saved),
    read,
  )(() => floor)
  const handle = watch(lifetime.signal, update)
  return {
    ...handle,
    update,
    last: () => update.mock.calls.at(-1)?.[0],
    close: () => lifetime.abort(),
    advance: (next: number) => {
      floor = next
    },
  }
}
function current() {
  const active = sockets.at(-1)
  if (!active) throw new Error('缺少签名连接')
  return active
}
const methods = () => request.mock.calls.map(([method]) => method)
afterEach(async () => {
  for (const view of views.splice(0)) view.abort()
  await tick()
  for (const current of sockets.splice(0))
    expect(current.close).toHaveBeenCalledTimes(1)
  for (const [method, params, { signal }] of request.mock.calls) {
    if (method === readMethod || method === watchMethod)
      expect(params).toEqual(target)
    expect(signal).toBeInstanceOf(AbortSignal)
  }
  mock.clearAllMocks()
})

test('先订阅再补读，通知不结算任务，连续变化只再读一次，结束提示仍需回读', async () => {
  const opening = Promise.withResolvers<unknown>()
  const first = Promise.withResolvers<unknown>()
  request
    .mockReturnValueOnce(opening.promise)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(dispatched)
    .mockResolvedValueOnce(ended)
  const ui = page()
  await tick()
  expect(methods()).toEqual([watchMethod])
  opening.resolve(watching)
  await tick()
  for (let i = 0; i < 9; i++) current().changed()
  ui.refresh()
  expect(methods()).toEqual([watchMethod, readMethod])
  expect(ui.update).not.toHaveBeenCalled()
  first.resolve(response)
  await tick()
  expect(ui.last()).toEqual({
    state: 'ready',
    mode: 'watching',
    detail: dispatched.delegation,
  })
  expect(methods()).toEqual([watchMethod, readMethod, readMethod])
  current().notify({ jsonrpc: '2.0', method: 'workspace/read/grant/changed' })
  await tick()
  expect(request).toHaveBeenCalledTimes(3)
  current().changed('ended')
  await tick()
  expect(ui.last()).toEqual({
    state: 'ready',
    mode: 'ended',
    detail: ended.delegation,
  })
  expect(current().close).toHaveBeenCalledTimes(1)
  current().changed()
  ui.refresh()
  await tick()
  expect(request).toHaveBeenCalledTimes(4)
  expect(sockets).toHaveLength(1)
})

test('根取消回执或最终提示先到时丢弃旧委派视图，最后一次回读保持 AX 失败', async () => {
  const first = Promise.withResolvers<unknown>()
  request
    .mockResolvedValueOnce(watching)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(ended)
  const ui = page()
  await tick()
  ui.advance(16)
  current().changed('ended')
  first.resolve(response)
  await tick()
  expect(ui.update).toHaveBeenCalledTimes(1)
  expect(ui.last()).toMatchObject({
    state: 'ready',
    mode: 'ended',
    detail: ended.delegation,
  })
})

test.each(['hostEpoch', 'profileId', 'subjectId'] as const)(
  '连接换代后 %s 改变，禁止订阅、读取或写入',
  async (field) => {
    connect.mockResolvedValueOnce(
      field === 'hostEpoch'
        ? { ...identity, hostEpoch: 'other' }
        : { ...identity, session: { ...identity.session, [field]: 'other' } },
    )
    const ui = page()
    await tick()
    expect(ui.last()).toEqual({ state: 'unavailable' })
    expect(request).not.toHaveBeenCalled()
  },
)

test.each([
  [-32601, undefined, true],
  [-32000, 'CAPABILITY_UNSUPPORTED', true],
  [-32000, 'STALE_RESOURCE', false],
  [-32000, 'PERMISSION_DENIED', false],
  [-32000, 'HOST_UNAVAILABLE', false],
] as const)(
  '监听错误 %s %s 仅旧 Host 可降级为手动读取',
  async (code, reason, manual) => {
    request.mockRejectedValueOnce(
      new JsonRpcResponseError({
        code,
        message: 'private',
        ...(reason && { data: { code: reason, retryable: false } }),
      }),
    )
    const ui = page()
    await tick()
    expect(ui.last()).toEqual(
      manual
        ? { state: 'ready', mode: 'manual', detail: delegation }
        : { state: 'unavailable' },
    )
    expect(methods()).toEqual(
      manual ? [watchMethod, readMethod] : [watchMethod],
    )
    expect(current().close).toHaveBeenCalledTimes(1)
  },
)

test('传输无订阅能力仅查询，原任务已结束的回执只补查一次', async () => {
  connect.mockResolvedValueOnce({
    ...identity,
    capabilities: {
      transport: { subscriptions: false, maxSubscriptionsPerConnection: 0 },
    },
  })
  const manual = page()
  await tick()
  expect(manual.last()).toMatchObject({ mode: 'manual' })
  expect(methods()).toEqual([readMethod])
  request
    .mockResolvedValueOnce({ status: 'ended' })
    .mockResolvedValueOnce(ended)
  const finished = page()
  await tick()
  expect(finished.last()).toMatchObject({
    mode: 'ended',
    detail: ended.delegation,
  })
  expect(methods()).toEqual([readMethod, watchMethod, readMethod])
})

test('断线后换票、重订阅并补查，旧代提示与回退水位不能覆盖新代', async () => {
  const ui = page()
  await tick()
  const old = current()
  request.mockResolvedValueOnce(watching).mockResolvedValueOnce(dispatched)
  old.disconnect()
  await tick()
  expect(ui.last()).toEqual({ state: 'reconnecting' })
  await Bun.sleep(550)
  expect(sockets).toHaveLength(2)
  expect(methods()).toEqual([watchMethod, readMethod, watchMethod, readMethod])
  expect(ui.last()).toMatchObject({
    mode: 'watching',
    detail: dispatched.delegation,
  })
  old.changed('ended')
  await tick()
  expect(request).toHaveBeenCalledTimes(4)
  current().changed()
  await tick()
  expect(ui.last()).toEqual({ state: 'unavailable' })
  expect(current().close).toHaveBeenCalledTimes(1)
})

test('重连等待期间收起，不再开启连接', async () => {
  const ui = page()
  await tick()
  current().disconnect()
  await tick()
  ui.close()
  await Bun.sleep(550)
  expect(sockets).toHaveLength(1)
  expect(methods()).toEqual([watchMethod, readMethod])
})

test('连续握手中断只重试三次，耗尽时等待用户重试', async () => {
  for (let i = 0; i < 4; i++)
    connect.mockRejectedValueOnce(new Error('offline'))
  const ui = page()
  const until = performance.now() + 5_000
  while (ui.last()?.state !== 'unavailable' && performance.now() < until)
    await Bun.sleep(20)
  expect(ui.update.mock.calls.map(([next]) => next.state)).toEqual([
    'reconnecting',
    'reconnecting',
    'reconnecting',
    'unavailable',
  ])
  expect(connect).toHaveBeenCalledTimes(4)
  expect(request).not.toHaveBeenCalled()
}, 6_000)

test.each(['valid', 'foreign', 'aborted', 'offline'] as const)(
  '握手期间的 Shell 操作共享一次取票，验证原身份后才能执行 %s',
  async (mode) => {
    const handshake = Promise.withResolvers<typeof identity>()
    connect.mockReturnValueOnce(handshake.promise)
    const ui = page()
    const action = new AbortController()
    const control = withOriginalBrowserConnection(
      saved,
      action.signal,
      (client, signal) => client.interrupt(saved.receipt, signal),
    )
    expect(sockets).toHaveLength(1)
    expect(request).not.toHaveBeenCalled()
    if (mode === 'aborted') action.abort()
    if (mode !== 'foreign') ui.close()
    if (mode === 'offline') handshake.reject(new Error('offline'))
    else
      handshake.resolve(
        mode === 'foreign' ? { ...identity, hostEpoch: 'other' } : identity,
      )
    if (mode === 'valid') {
      await control
      expect(methods()).toEqual(['browser/turn/interrupt'])
    } else {
      await expect(control).rejects.toThrow()
      expect(request).not.toHaveBeenCalled()
    }
    await tick()
    if (mode === 'foreign') expect(ui.last()).toEqual({ state: 'unavailable' })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(current().close).toHaveBeenCalledTimes(1)
  },
)

test('原观察的迟到响应不推进重挂后的校验基线', async () => {
  const late = Promise.withResolvers<unknown>()
  const read = createBrowserDelegationReader(saved)
  request.mockResolvedValueOnce(watching).mockReturnValueOnce(late.promise)
  const first = page(read)
  await tick()
  first.close()
  expect(request.mock.calls.at(-1)?.[2].signal.aborted).toBe(true)
  const second = page(read)
  late.resolve(ended)
  await tick()
  expect(first.update).not.toHaveBeenCalled()
  expect(second.last()).toMatchObject({ mode: 'watching', detail: delegation })
})

test.each(['approval/respond', 'browser/turn/interrupt'] as const)(
  '同一原接纳借用本代连接，收起不掐断在途 %s 回执',
  async (method) => {
    const ui = page()
    await tick()
    const reply = Promise.withResolvers<unknown>()
    request.mockReturnValueOnce(reply.promise)
    const decision = {
      threadId: target.threadId,
      turnId: target.turnId,
      approvalId: 'card',
      invocationId: 'call',
      decision: 'approve_once',
    } as const
    const control = withOriginalBrowserConnection<unknown>(
      saved,
      new AbortController().signal,
      (client, signal) =>
        method === 'approval/respond'
          ? client.respondApproval(decision, signal)
          : client.interrupt(saved.receipt, signal),
    )
    await tick()
    ui.close()
    expect(current().close).not.toHaveBeenCalled()
    expect(request.mock.calls.at(-1)?.[2].signal.aborted).toBe(false)
    expect(sockets).toHaveLength(1)
    expect(methods()).toEqual([watchMethod, readMethod, method])
    reply.resolve({ status: 'confirmed' })
    expect(await control).toEqual({ status: 'confirmed' })
    expect(current().close).toHaveBeenCalledTimes(1)
  },
)

test('控制请求中断后重连只读，换接纳不会复用前一个视图的连接', async () => {
  page()
  await tick()
  const observer = current()
  await withOriginalBrowserConnection(
    { ...saved },
    new AbortController().signal,
    async () => {},
  )
  expect(sockets).toHaveLength(2)
  expect(current().close).toHaveBeenCalledTimes(1)
  const late = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(late.promise)
  const waiting = withOriginalBrowserConnection(
    saved,
    new AbortController().signal,
    (client, signal) => client.interrupt(saved.receipt, signal),
  )
  await tick()
  expect(methods().at(-1)).toBe('browser/turn/interrupt')
  observer.disconnect()
  late.resolve({ status: 'cancelled' })
  await expect(waiting).rejects.toThrow()
  await Bun.sleep(550)
  expect(methods()).toEqual([
    watchMethod,
    readMethod,
    'browser/turn/interrupt',
    watchMethod,
    readMethod,
  ])
})
