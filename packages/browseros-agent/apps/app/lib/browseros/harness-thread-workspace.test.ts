import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import type { BindThreadInterrupt } from '@browseros/harness-client-ui/thread-history'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { createTestSessionLocks } from './__fixtures__/session-locks'
import type { ThreadClient } from './harness-thread-controls'
import { createThreadDetailSlot } from './harness-thread-detail-watch'

const watchers = new Map<string, Set<() => void>>()
const records = new Map<string, unknown>()
function update(key: string, value?: unknown) {
  if (value === undefined) records.delete(key)
  else records.set(key, value)
  for (const notify of watchers.get(key) ?? []) notify()
}
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: async (key: string) => records.get(key),
    setItem: async (key: string, value: unknown) => update(key, value),
    removeItem: async (key: string) => update(key),
    watch(key: string, listener: () => void) {
      const set = watchers.get(key) ?? new Set<() => void>()
      watchers.set(key, set)
      set.add(listener)
      return () => set.delete(listener)
    },
  },
}))
const { bindThreadControls } = await import('./harness-thread-controls')
const { workspacePreview } = await import('./harness-workspace-preview')
const watch = 'workspace/read/grant/watch'
const unwatch = 'workspace/read/grant/unwatch'
const current = 'workspace/read/grant/current'
const preview = 'workspace/read/result'
const pending = 'session:harness.workspace.pending-interrupt'
const target = { threadId: 'thread', turnId: 'turn' }
const running: ThreadTurnView = {
  ...target,
  acceptedSeq: 3,
  status: 'running',
  createdAt: 0,
  startedAt: 1,
  completedAt: null,
  throughSeq: 7,
}
const completed: ThreadTurnView = {
  ...running,
  status: 'completed',
  throughSeq: 11,
  completedAt: 4,
}
const scope = { hostEpoch: 'epoch', profileId: 'profile', subjectId: 'subject' }
const workspaceId = crypto.randomUUID()
const result = { ...target, text: '原结果', bytes: 9, omittedBytes: 0 }
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const owners = new Set<AbortController>()
beforeEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: createTestSessionLocks() },
  })
})
afterEach(async () => {
  for (const x of owners) x.abort()
  owners.clear()
  await tick()
  if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor)
  else Reflect.deleteProperty(globalThis, 'navigator')
  for (const set of watchers.values()) expect(set.size).toBe(0)
  watchers.clear()
  records.clear()
})
function setup(turn = completed) {
  const owner = new AbortController()
  owners.add(owner)
  const connection = new AbortController()
  const reconnect = mock(() => {})
  const slot = createThreadDetailSlot(connection.signal, reconnect)
  const id = crypto.randomUUID()
  const request = mock(
    async (method: string, _params?: unknown): Promise<unknown> => {
      if (method === 'turn/read') return { turn, throughSeq: turn.throughSeq }
      if (method === watch) return { status: 'watching', watchId: id }
      if (method === current) return { workspaceId }
      if (method === preview) return result
      if (method === unwatch) return { status: 'unsubscribed' }
      throw new Error(method)
    },
  )
  const client = {
    request,
    initialization: {
      hostEpoch: scope.hostEpoch,
      session: { ...scope, connectionId: 'connection' },
    },
    connectionSignal: connection.signal,
    connect: mock(async () => {}),
    close: mock(() => {}),
  }
  const context = {
    turn,
    signal: owner.signal,
    confirmReply: mock(() => {}),
    recheck: mock(async () => turn),
    snapshot: {
      thread: {
        threadId: turn.threadId,
        profileId: scope.profileId,
        agentDefinitionId: 'native-workspace-read',
        driver: 'tool-task',
        origin: { type: 'root' },
        archived: false,
      },
    },
  }
  function bind() {
    const create = bindThreadControls(
      client as unknown as ThreadClient,
      scope,
      turn.threadId,
      slot,
    )
    const control = create(
      context as unknown as Parameters<BindThreadInterrupt>[0],
    )
    if (!control) return
    if (!control.source) throw new Error('缺少工作区控制')
    return { ...control, source: control.source }
  }
  return { client, request, slot, owner, bind, context, id, reconnect }
}
test('共用原任务 UTF-8 和字节预算，拒绝串任务、超限、额外字段和已失效授予', () => {
  const lifetime = new AbortController()
  const parse = (value: unknown) =>
    workspacePreview(target, value, lifetime.signal)
  expect(parse(result)).toEqual({
    text: result.text,
    bytes: 9,
    omittedBytes: 0,
    invalidated: lifetime.signal,
  })
  for (const patch of [
    { threadId: 'wrong' },
    { turnId: 'wrong' },
    { bytes: 3 },
    { omittedBytes: 1 },
    { text: '文'.repeat(8192), bytes: 24576 },
    { path: 'private' },
  ])
    expect(() => parse({ ...result, ...patch })).toThrow()
  lifetime.abort()
  expect(() => parse(result)).toThrow()
})
test('仅借当前连接，授予监听早于结果，收起和失效精确归还；不使用最近回执或原路径', async () => {
  const { client, request, slot, owner, bind, id, reconnect } = setup()
  const source = bind()?.workspace
  if (!source) throw new Error('缺少工作区绑定')
  await tick()
  const frames = () =>
    request.mock.calls.map(([method, params]) => [method, params])
  expect(frames()).toEqual([['turn/read', target]])
  const value = await source.read(owner.signal)
  expect(value.text).toBe(result.text)
  expect(frames().slice(1)).toEqual([
    [watch, { releasable: true }],
    [current, undefined],
    [preview, target],
    [current, undefined],
  ])
  slot.notify({ method: 'workspace/read/grant/changed', jsonrpc: '2.0' })
  expect(value.invalidated.aborted).toBeTrue()
  await tick()
  expect(frames().at(-1)).toEqual([unwatch, { watchId: id }])
  owner.abort()
  expect(source.getSnapshot()).toBeFalse()
  expect(client.close).not.toHaveBeenCalled()
  expect(client.connect).not.toHaveBeenCalled()
  expect(reconnect).not.toHaveBeenCalled()
  expect(records.size).toBe(0)
})
test('授予在结果中途替换、原观察失效、旧 Host 缺观察实例时均不交付', async () => {
  for (const mode of ['replace', 'changed', 'legacy']) {
    const { bind, owner, request, slot } = setup()
    const source = bind()?.workspace
    if (!source) throw new Error()
    await tick()
    const held = Promise.withResolvers<unknown>()
    request
      .mockResolvedValueOnce({
        status: 'watching',
        ...(mode === 'legacy' ? {} : { watchId: crypto.randomUUID() }),
      })
      .mockResolvedValueOnce({ workspaceId })
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce({ workspaceId: crypto.randomUUID() })
    const pendingRead = source.read(owner.signal)
    void pendingRead.catch(() => {})
    await tick()
    if (mode === 'changed')
      slot.notify({ jsonrpc: '2.0', method: 'workspace/read/grant/changed' })
    held.resolve(result)
    await expect(pendingRead).rejects.toThrow()
    if (mode === 'legacy')
      expect(request.mock.calls.map(([method]) => method)).not.toContain(
        preview,
      )
    owner.abort()
  }
})
test('拒绝错误主体、错误接纳水位及带旧执行状态的停止，不发通用取消', async () => {
  const { client, bind, request, context } = setup(running)
  client.initialization.session.subjectId = 'other'
  expect(bind()).toBeUndefined()
  client.initialization.session.subjectId = scope.subjectId
  request.mockResolvedValueOnce({
    turn: { ...running, acceptedSeq: 4 },
    throughSeq: 7,
  })
  const first = bind()
  await tick()
  expect(first?.source.getSnapshot().action).toBeUndefined()
  const second = bind()
  await tick()
  const action = second?.source.getSnapshot().action
  if (!action || !second) throw new Error('缺少原停止')
  context.recheck.mockResolvedValueOnce({ ...running, throughSeq: 8 })
  await second.source.interrupt(action)
  second.update(undefined)
  expect(second.source.getSnapshot().action).toBeUndefined()
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'turn/read',
    'turn/read',
  ])
  expect(records.has(pending)).toBeFalse()
})
test('失联后仅核对原请求，自动刷新、再挂和跨页通知不重发取消', async () => {
  const { request, bind, owner } = setup(running)
  const control = bind()
  await tick()
  const action = control?.source.getSnapshot().action
  if (!control || !action) throw new Error()
  await control.source.interrupt(action)
  expect(records.has(pending)).toBeTrue()
  const settled = { ...completed, status: 'cancelled' as const }
  request.mockResolvedValueOnce({
    turn: settled,
    throughSeq: settled.throughSeq,
  })
  control.update(settled)
  await tick()
  expect(records.has(pending)).toBeTrue()
  owner.abort()
  const second = setup(settled)
  const restored = second.bind()
  await tick()
  const check = restored?.source.getSnapshot().checks[0]
  if (!restored || !check) throw new Error('丢失未确认回执')
  await restored.source.verify(check)
  expect(records.has(pending)).toBeFalse()
  expect(
    request.mock.calls.filter(([method]) => method === 'turn/interrupt'),
  ).toHaveLength(1)
  expect(second.request.mock.calls.map(([method]) => method)).toEqual([
    'turn/read',
    'turn/read',
  ])
})
