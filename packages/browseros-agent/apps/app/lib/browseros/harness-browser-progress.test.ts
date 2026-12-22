import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { createBrowserTurnApproval } from '@browseros/harness-client-ui/browser-progress'

const target = { threadId: 'original', turnId: 'turn' }
const receipt = { ...target, acceptedSeq: 3, status: 'created' }
const key = 'session:harness.browser.recent-receipt'
const attemptKey = 'session:harness.browser.approval-attempts'
const saved = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
  receipt,
  admissionOrder: 1,
}
const connection = {
  capabilities: { transport: { subscriptions: false } },
  hostEpoch: 'host',
  session: {
    profileId: 'profile',
    subjectId: 'subject',
    connectionId: 'fresh',
  },
}
const snapshot = { turn: { ...receipt, status: 'running' }, throughSeq: 8 }
const response = { snapshot, pendingApproval: null }
const approval = { ...target, approvalId: 'approval', invocationId: 'call' }
const attempt = {
  ...approval,
  hostEpoch: saved.hostEpoch,
  profileId: saved.profileId,
  subjectId: saved.subjectId,
  acceptedSeq: receipt.acceptedSeq,
  attemptId: crypto.randomUUID(),
}
const summary = {
  ...target,
  acceptedSeq: receipt.acceptedSeq,
  throughSeq: snapshot.throughSeq,
  itemId: 'assistant',
  itemSeq: 6,
  text: '仅供本次视图查看的原任务摘要',
}
const foreignConnections = [
  { ...connection, hostEpoch: 'another-host' },
  { ...connection, session: { ...connection.session, profileId: 'other' } },
  { ...connection, session: { ...connection.session, subjectId: 'other' } },
]
const page = Object.assign(new EventTarget(), { hidden: false })
const win = new EventTarget()
const api = { browserOS: { getHarnessConnection() {} } }
const listeners = new Set<() => void>()
const attemptListeners = new Set<() => void>()
const getItem = mock(async (_key: string): Promise<unknown> => saved)
const getAttempts = mock(async (): Promise<unknown> => [])
const write = mock(async () => {})
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: (name: string) =>
      name === attemptKey ? getAttempts() : getItem(name),
    setItem: write,
    removeItem: write,
    watch(name: string, listener: () => void) {
      if (name === attemptKey) {
        attemptListeners.add(listener)
        return () => attemptListeners.delete(listener)
      }
      expect(name).toBe(key)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))
const connect = mock(async () => connection)
const close = mock(() => {})
const request = mock(
  async (
    _method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => response,
)
const create = mock(() => ({
  connect,
  close,
  request,
  connectionSignal: new AbortController().signal,
}))
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
const { createSidebarBrowserProgress } = await import(
  './harness-browser-progress'
)

const previous = new Map<string, PropertyDescriptor | undefined>()
function install(key: string, value: unknown) {
  if (!previous.has(key))
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value })
}
let leave: (() => void) | undefined
let expectedResultReads = 0
beforeEach(() => {
  expectedResultReads = 0
  page.hidden = false
  install('chrome', api)
  install('document', page)
  install('window', win)
})
afterEach(async () => {
  leave?.()
  leave = undefined
  await Bun.sleep(0)
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  previous.clear()
  expect(listeners.size).toBe(0)
  expect(attemptListeners.size).toBe(0)
  expect(write).not.toHaveBeenCalled()
  for (const [name] of getItem.mock.calls) expect(name).toBe(key)
  const results = request.mock.calls
    .filter(([method]) => method !== 'browser/turn/approval/read')
    .map(([method, params]) => ({ method, params }))
  expect(results).toEqual(
    Array.from({ length: expectedResultReads }, () => ({
      method: 'browser/turn/result/read',
      params: target,
    })),
  )
  expect(close).toHaveBeenCalledTimes(create.mock.calls.length)
  mock.clearAllMocks()
})

async function mount() {
  const approvals = createBrowserTurnApproval()
  const source = createSidebarBrowserProgress(approvals)
  leave = source.subscribe(() => {})
  const current = source.getSnapshot
  await Bun.sleep(0)
  async function view() {
    const entry = current()
    if (entry.state !== 'available') throw new Error('缺少入口')
    entry.view()
    entry.view()
    await Bun.sleep(0)
  }
  return { current, view, shell: approvals.source }
}

async function completedTask() {
  request.mockResolvedValueOnce({
    snapshot: { ...snapshot, turn: { ...receipt, status: 'completed' } },
    pendingApproval: null,
  })
  const task = await mount()
  await task.view()
  const state = task.current()
  if (state.state !== 'status' || !state.readResult)
    throw new Error('缺少原任务的正文读取入口')
  expect(request).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
  return { ...task, read: state.readResult, dismiss: state.dismiss }
}

test.each([{}, { ...api, extension: { inIncognitoContext: true } }])(
  '缺少签名接口或在隐身窗口时不读取会话、不握手 %#',
  async (chrome) => {
    install('chrome', chrome)
    const { current } = await mount()
    expect(current().state).toBe('hidden')
    expect(getItem).not.toHaveBeenCalled()
    expect(getAttempts).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  },
)

test('首屏无连接，确认回执出现后由点击触发一次原任务查询，刷新独立握手并释放', async () => {
  const late = Promise.withResolvers<unknown>()
  getItem.mockImplementationOnce(() => late.promise)
  const { current, view, shell } = await mount()
  expect(current().state).toBe('hidden')
  for (const notify of listeners) notify()
  await Bun.sleep(0)
  late.resolve(null)
  await Bun.sleep(0)
  expect(current().state).toBe('available')
  expect(create).not.toHaveBeenCalled()
  request.mockResolvedValueOnce({
    snapshot,
    pendingApproval: {
      ...approval,
      toolName: 'delegate_agent',
      profileId: saved.profileId,
      expiresAt: Date.now() + 30_000,
      reason: 'private',
      argumentsSummary: '读取页面',
      resourceScopeSummary: '原标签页',
    },
  })
  await view()
  const state = current()
  if (state.state !== 'status') throw new Error('缺少状态')
  expect(state).toMatchObject({ status: 'running', waitingForApproval: true })
  expect(JSON.stringify(state)).not.toContain('private')
  expect(shell.getSnapshot().prompt).toMatchObject({
    reason: 'private',
    argumentsSummary: '读取页面',
    resourceScopeSummary: '原标签页',
  })
  expect(close).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledTimes(1)
  getItem.mockResolvedValueOnce({
    ...saved,
    receipt: { ...receipt, turnId: 'other' },
    admissionOrder: 2,
  })
  for (const notify of listeners) notify()
  await Bun.sleep(0)
  state.refresh?.()
  await Bun.sleep(0)
  expect(current()).toMatchObject({ state: 'status', status: 'running' })
  expect(current()).not.toHaveProperty('waitingForApproval')
  expect(shell.getSnapshot().prompt).toBeUndefined()
  expect(connect).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(2)
  expect(request.mock.calls.map(([, params]) => params)).toEqual([
    target,
    target,
  ])
  const refreshed = current()
  if (refreshed.state === 'status') refreshed.dismiss()
  await view()
  expect(request.mock.calls[2]?.[1]).toEqual({ ...target, turnId: 'other' })
})

test('新接纳和重挂保留同一身份的原核对项。隐藏期间与旧页面都不能取票', async () => {
  const latest = {
    ...saved,
    receipt: { ...receipt, turnId: 'new' },
    admissionOrder: 2,
  }
  const records = [
    attempt,
    ...['hostEpoch', 'profileId', 'subjectId'].map((field) => ({
      ...attempt,
      [field]: 'other',
      turnId: field,
      attemptId: crypto.randomUUID(),
    })),
  ]
  getAttempts.mockResolvedValueOnce(records)
  const { shell } = await mount()
  const original = shell.getSnapshot().checks[0]
  if (!original) throw new Error('缺少原核对项')
  expect(shell.getSnapshot().checks.map((item) => item.turnId)).toEqual([
    target.turnId,
  ])
  getItem.mockResolvedValueOnce(latest)
  for (const notify of listeners) notify()
  await Bun.sleep(0)
  expect(shell.getSnapshot().checks[0]).toBe(original)
  expect(attemptListeners.size).toBe(1)
  win.dispatchEvent(new Event('pagehide'))
  expect(attemptListeners.size).toBe(0)
  expect(shell.getSnapshot().checks).toEqual([])
  shell.verify(original)
  getItem.mockResolvedValueOnce(latest)
  getAttempts.mockResolvedValueOnce(records)
  win.dispatchEvent(new Event('pageshow'))
  await Bun.sleep(0)
  expect(shell.getSnapshot().checks.map((item) => item.turnId)).toEqual([
    target.turnId,
  ])
  shell.verify(original)
  expect(create).not.toHaveBeenCalled()
  for (const notify of attemptListeners) notify()
  await Bun.sleep(0)
  expect(shell.getSnapshot().checks).toEqual([])
})

test('身份切换后丢弃迟到的旧审批恢复列表，且不主动连接', async () => {
  const late = Promise.withResolvers<unknown>()
  getAttempts.mockImplementationOnce(() => late.promise)
  const { shell } = await mount()
  getItem.mockResolvedValueOnce({ ...saved, profileId: 'new-profile' })
  getAttempts.mockResolvedValueOnce([
    { ...attempt, profileId: 'new-profile', turnId: 'new' },
  ])
  for (const notify of listeners) notify()
  await Bun.sleep(0)
  late.resolve([attempt])
  await Bun.sleep(0)
  expect(attemptListeners.size).toBe(1)
  expect(shell.getSnapshot().checks.map((item) => item.turnId)).toEqual(['new'])
  expect(create).not.toHaveBeenCalled()
})

test.each(['hostEpoch', 'profileId', 'subjectId'])(
  '会话记录的 %s 变化时撤销原查询，迟到响应不能进入新入口',
  async (field) => {
    const late = Promise.withResolvers<unknown>()
    request.mockImplementationOnce(() => late.promise)
    const { current, view } = await mount()
    await view()
    expect(current().state).toBe('loading')
    getItem.mockResolvedValueOnce({
      ...saved,
      [field]: 'new',
      admissionOrder: 2,
    })
    for (const notify of listeners) notify()
    await Bun.sleep(0)
    expect(request.mock.calls[0]?.[2].signal.aborted).toBe(true)
    expect(close).toHaveBeenCalledTimes(1)
    late.resolve(response)
    await Bun.sleep(0)
    expect(current().state).toBe('available')
    expect(connect).toHaveBeenCalledTimes(1)
  },
)

test.each(foreignConnections)(
  '签名身份不匹配时禁止发送查询 %#',
  async (foreign) => {
    connect.mockResolvedValueOnce(foreign)
    const { current, view } = await mount()
    await view()
    expect(current().state).toBe('unavailable')
    expect(request).not.toHaveBeenCalled()
  },
)

test('完成后按需独立握手读取原正文，同一身份的新回执在收起后生效', async () => {
  const { current, view, read, dismiss } = await completedTask()
  const other = { threadId: 'other-thread', turnId: 'other-turn' }
  getItem.mockResolvedValueOnce({
    ...saved,
    receipt: { ...receipt, ...other },
    admissionOrder: 2,
  })
  for (const notify of listeners) notify()
  await Bun.sleep(0)
  expect(create).toHaveBeenCalledTimes(1)
  expectedResultReads = 1
  request.mockResolvedValueOnce({ summary })
  expect(await read(new AbortController().signal)).toBe(summary.text)
  expect(connect).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(current())).not.toContain(summary.text)
  dismiss()
  request.mockResolvedValueOnce({
    snapshot: { ...snapshot, turn: { ...snapshot.turn, ...other } },
    pendingApproval: null,
  })
  await view()
  expect(request.mock.calls[2]?.[1]).toEqual(other)
  expect(current()).toMatchObject({ state: 'status', status: 'running' })
  expect(current()).not.toHaveProperty('readResult')
})

test.each(foreignConnections)(
  '正文握手必须重新校验原签名身份，不一致时不发送结果查询 %#',
  async (foreign) => {
    const { current, read } = await completedTask()
    connect.mockResolvedValueOnce(foreign)
    await expect(read(new AbortController().signal)).rejects.toThrow(
      '来源已变更',
    )
    expect(current()).toMatchObject({ state: 'status', status: 'completed' })
    expect(close).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenCalledTimes(1)
  },
)

test.each([{ throughSeq: 7 }, { turnId: 'other' }, { acceptedSeq: 4 }])(
  '完成快照约束每次读取，拒绝错误正文后仅重试结果查询 %#',
  async (change) => {
    const { current, read } = await completedTask()
    const { signal } = new AbortController()
    expectedResultReads = 2
    request.mockResolvedValueOnce({ summary: { ...summary, ...change } })
    await expect(read(signal)).rejects.toThrow(
      'Unexpected Browser Turn summary',
    )
    expect(current()).toMatchObject({ state: 'status', status: 'completed' })
    request.mockResolvedValueOnce({ summary: null })
    expect(await read(signal)).toBeNull()
    expect(connect).toHaveBeenCalledTimes(3)
    expect(request).toHaveBeenCalledTimes(3)
  },
)

test.each(['pagehide', 'profileId'])(
  '正文等待时发生 %s，及时关连接并拒绝迟到的原结果',
  async (reason) => {
    const { current, read } = await completedTask()
    const late = Promise.withResolvers<unknown>()
    request.mockImplementationOnce(() => late.promise)
    expectedResultReads = 1
    const pending = read(new AbortController().signal)
    await Bun.sleep(0)
    if (reason === 'pagehide') win.dispatchEvent(new Event('pagehide'))
    else {
      getItem.mockResolvedValueOnce({ ...saved, profileId: 'other' })
      for (const notify of listeners) notify()
      await Bun.sleep(0)
    }
    expect(request.mock.calls[1]?.[2].signal.aborted).toBe(true)
    expect(close).toHaveBeenCalledTimes(2)
    late.resolve({ summary })
    await expect(pending).rejects.toBeDefined()
    await expect(read(new AbortController().signal)).rejects.toBeDefined()
    expect(create).toHaveBeenCalledTimes(2)
    expect(current().state).toBe(reason === 'pagehide' ? 'hidden' : 'available')
  },
)

test.each([{ threadId: 'other' }, { turnId: 'other' }, { acceptedSeq: 9 }])(
  '拒绝与原接纳不一致的返回快照 %#',
  async (change) => {
    request.mockResolvedValueOnce({
      ...response,
      snapshot: { ...snapshot, turn: { ...snapshot.turn, ...change } },
    })
    const { current, view } = await mount()
    await view()
    expect(current().state).toBe('unavailable')
    expect(close).toHaveBeenCalledTimes(1)
  },
)

test('连接满额时有限重连，耗尽只降级本次查询，用户重试后进入已确认的终态', async () => {
  for (let i = 0; i < 4; i++) connect.mockRejectedValueOnce(new Error('429'))
  const { current, view } = await mount()
  await view()
  const until = performance.now() + 5_000
  while (current().state !== 'unavailable' && performance.now() < until)
    await Bun.sleep(20)
  expect(request).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(4)
  const failed = current()
  if (failed.state !== 'unavailable') throw new Error('缺少重试')
  request.mockResolvedValueOnce({
    snapshot: { ...snapshot, turn: { ...snapshot.turn, status: 'completed' } },
    pendingApproval: null,
  })
  failed.retry()
  await Bun.sleep(0)
  expect(current()).toMatchObject({ state: 'status', status: 'completed' })
  expect(close).toHaveBeenCalledTimes(5)
  expect(request).toHaveBeenCalledTimes(1)
}, 6_000)

test('在握手中隐藏，显示后重新发现入口，切换页面不消费迟到的快照', async () => {
  const waiting = Promise.withResolvers<typeof connection>()
  connect.mockImplementationOnce(() => waiting.promise)
  const { current, view } = await mount()
  await view()
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  expect(listeners.size).toBe(0)
  expect(close).toHaveBeenCalledTimes(1)
  waiting.resolve(connection)
  await Bun.sleep(0)
  expect(request).not.toHaveBeenCalled()
  expect(current().state).toBe('hidden')
  page.hidden = false
  win.dispatchEvent(new Event('pageshow'))
  page.dispatchEvent(new Event('visibilitychange'))
  await Bun.sleep(0)
  expect(listeners.size).toBe(1)
  expect(connect).toHaveBeenCalledTimes(1)
  const late = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => late.promise)
  await view()
  win.dispatchEvent(new Event('pagehide'))
  expect(request.mock.calls[0]?.[2].signal.aborted).toBe(true)
  expect(close).toHaveBeenCalledTimes(2)
  late.resolve(response)
  await Bun.sleep(0)
  expect(current().state).toBe('hidden')
})

function waitForRequestTimeout() {
  request.mockImplementationOnce(async (_method, _params, { signal }) => {
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      })
    })
  })
}

test('超时关闭本次连接，迟到的回复无法覆盖失败状态', async () => {
  const { current, view } = await mount()
  const timer = new AbortController()
  const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  try {
    waitForRequestTimeout()
    await view()
    expect(timeout).toHaveBeenCalledWith(10_000)
    timer.abort()
    await Bun.sleep(0)
    expect(close).toHaveBeenCalledTimes(1)
    expect(current().state).toBe('unavailable')
  } finally {
    timeout.mockRestore()
  }
})

test('正文超时只释放本次连接，保留已完成状态并允许重新取票读取', async () => {
  const { current, read } = await completedTask()
  const { signal } = new AbortController()
  const timer = new AbortController()
  const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  expectedResultReads = 2
  try {
    waitForRequestTimeout()
    const pending = read(signal)
    await Bun.sleep(0)
    expect(timeout).toHaveBeenCalledWith(10_000)
    expect(request).toHaveBeenCalledTimes(2)
    timer.abort()
    await expect(pending).rejects.toBeDefined()
    expect(close).toHaveBeenCalledTimes(2)
    expect(signal.aborted).toBe(false)
    expect(current()).toMatchObject({ state: 'status', status: 'completed' })
  } finally {
    timeout.mockRestore()
  }
  request.mockResolvedValueOnce({ summary })
  expect(await read(signal)).toBe(summary.text)
  expect(connect).toHaveBeenCalledTimes(3)
  expect(request).toHaveBeenCalledTimes(3)
})
