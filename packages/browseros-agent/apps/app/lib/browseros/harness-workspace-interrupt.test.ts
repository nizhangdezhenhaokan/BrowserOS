import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import { createWorkspaceTaskInterrupt } from '@browseros/harness-client-ui/workspace-progress'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import {
  HARNESS_ERROR_CODES,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const recent = 'session:harness.workspace.recent-receipt'
const attempts = 'session:harness.workspace.pending-interrupt'
const target = { threadId: 'thread', turnId: 'turn' }
const receipt = { ...target, acceptedSeq: 3, status: 'created' } as const
const saved = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
  receipt,
  workspaceId: crypto.randomUUID(),
}
const next = { ...saved, receipt: { ...receipt, turnId: 'later' } }
const original = { attemptId: crypto.randomUUID(), target: saved }
const successor = { ...original, attemptId: crypto.randomUUID() }
const running = { throughSeq: 8, turn: { ...receipt, status: 'running' } }
const stopping = { ...target, throughSeq: 10, status: 'cancelling' }
const finished = { throughSeq: 12, turn: { ...receipt, status: 'cancelled' } }
const page = Object.assign(new EventTarget(), { hidden: false })
const session = new Map<string, unknown>()
const watchers = new Map<string, Set<() => void>>()
function update(key: string, value?: unknown) {
  if (value === undefined) session.delete(key)
  else session.set(key, value)
  for (const listener of watchers.get(key) ?? []) listener()
}
const setItem = mock(async (key: string, value: unknown) => update(key, value))
const getItem = mock(async (key: string) => session.get(key))
mock.module('@wxt-dev/storage', () => ({
  storage: {
    setItem,
    getItem,
    removeItem: async (key: string) => update(key),
    watch(key: string, listener: () => void) {
      const set = watchers.get(key) ?? new Set<() => void>()
      watchers.set(key, set)
      set.add(listener)
      return () => set.delete(listener)
    },
  },
}))

const sockets: AbortController[] = []
const request = mock(
  async (
    method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => {
    if (method === 'turn/read') return running
    if (method === 'turn/interrupt') return stopping
    throw new Error(method)
  },
)
const unsubscribe = mock(async () => {})
const subscribeThread = mock(
  async (
    _params: unknown,
    _consumer: { applyEvent: (event: unknown) => void },
  ) => ({ unsubscribe }),
)
let binding = saved
const create = mock(() => {
  const socket = new AbortController()
  sockets.push(socket)
  const initialization = {
    hostEpoch: binding.hostEpoch,
    session: { ...binding, connectionId: String(sockets.length) },
    capabilities: {
      transport: { subscriptions: true, maxSubscriptionsPerConnection: 2 },
    },
  }
  return {
    initialization,
    connectionSignal: socket.signal,
    connect: async () => initialization,
    request,
    subscribeThread,
    close: () => socket.abort(),
  }
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
const preview = mock(async (_saved: unknown, invalidated: AbortSignal) => ({
  text: '原结果',
  bytes: 9,
  omittedBytes: 0,
  invalidated,
}))
mock.module('./harness-workspace-preview', () => ({
  openHarnessWorkspacePreview: preview,
}))
const { createSidebarWorkspaceProgress } = await import(
  './harness-workspace-progress'
)
const { createHarnessWorkspaceTaskClient } = await import(
  './harness-workspace-task'
)

const previous = new Map<string, PropertyDescriptor | undefined>()
function install(key: string, value: unknown) {
  if (!previous.has(key))
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value })
}
const tick = () => Bun.sleep(0)
const releases = new Set<() => void>()
let locks: ReturnType<typeof createTestSessionLocks>
beforeEach(() => {
  binding = saved
  session.set(recent, saved)
  page.hidden = false
  install('chrome', { browserOS: { getHarnessConnection() {} } })
  install('document', page)
  install('window', new EventTarget())
  locks = createTestSessionLocks((key) => expect(key).toBe(attempts))
  install('navigator', { locks })
})
afterEach(async () => {
  for (const release of releases) release()
  releases.clear()
  await tick()
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  previous.clear()
  for (const socket of sockets) expect(socket.signal.aborted).toBe(true)
  for (const set of watchers.values()) expect(set.size).toBe(0)
  for (const [method, params] of request.mock.calls) {
    expect(['turn/read', 'turn/interrupt']).toContain(method)
    expect(params).toEqual(target)
  }
  expect(unsubscribe.mock.calls.length).toBe(subscribeThread.mock.calls.length)
  sockets.length = 0
  watchers.clear()
  session.clear()
  mock.clearAllMocks()
})
function calls() {
  return request.mock.calls.map(([method]) => method)
}
async function mount() {
  const controls = createWorkspaceTaskInterrupt()
  const progress = createSidebarWorkspaceProgress(controls)
  const leave = progress.subscribe(() => {})
  releases.add(leave)
  const source = { progress, leave, ...controls.source }
  await tick()
  return {
    ...source,
    async view() {
      const entry = source.progress.getSnapshot()
      if (entry.state !== 'available') throw new Error('缺少上次读取')
      entry.view()
      await tick()
    },
    cancel() {
      const { action } = source.getSnapshot()
      if (!action) throw new Error('缺少取消操作')
      source.interrupt(action)
      source.interrupt(action)
    },
    async check() {
      const [item] = source.getSnapshot().checks
      if (!item) throw new Error('缺少核对入口')
      source.verify(item)
      source.verify(item)
      await tick()
    },
  }
}
function notify(seq: number) {
  const listener = subscribeThread.mock.calls.at(-1)?.[1]
  if (!listener) throw new Error('缺少订阅')
  listener.applyEvent({
    profileId: saved.profileId,
    ...target,
    seq,
    type: HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
    payload: { turn: finished.turn },
  })
}

test('普通查询只给 Slot 进度，显式点击一次，确认 cancelling 后仍精确跟踪到原终态', async () => {
  const ui = await mount()
  expect(calls()).toEqual([])
  expect(ui.getSnapshot().action).toBeUndefined()
  await ui.view()
  expect(Object.keys(ui.progress.getSnapshot()).sort()).toEqual([
    'dismiss',
    'state',
    'status',
  ])
  const pending = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(pending.promise)
  update(recent, next)
  await tick()
  ui.cancel()
  await tick()
  expect(ui.getSnapshot().busy).toBe(true)
  expect(calls()).toEqual(['turn/read', 'turn/interrupt'])
  expect(session.get(attempts)).toEqual({
    entries: [{ attemptId: expect.any(String), target: saved }],
  })
  pending.resolve(stopping)
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelling' })
  expect(ui.getSnapshot()).toMatchObject({
    busy: false,
    action: undefined,
    checks: [],
  })
  expect(session.has(attempts)).toBe(false)
  expect(unsubscribe).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(finished)
  notify(12)
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelled' })
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(calls()).toEqual(['turn/read', 'turn/interrupt', 'turn/read'])
})

test('取消确认抢先到达时，较早的在途状态不会撤销终态订阅', async () => {
  const ui = await mount()
  await ui.view()
  const pending = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(pending.promise)
  notify(9)
  await tick()
  ui.cancel()
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelling' })
  pending.resolve({ ...running, throughSeq: 9 })
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelling' })
  expect(unsubscribe).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(finished)
  notify(12)
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelled' })
  expect(calls()).toEqual([
    'turn/read',
    'turn/read',
    'turn/interrupt',
    'turn/read',
  ])
})

test('取消前已经完成时接受真实终态，保留原授予的按需预览', async () => {
  const ui = await mount()
  await ui.view()
  request.mockResolvedValueOnce({ ...stopping, status: 'completed' })
  ui.cancel()
  await tick()
  const displayed = ui.progress.getSnapshot()
  expect(displayed).toMatchObject({ state: 'status', status: 'completed' })
  if (displayed.state !== 'status' || !displayed.readResult)
    throw new Error('缺少结果入口')
  expect(preview).not.toHaveBeenCalled()
  expect((await displayed.readResult(new AbortController().signal)).text).toBe(
    '原结果',
  )
  expect(preview.mock.calls[0]?.[0]).toEqual(saved)
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(session.has(attempts)).toBe(false)
})

test('设置页与 Shell 共用原任务锁，一页提交另一页等待核对', async () => {
  const ui = await mount()
  await ui.view()
  const settings = createHarnessWorkspaceTaskClient()
  const page = new AbortController()
  const { connection } = await settings.queryOriginalTask(saved, page.signal)
  const pending = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(pending.promise)
  const answer = settings.interrupt(saved, connection)
  ui.cancel()
  await tick()
  expect(calls()).toEqual(['turn/read', 'turn/read', 'turn/interrupt'])
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(ui.getSnapshot().checks).toHaveLength(1)
  pending.resolve(stopping)
  await answer
  settings.close()
  await tick()
  expect(ui.getSnapshot().checks).toHaveLength(0)
  expect(ui.getSnapshot().action).toBeUndefined()
  request.mockResolvedValueOnce(finished)
  notify(12)
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelled' })
  expect(ui.getSnapshot().notice).toBeUndefined()
})

test('未确认时重挂只发现原尝试，更新接纳不覆盖入口，显式核对仍在运行后才允许再次取消', async () => {
  const first = await mount()
  await first.view()
  request.mockRejectedValueOnce(new Error('回执未知'))
  first.cancel()
  await tick()
  const id = first.getSnapshot().checks[0]?.attemptId
  expect(id).toBeString()
  expect(first.getSnapshot().action).toBeUndefined()
  first.leave()
  update(recent, next)
  const ui = await mount()
  expect(calls()).toEqual(['turn/read', 'turn/interrupt'])
  expect(ui.getSnapshot().checks[0]?.attemptId).toBe(id)
  await ui.check()
  expect(calls()).toEqual(['turn/read', 'turn/interrupt', 'turn/read'])
  expect(ui.getSnapshot().action?.checkedAttemptId).toBe(id)
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'running' })
  expect(subscribeThread.mock.calls.at(-1)?.[0]).toEqual({
    threadId: target.threadId,
    afterSeq: running.throughSeq,
  })
  const second = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(second.promise)
  ui.cancel()
  await tick()
  expect(ui.getSnapshot().checks[0]?.attemptId).not.toBe(id)
  expect(sockets).toHaveLength(2)
  second.resolve(stopping)
  await tick()
  expect(calls()).toEqual([
    'turn/read',
    'turn/interrupt',
    'turn/read',
    'turn/interrupt',
  ])
  expect(ui.getSnapshot().checks).toHaveLength(0)
})

test('取消在途隐藏页面时中止本地等待，迟到成功不能结清原尝试，手动换票核对终态', async () => {
  const ui = await mount()
  await ui.view()
  const pending = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(pending.promise)
  ui.cancel()
  await tick()
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  pending.resolve(stopping)
  await tick()
  expect(request.mock.calls[1]?.[2].signal.aborted).toBe(true)
  expect(ui.getSnapshot()).toMatchObject({
    busy: false,
    action: undefined,
    checks: [],
  })
  expect(session.has(attempts)).toBe(true)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  await tick()
  expect(sockets).toHaveLength(1)
  request.mockResolvedValueOnce(finished)
  await ui.check()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelled' })
  expect(ui.getSnapshot().checks).toHaveLength(0)
  expect(session.has(attempts)).toBe(false)
  expect(calls()).toEqual(['turn/read', 'turn/interrupt', 'turn/read'])
  expect(sockets).toHaveLength(2)
})

test.each([
  { threadId: 'other' },
  { turnId: 'other' },
  { throughSeq: 7 },
  { throughSeq: 8 },
])('错目标、回退或同水位冲突的取消回执保留核对入口 %p', async (fields) => {
  const ui = await mount()
  await ui.view()
  request.mockResolvedValueOnce({ ...stopping, ...fields })
  ui.cancel()
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'running' })
  expect(ui.getSnapshot().checks).toHaveLength(1)
  expect(ui.getSnapshot().action).toBeUndefined()
  request.mockResolvedValueOnce({ ...finished, throughSeq: 7 })
  await ui.check()
  expect(ui.progress.getSnapshot().state).toBe('unavailable')
  expect(session.has(attempts)).toBe(true)
  expect(ui.getSnapshot().action).toBeUndefined()
})

test.each(['hostEpoch', 'profileId', 'subjectId'])(
  '重挂排除错误 %s，手动核对不能跨身份',
  async (key) => {
    const other = { ...saved, [key]: 'different' }
    update(attempts, { entries: [original, { ...successor, target: other }] })
    const ui = await mount()
    expect(ui.getSnapshot().checks.map((item) => item.attemptId)).toEqual([
      original.attemptId,
    ])
    binding = other
    await ui.check()
    expect(calls()).toEqual([])
    expect(ui.getSnapshot().action).toBeUndefined()
    expect(ui.getSnapshot().checks).toHaveLength(1)
    update(recent, other)
    await tick()
    expect(ui.getSnapshot().checks.map((item) => item.attemptId)).toEqual([
      successor.attemptId,
    ])
    expect(ui.progress.getSnapshot().state).toBe('available')
  },
)

test.each(['locks', 'write', 'read'])(
  '无法登记 %s 时拒绝侧栏提交，原观察继续',
  async (failure) => {
    const ui = await mount()
    await ui.view()
    if (failure === 'locks') install('navigator', {})
    else if (failure === 'read')
      getItem.mockRejectedValueOnce(new Error('不可读'))
    else setItem.mockRejectedValueOnce(new Error('不可写'))
    ui.cancel()
    await tick()
    expect(calls()).toEqual(['turn/read'])
    expect(ui.getSnapshot().notice?.text).toContain('未发送')
    expect(session.has(attempts)).toBe(false)
    expect(ui.progress.getSnapshot()).toMatchObject({ status: 'running' })
  },
)

test('原连接明确拒绝后只清除本次登记', async () => {
  const ui = await mount()
  await ui.view()
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      message: '明确拒绝',
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED },
    }),
  )
  ui.cancel()
  await tick()
  expect(ui.getSnapshot().notice?.text).toContain('被拒绝')
  expect(ui.getSnapshot().checks).toHaveLength(0)
  expect(session.has(attempts)).toBe(false)
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'running' })
})

test('隐藏的尝试不出现在空闲列表，仍阻止对同一 Turn 重发，普通状态查询不核销', async () => {
  update(attempts, { ...original, hiddenFromList: true })
  const ui = await mount()
  expect(ui.getSnapshot().checks).toEqual([])
  await ui.view()
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(ui.getSnapshot().checks).toHaveLength(1)
  request.mockResolvedValueOnce(finished)
  notify(12)
  await tick()
  expect(ui.getSnapshot().checks).toEqual([])
  expect(session.has(attempts)).toBe(true)
  expect(calls()).toEqual(['turn/read', 'turn/read'])
})

test('旧核对的响应不能放行替换后的尝试或删除它', async () => {
  update(attempts, original)
  const ui = await mount()
  const late = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(late.promise)
  await ui.check()
  update(attempts, successor)
  late.resolve(running)
  await tick()
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(ui.getSnapshot().checks[0]?.attemptId).toBe(successor.attemptId)
  expect(session.get(attempts)).toEqual(successor)
  expect(calls()).toEqual(['turn/read'])
})

test('核对期间另一页已结清记录，迟到的运行快照只接续进度', async () => {
  update(attempts, original)
  const ui = await mount()
  const late = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(late.promise)
  await ui.check()
  update(attempts)
  await tick()
  late.resolve(running)
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'running' })
  expect(ui.getSnapshot()).toMatchObject({
    action: undefined,
    checks: [],
    busy: false,
  })
  request.mockResolvedValueOnce(finished)
  notify(12)
  await tick()
  expect(ui.progress.getSnapshot()).toMatchObject({ status: 'cancelled' })
  expect(calls()).toEqual(['turn/read', 'turn/read'])
})

test('核对后等锁期间原尝试已结清，不能改成一次全新取消', async () => {
  update(attempts, original)
  const ui = await mount()
  await ui.check()
  const gate = Promise.withResolvers<void>()
  void locks.request(attempts, () => gate.promise)
  ui.cancel()
  await tick()
  session.delete(attempts)
  gate.resolve()
  await tick()
  expect(calls()).toEqual(['turn/read'])
  expect(session.has(attempts)).toBe(false)
  expect(ui.getSnapshot().action).toBeUndefined()
})

test('等锁期间收起本地进度，释放锁也不登记或发送', async () => {
  const ui = await mount()
  await ui.view()
  const gate = Promise.withResolvers<void>()
  void locks.request(attempts, () => gate.promise)
  ui.cancel()
  await tick()
  const state = ui.progress.getSnapshot()
  if (!('dismiss' in state)) throw new Error('缺少收起')
  state.dismiss()
  gate.resolve()
  await tick()
  expect(calls()).toEqual(['turn/read'])
  expect(session.has(attempts)).toBe(false)
  expect(ui.getSnapshot()).toMatchObject({
    busy: false,
    action: undefined,
    checks: [],
  })
})
