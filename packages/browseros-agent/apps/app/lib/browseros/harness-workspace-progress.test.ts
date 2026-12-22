import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

const receiptKey = 'session:harness.workspace.recent-receipt'
const target = { threadId: 'original-thread', turnId: 'original-turn' }
const receipt = { ...target, acceptedSeq: 3, status: 'created' }
const saved = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
  receipt,
}
const withGrant = { ...saved, workspaceId: crypto.randomUUID() }
const running = { throughSeq: 9, turn: { ...receipt, status: 'running' } }
const completed = { throughSeq: 18, turn: { ...receipt, status: 'completed' } }
const api = { browserOS: { getHarnessConnection() {} } }
const page = Object.assign(new EventTarget(), { hidden: false })
const win = new EventTarget()
const listeners = new Set<() => void>()
const getItem = mock(async (_key: string): Promise<unknown> => saved)
const write = mock(async () => {})
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem,
    setItem: write,
    removeItem: write,
    watch(key: string, listener: () => void) {
      expect(key).toBe(receiptKey)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))

let subscriptions = true
const request = mock(
  async (
    _method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ) => running,
)
const unsubscribe = mock(async () => {})
const subscribeThread = mock(async (_params: unknown, _consumer: unknown) => ({
  unsubscribe,
}))
const clients: AbortController[] = []
const close = mock(() => {})
const create = mock(() => {
  const socket = new AbortController()
  clients.push(socket)
  const initialization = {
    hostEpoch: saved.hostEpoch,
    session: {
      profileId: saved.profileId,
      subjectId: saved.subjectId,
      connectionId: String(clients.length),
    },
    capabilities: {
      transport: { subscriptions, maxSubscriptionsPerConnection: 2 },
    },
  }
  return {
    initialization,
    connectionSignal: socket.signal,
    connect: async () => initialization,
    request,
    subscribeThread,
    close() {
      close()
      socket.abort()
    },
  }
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
const preview = mock(async (_saved: unknown, invalidated: AbortSignal) => ({
  text: '原文',
  bytes: 6,
  omittedBytes: 0,
  invalidated,
}))
mock.module('./harness-workspace-preview', () => ({
  openHarnessWorkspacePreview: preview,
}))
const { createSidebarWorkspaceProgress } = await import(
  './harness-workspace-progress'
)
const previous = new Map<string, PropertyDescriptor | undefined>()
let leave: (() => void) | undefined
function install(key: string, value: unknown) {
  if (!previous.has(key))
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value })
}
beforeEach(() => {
  install('chrome', api)
  install('document', page)
  install('window', win)
  subscriptions = true
  page.hidden = false
})
afterEach(async () => {
  leave?.()
  leave = undefined
  await Bun.sleep(0)
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  previous.clear()
  expect(listeners.size).toBe(0)
  expect(write).not.toHaveBeenCalled()
  for (const [key] of getItem.mock.calls) expect(key).toBe(receiptKey)
  for (const [method, params] of request.mock.calls) {
    expect(method).toBe('turn/read')
    expect(params).toEqual(target)
  }
  for (const client of clients) expect(client.signal.aborted).toBe(true)
  expect(close).toHaveBeenCalledTimes(clients.length)
  clients.length = 0
  mock.clearAllMocks()
})

async function mount() {
  const source = createSidebarWorkspaceProgress()
  leave = source.subscribe(() => {})
  await Bun.sleep(0)
  return source
}
async function view(source: ReturnType<typeof createSidebarWorkspaceProgress>) {
  const entry = source.getSnapshot()
  if (entry.state !== 'available') throw new Error('缺少工作区入口')
  entry.view()
  await Bun.sleep(0)
}
function storageChanged() {
  for (const listener of listeners) listener()
}

test.each([{}, { ...api, extension: { inIncognitoContext: true } }])(
  '缺少宿主 API 或处于隐私窗口时不接触存储和连接 %#',
  async (chrome) => {
    install('chrome', chrome)
    const source = await mount()
    expect(source.getSnapshot().state).toBe('hidden')
    expect(listeners.size).toBe(0)
    expect(getItem).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  },
)

test('存储的旧回读和损坏记录无效，确认回执只展示入口，清空时立即释放观察', async () => {
  const late = Promise.withResolvers<unknown>()
  getItem
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ...saved, path: 'private' })
  const source = await mount()
  storageChanged()
  await Bun.sleep(0)
  late.resolve(saved)
  await Bun.sleep(0)
  expect(source.getSnapshot().state).toBe('hidden')
  storageChanged()
  await Bun.sleep(0)
  expect(source.getSnapshot().state).toBe('available')
  expect(create).not.toHaveBeenCalled()
  await view(source)
  expect(subscribeThread).toHaveBeenCalledWith(
    { threadId: target.threadId, afterSeq: running.throughSeq },
    { applyEvent: expect.any(Function) },
  )
  getItem.mockResolvedValueOnce(null)
  storageChanged()
  await Bun.sleep(0)
  expect(source.getSnapshot().state).toBe('hidden')
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})

test.each(['hostEpoch', 'profileId', 'subjectId'])(
  '拒绝 %s 不匹配的连接，禁止读取与订阅',
  async (key) => {
    getItem.mockResolvedValueOnce({ ...saved, [key]: 'other' })
    const source = await mount()
    await view(source)
    expect(source.getSnapshot().state).toBe('unavailable')
    expect(request).not.toHaveBeenCalled()
    expect(subscribeThread).not.toHaveBeenCalled()
  },
)

test.each(['threadId', 'turnId', 'acceptedSeq'])(
  '原快照 %s 不匹配时不发布执行状态',
  async (key) => {
    request.mockResolvedValueOnce({
      ...completed,
      turn: { ...completed.turn, [key]: key === 'acceptedSeq' ? 1 : 'other' },
    })
    const source = await mount()
    await view(source)
    expect(source.getSnapshot().state).toBe('unavailable')
    expect(request).toHaveBeenCalledTimes(1)
    expect(subscribeThread).not.toHaveBeenCalled()
  },
)

test('隐藏和 pagehide 关闭原观察，重新可见不自动取票，在途快照不能写入新页', async () => {
  const pending = Promise.withResolvers<typeof running>()
  request.mockReturnValueOnce(pending.promise)
  const source = await mount()
  await view(source)
  expect(source.getSnapshot().state).toBe('loading')
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  expect(listeners.size).toBe(0)
  expect(request.mock.calls[0]?.[2].signal.aborted).toBe(true)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  win.dispatchEvent(new Event('pageshow'))
  pending.resolve(completed)
  await Bun.sleep(0)
  expect(listeners.size).toBe(1)
  expect(source.getSnapshot().state).toBe('available')
  expect(create).toHaveBeenCalledTimes(1)
  expect(subscribeThread).not.toHaveBeenCalled()
  await view(source)
  expect(source.getSnapshot()).toMatchObject({ status: 'running' })
  win.dispatchEvent(new Event('pagehide'))
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(source.getSnapshot().state).toBe('hidden')
  leave?.()
  win.dispatchEvent(new Event('pageshow'))
  expect(listeners.size).toBe(0)
})

test('断线后等待手工重连，终态快照立即关闭新连接且不订阅', async () => {
  const source = await mount()
  await view(source)
  clients[0]?.abort()
  await Bun.sleep(0)
  const offline = source.getSnapshot()
  if (offline.state !== 'disconnected') throw new Error('未报告断线')
  expect(close).toHaveBeenCalledTimes(1)
  expect(create).toHaveBeenCalledTimes(1)
  request.mockResolvedValueOnce(completed)
  offline.retry()
  await Bun.sleep(0)
  expect(source.getSnapshot()).toMatchObject({ status: 'completed' })
  expect(subscribeThread).toHaveBeenCalledTimes(1)
  expect(create).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(2)
})

test('旧 Host 回退到更早的快照时暂停查询，不采用过期终态', async () => {
  subscriptions = false
  request.mockResolvedValueOnce(running).mockResolvedValueOnce({
    ...completed,
    throughSeq: running.throughSeq - 1,
  })
  const source = await mount()
  await view(source)
  expect(source.getSnapshot().state).toBe('unavailable')
  expect(close).toHaveBeenCalledTimes(1)
})

test('旧 Host 同一水位不能提前结算，水位前进后接收终态并立即释放', async () => {
  subscriptions = false
  request
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce({ ...completed, throughSeq: running.throughSeq })
    .mockResolvedValueOnce(completed)
  const source = await mount()
  await view(source)
  expect(source.getSnapshot()).toMatchObject({ status: 'running' })
  expect(close).not.toHaveBeenCalled()
  await Bun.sleep(825)
  expect(source.getSnapshot()).toMatchObject({ status: 'completed' })
  expect(request).toHaveBeenCalledTimes(3)
  expect(close).toHaveBeenCalledTimes(1)
})

test('旧 Host 仅串行查询，卸载时清除等待中的轮询', async () => {
  subscriptions = false
  const source = await mount()
  await view(source)
  expect(source.getSnapshot()).toMatchObject({ status: 'running' })
  expect(subscribeThread).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(2)
  leave?.()
  await Bun.sleep(825)
  expect(request).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(1)
})

test('订阅的普通错误保留失败状态，不能改用轮询', async () => {
  subscribeThread.mockRejectedValueOnce(new Error('offline'))
  const source = await mount()
  await view(source)
  expect(source.getSnapshot().state).toBe('unavailable')
  expect(request).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})

test.each(['首查', '事件跟随'])(
  '%s 确认完成才可显式预览，后续回执不能替换当前目标',
  async (mode) => {
    getItem.mockResolvedValueOnce(withGrant)
    if (mode === '首查') request.mockResolvedValueOnce(completed)
    const source = await mount()
    await view(source)
    if (mode === '事件跟随') {
      expect(source.getSnapshot()).not.toHaveProperty('readResult')
      const consumer = subscribeThread.mock.calls[0]?.[1] as {
        applyEvent(event: unknown): void
      }
      request.mockResolvedValueOnce(completed)
      consumer.applyEvent({
        type: 'turn/settled',
        profileId: saved.profileId,
        ...target,
        seq: completed.throughSeq,
        payload: { turn: completed.turn },
      })
      await Bun.sleep(0)
      expect(unsubscribe).toHaveBeenCalledTimes(1)
    }
    const done = source.getSnapshot()
    if (done.state !== 'status' || !done.readResult)
      throw new Error('缺少预览动作')
    expect(done.status).toBe('completed')
    expect(close).toHaveBeenCalledTimes(1)
    expect(preview).not.toHaveBeenCalled()
    getItem.mockResolvedValueOnce({
      ...withGrant,
      receipt: { ...receipt, turnId: 'next' },
    })
    storageChanged()
    await Bun.sleep(0)
    const result = await done.readResult(new AbortController().signal)
    expect(preview.mock.calls[0]?.[0]).toEqual(withGrant)
    expect(result.invalidated.aborted).toBe(false)
    expect(source.getSnapshot()).toBe(done)
    getItem.mockResolvedValueOnce({ ...withGrant, profileId: 'other' })
    storageChanged()
    await Bun.sleep(0)
    expect(result.invalidated.aborted).toBe(true)
    await expect(
      done.readResult(new AbortController().signal),
    ).rejects.toThrow()
    expect(preview).toHaveBeenCalledTimes(1)
  },
)

test.each(['completed', 'failed', 'interrupted', 'cancelled'])(
  '旧完成回执或未成功的工作区任务 %s 只展示进度',
  async (status) => {
    if (status !== 'completed') getItem.mockResolvedValueOnce(withGrant)
    request.mockResolvedValueOnce({
      ...completed,
      turn: { ...receipt, status },
    })
    const source = await mount()
    await view(source)
    expect(source.getSnapshot()).toMatchObject({ state: 'status', status })
    expect(source.getSnapshot()).not.toHaveProperty('readResult')
    expect(preview).not.toHaveBeenCalled()
  },
)
