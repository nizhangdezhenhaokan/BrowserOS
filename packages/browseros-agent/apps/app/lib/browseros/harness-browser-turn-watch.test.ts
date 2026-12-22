import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  type BrowserDelegation,
  createBrowserTurnApproval,
  createTurnInterrupt,
  type WatchTaskDetail,
} from '@browseros/harness-client-ui/browser-progress'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const recent = 'session:harness.browser.recent-receipt'
const attempts = 'session:harness.browser.pending-interrupt'
const approvals = 'session:harness.browser.approval-attempts'
const target = { threadId: 'thread', turnId: 'root' }
const original = { ...target, acceptedSeq: 2 }
const saved = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'owner',
  receipt: { ...original, status: 'created' },
  admissionOrder: 1,
}
const identity = {
  hostEpoch: saved.hostEpoch,
  session: { profileId: saved.profileId, subjectId: saved.subjectId },
  capabilities: {
    transport: { subscriptions: true, maxSubscriptionsPerConnection: 2 },
  },
}
const turnWatch = 'browser/turn/delegation/watch'
const detailRead = 'browser/turn/delegation/read'
const rootRead = 'browser/turn/approval/read'
const cancel = 'browser/turn/interrupt'
const answer = 'approval/respond'
const checkReceipt = 'browser/turn/approval/receipt/read'
const resultRead = 'browser/turn/result/read'
const approval = {
  ...target,
  approvalId: 'approval',
  invocationId: 'invocation',
  profileId: saved.profileId,
  toolName: 'delegate_agent',
  argumentsSummary: '委派一次',
  reason: '请审批',
  resourceScopeSummary: '原文档',
  expiresAt: Date.now() + 600_000,
}
function status(throughSeq: number, status = 'running', prompt = false) {
  return {
    snapshot: { turn: { ...original, status }, throughSeq },
    pendingApproval: prompt ? approval : null,
  }
}
const pending = status(8, 'running', true)
const stopped = { ...target, status: 'cancelling', throughSeq: 10 }
const initial = {
  ...original,
  throughSeq: 8,
  delegation: { approval: 'pending', status: 'prepared', child: null },
}
const final = {
  ...original,
  throughSeq: 20,
  delegation: { approval: 'reject', status: 'failed', child: null },
}
let snapshot = pending
let detail: unknown = initial

const session = new Map<string, unknown>()
const watchers = new Map<string, Set<() => void>>()
function store(key: string, value?: unknown) {
  if (value === undefined) session.delete(key)
  else session.set(key, structuredClone(value))
  for (const listener of watchers.get(key) ?? []) listener()
}
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: async (key: string) => session.get(key),
    setItem: async (key: string, value: unknown) => store(key, value),
    removeItem: async (key: string) => store(key),
    watch(key: string, listener: () => void) {
      const group = watchers.get(key) ?? new Set()
      watchers.set(key, group)
      group.add(listener)
      return () => group.delete(listener)
    },
  },
}))

const held = new Map<
  string,
  ReturnType<typeof Promise.withResolvers<unknown>>
>()
function hold(method: string) {
  const reply = Promise.withResolvers<unknown>()
  held.set(method, reply)
  return reply
}
const connect = mock(async () => identity)
const request = mock(
  async (
    method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => {
    const reply = held.get(method)
    if (reply) {
      held.delete(method)
      return reply.promise
    }
    if (method === turnWatch) return { status: 'watching' }
    if (method === rootRead) return snapshot
    if (method === detailRead) return detail
    if (method === resultRead) return { summary: null }
    if (method === cancel) return stopped
    throw new Error(method)
  },
)
function socket(notify: (notification: HarnessServerNotification) => void) {
  const owner = new AbortController()
  return {
    connect,
    request,
    connectionSignal: owner.signal,
    disconnect: () => owner.abort(),
    close: mock(() => owner.abort()),
    wake(status: 'watching' | 'ended' = 'watching') {
      notify({
        jsonrpc: '2.0',
        method: 'browser/turn/delegation/changed',
        params: { status },
      })
    },
  }
}
const connections: ReturnType<typeof socket>[] = []
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient(notify: Parameters<typeof socket>[0]) {
    const connection = socket(notify)
    connections.push(connection)
    return connection
  },
}))
const { createSidebarBrowserProgress } = await import(
  './harness-browser-progress'
)
const previous = new Map<string, PropertyDescriptor | undefined>()
function install(key: string, value: unknown) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value })
}
const tick = () => Bun.sleep(0)
const methods = () => request.mock.calls.map(([method]) => method)
const reads = (name: string) =>
  methods().filter((method) => method === name).length
const last = () => {
  const active = connections.at(-1)
  assert(active)
  return active
}
const releases: (() => void)[] = []
beforeEach(() => {
  install('chrome', { browserOS: { getHarnessConnection() {} } })
  install('document', Object.assign(new EventTarget(), { hidden: false }))
  install('window', new EventTarget())
  install('navigator', { locks: createTestSessionLocks() })
  store(recent, saved)
  snapshot = pending
  detail = initial
})
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await tick()
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  previous.clear()
  for (const set of watchers.values()) expect(set.size).toBe(0)
  for (const connection of connections.splice(0))
    expect(connection.close).toHaveBeenCalledTimes(1)
  for (const [method, params] of request.mock.calls) {
    if (method === rootRead || method === resultRead)
      expect(params).toEqual(target)
    else if (method !== answer && method !== checkReceipt) {
      expect([turnWatch, detailRead, cancel]).toContain(method)
      expect(params).toEqual(original)
    }
  }
  watchers.clear()
  session.clear()
  held.clear()
  mock.clearAllMocks()
})

async function open() {
  const approval = createBrowserTurnApproval()
  const controls = createTurnInterrupt()
  const progress = createSidebarBrowserProgress(approval, controls)
  const leave = progress.subscribe(() => {})
  releases.push(leave)
  const current = progress.getSnapshot
  const info = () => {
    const value = current()
    assert(value.state === 'status')
    return value
  }
  await tick()
  const entry = current()
  assert(entry.state === 'available')
  entry.view()
  await tick()
  function expand() {
    const scope = new AbortController()
    const { watchDetail } = info()
    assert(watchDetail)
    const update = mock<Parameters<WatchTaskDetail<BrowserDelegation>>[1]>(
      () => {},
    )
    const handle = watchDetail(scope.signal, update)
    return {
      ...handle,
      close: () => scope.abort(),
      update,
      last: () => update.mock.calls.at(-1)?.[0],
    }
  }
  function stop() {
    const { action } = controls.source.getSnapshot()
    assert(action)
    controls.source.interrupt(action)
  }
  return {
    current,
    info,
    leave,
    expand,
    stop,
    approval: approval.source,
    controls: controls.source,
  }
}

test('折叠详情从原根接纳自动跟踪待审批、跨页答复与实际完成，正文只在点击时读取', async () => {
  snapshot = status(4, 'created')
  const ui = await open()
  expect(methods()).toEqual([turnWatch, rootRead])
  expect(ui.info()).toMatchObject({ mode: 'watching', status: 'created' })
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(ui.controls.getSnapshot().action).toBeDefined()
  store(recent, {
    ...saved,
    admissionOrder: 2,
    receipt: { ...saved.receipt, turnId: 'new' },
  })
  snapshot = pending
  for (let i = 0; i < 12; i++) last().wake()
  await tick()
  expect(ui.info().waitingForApproval).toBe(true)
  expect(ui.approval.getSnapshot().prompt?.turnId).toBe('root')
  const stale = ui.approval.getSnapshot().prompt
  assert(stale)
  snapshot = status(10)
  last().wake()
  await tick()
  expect(ui.info().waitingForApproval).toBeUndefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  ui.approval.answer(stale, 'reject')
  expect(ui.info().readResult).toBeUndefined()
  snapshot = status(19, 'completed')
  last().wake('ended')
  await tick()
  expect(ui.info()).toMatchObject({ status: 'completed' })
  expect(ui.info().refresh).toBeUndefined()
  expect(ui.controls.getSnapshot().action).toBeUndefined()
  expect(connect).toHaveBeenCalledTimes(1)
  expect(last().close).toHaveBeenCalledTimes(1)
  expect(methods()).toEqual([turnWatch, rootRead, rootRead, rootRead, rootRead])
  const { readResult } = ui.info()
  assert(readResult)
  expect(await readResult(new AbortController().signal)).toBeNull()
  expect(reads(resultRead)).toBe(1)
  expect(connect).toHaveBeenCalledTimes(2)
})

test('首读期间结束，迟到的待审批不可见，ended 仍须得到原根真实终态', async () => {
  const late = hold(rootRead)
  const ui = await open()
  expect(ui.current().state).toBe('loading')
  last().wake('ended')
  snapshot = status(18, 'failed')
  late.resolve(pending)
  await tick()
  expect(methods()).toEqual([turnWatch, rootRead, rootRead])
  expect(ui.info().status).toBe('failed')
  expect(ui.info().readResult).toBeUndefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(ui.controls.getSnapshot().action).toBeUndefined()
})

test.each(['unfinished', 'regression', 'conflict', 'foreign'] as const)(
  '拒绝 %s 的结束回读，不展示正文、审批或停止',
  async (mode) => {
    const ui = await open()
    if (mode === 'regression') snapshot = status(7, 'completed')
    if (mode === 'conflict') snapshot = status(8, 'completed')
    if (mode === 'foreign')
      snapshot = {
        ...status(15, 'completed'),
        snapshot: {
          ...pending.snapshot,
          turn: { ...pending.snapshot.turn, acceptedSeq: 4 },
        },
      }
    last().wake('ended')
    await tick()
    expect(ui.current().state).toBe('unavailable')
    expect(ui.approval.getSnapshot().prompt).toBeUndefined()
    expect(ui.controls.getSnapshot().action).toBeUndefined()
    expect(methods()).toEqual([turnWatch, rootRead, rootRead])
    expect(last().close).toHaveBeenCalledTimes(1)
  },
)

test('展开与刷新只共享原观察。详情响应暂扣不阻塞根进度，收起详情仅撤销自身', async () => {
  const ui = await open()
  const slow = hold(detailRead)
  const card = ui.expand()
  await tick()
  expect(methods()).toEqual([turnWatch, rootRead, detailRead])
  const requestSignal = request.mock.calls.at(-1)?.[2].signal
  snapshot = status(12)
  last().wake()
  await tick()
  expect(ui.info().waitingForApproval).toBeUndefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(card.update).not.toHaveBeenCalled()
  card.close()
  expect(requestSignal?.aborted).toBe(true)
  expect(last().close).not.toHaveBeenCalled()
  slow.resolve(initial)
  detail = final
  const next = ui.expand()
  await tick()
  expect(next.last()).toMatchObject({
    state: 'ready',
    mode: 'watching',
    detail: final.delegation,
  })
  next.refresh()
  await tick()
  expect(reads(rootRead)).toBe(2)
  ui.info().refresh?.()
  await tick()
  expect(reads(detailRead)).toBe(3)
  expect(card.update).not.toHaveBeenCalled()
  snapshot = status(20, 'completed')
  last().wake('ended')
  await tick()
  expect(next.last()).toMatchObject({ mode: 'ended', detail: final.delegation })
  expect(ui.info().status).toBe('completed')
  expect(connect).toHaveBeenCalledTimes(1)
  expect(last().close).toHaveBeenCalledTimes(1)
  expect(reads(turnWatch)).toBe(1)
  const reopened = ui.expand()
  await tick()
  expect(reopened.last()).toMatchObject({
    mode: 'ended',
    detail: final.delegation,
  })
  expect(reads(turnWatch)).toBe(1)
  expect(reads(rootRead)).toBe(4)
})

test('详情核对失败不撤下根状态、审批和停止，同一代可以单独重试详情', async () => {
  const ui = await open()
  detail = { ...initial, turnId: 'other' }
  const card = ui.expand()
  await tick()
  expect(card.last()).toEqual({ state: 'unavailable' })
  expect(ui.info().waitingForApproval).toBe(true)
  expect(ui.controls.getSnapshot().action).toBeDefined()
  detail = initial
  const retry = ui.expand()
  await tick()
  expect(retry.last()).toMatchObject({ mode: 'watching' })
  expect(methods()).toEqual([turnWatch, rootRead, detailRead, detailRead])
  expect(connect).toHaveBeenCalledTimes(1)
  ui.info().dismiss()
  expect(last().close).toHaveBeenCalledTimes(1)
})

test('两个视图只换一次票，断线撤下旧控制。新代基线与重挂都丢弃旧响应和提示', async () => {
  const ui = await open()
  const first = last()
  const stale = hold(rootRead)
  first.wake()
  await tick()
  const card = ui.expand()
  await tick()
  first.disconnect()
  await tick()
  expect(ui.info().mode).toBe('reconnecting')
  expect(ui.info().refresh).toBeUndefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(ui.controls.getSnapshot().action).toBeUndefined()
  expect(card.last()).toEqual({ state: 'reconnecting' })
  snapshot = status(13)
  detail = final
  await Bun.sleep(560)
  expect(ui.info().mode).toBe('watching')
  expect(card.last()).toMatchObject({
    mode: 'watching',
    detail: final.delegation,
  })
  expect(ui.controls.getSnapshot().action).toBeDefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(connect).toHaveBeenCalledTimes(2)
  expect(reads(turnWatch)).toBe(2)
  first.wake('ended')
  stale.resolve(status(99, 'failed'))
  await tick()
  expect(ui.info().status).toBe('running')
  expect(reads(rootRead)).toBe(3)
  const old = last()
  ui.leave()
  expect(old.close).toHaveBeenCalledTimes(1)
  const mounted = await open()
  old.wake()
  await tick()
  expect(mounted.info().status).toBe('running')
  expect(reads(turnWatch)).toBe(3)
  expect(reads(rootRead)).toBe(4)
})

test('重连后原身份已变化，不能恢复控制或使用新身份查询旧任务', async () => {
  const ui = await open()
  connect.mockResolvedValueOnce({
    ...identity,
    session: { ...identity.session, profileId: 'foreign' },
  })
  last().disconnect()
  await Bun.sleep(560)
  expect(ui.current().state).toBe('unavailable')
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(ui.controls.getSnapshot().action).toBeUndefined()
  expect(methods()).toEqual([turnWatch, rootRead])
  expect(connect).toHaveBeenCalledTimes(2)
})

test.each(['reply', 'lost'] as const)(
  '签名取消 %s 回执在根终态之后，继续等待且不回退，不借自动更新清理未确认尝试',
  async (mode) => {
    const ui = await open()
    const held = hold(cancel)
    ui.stop()
    await tick()
    const waiting = request.mock.calls.at(-1)?.[2].signal
    expect(methods()).toEqual([turnWatch, rootRead, cancel])
    expect(ui.controls.getSnapshot().busy).toBe(true)
    expect(ui.approval.getSnapshot().prompt).toBeUndefined()
    snapshot = status(10, 'cancelling')
    last().wake()
    await tick()
    expect(ui.info().status).toBe('cancelling')
    expect(ui.controls.getSnapshot().action).toBeUndefined()
    snapshot = status(12, 'cancelled')
    last().wake('ended')
    await tick()
    expect(ui.info().status).toBe('cancelled')
    expect(waiting?.aborted).toBe(false)
    expect(ui.controls.getSnapshot().busy).toBe(true)
    expect(last().close).not.toHaveBeenCalled()
    expect(session.has(attempts)).toBe(true)
    if (mode === 'reply') held.resolve(stopped)
    else held.reject(Error('reply lost'))
    await tick()
    expect(last().close).toHaveBeenCalledTimes(1)
    expect(ui.info().status).toBe('cancelled')
    expect(ui.controls.getSnapshot().busy).toBe(false)
    expect(session.has(attempts)).toBe(mode === 'lost')
    expect(reads(cancel)).toBe(1)
    if (mode === 'lost') {
      const [check] = ui.controls.getSnapshot().checks
      assert(check)
      ui.controls.verify(check)
      await tick()
      expect(session.has(attempts)).toBe(false)
      expect(reads(cancel)).toBe(1)
      expect(ui.info().status).toBe('cancelled')
    }
  },
)

test('根快照已切换后收起进度，立即结束本页取消等待，保留待核对的原尝试', async () => {
  const ui = await open()
  const reply = hold(cancel)
  ui.stop()
  await tick()
  snapshot = status(10, 'cancelling')
  last().wake()
  await tick()
  expect(ui.info().status).toBe('cancelling')
  expect(ui.controls.getSnapshot().busy).toBe(true)
  ui.info().dismiss()
  expect(ui.controls.getSnapshot().busy).toBe(false)
  expect(ui.controls.getSnapshot().notice).toBeUndefined()
  expect(ui.controls.getSnapshot().checks).toHaveLength(1)
  reply.resolve(stopped)
  await tick()
  expect(ui.current().state).toBe('available')
  expect(ui.controls.getSnapshot().notice).toBeUndefined()
  expect(ui.controls.getSnapshot().checks).toHaveLength(1)
  expect(reads(cancel)).toBe(1)
  expect(last().close).toHaveBeenCalledTimes(1)
})

test('自动刷新不能将未确认取消变成新的提交，未核对期间即使水位推进也保持锁定', async () => {
  const ui = await open()
  const reply = hold(cancel)
  ui.stop()
  await tick()
  reply.reject(Error('lost'))
  await tick()
  snapshot = status(12, 'running', true)
  last().wake()
  await tick()
  expect(ui.info().waitingForApproval).toBeUndefined()
  expect(ui.controls.getSnapshot().action).toBeUndefined()
  expect(ui.controls.getSnapshot().checks).toHaveLength(1)
  expect(session.has(attempts)).toBe(true)
  expect(reads(cancel)).toBe(1)
})

test('正在读取的旧运行快照不能撤销已确认的取消，取消中继续跟踪至 Host 退出', async () => {
  const ui = await open()
  const stale = hold(rootRead)
  last().wake()
  await tick()
  ui.stop()
  await tick()
  expect(ui.info().status).toBe('cancelling')
  snapshot = status(10, 'cancelling')
  stale.resolve(pending)
  await tick()
  expect(ui.info().status).toBe('cancelling')
  expect(ui.controls.getSnapshot().action).toBeUndefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(reads(rootRead)).toBe(3)
  snapshot = status(16, 'cancelled')
  last().wake('ended')
  await tick()
  expect(ui.info().status).toBe('cancelled')
  expect(reads(turnWatch)).toBe(1)
  expect(reads(cancel)).toBe(1)
})

test('根任务先结束不会中止 Shell 在途答复，未确认时只能显式核对原回执', async () => {
  const ui = await open()
  const held = hold(answer)
  const shown = ui.approval.getSnapshot().prompt
  assert(shown)
  ui.approval.answer(shown, 'reject')
  await tick()
  expect(methods()).toEqual([turnWatch, rootRead, rootRead, answer])
  const signal = request.mock.calls.at(-1)?.[2].signal
  snapshot = status(16, 'completed')
  last().wake('ended')
  await tick()
  expect(ui.info().status).toBe('completed')
  expect(signal?.aborted).toBe(false)
  expect(ui.approval.getSnapshot().busy).toBe(true)
  expect(last().close).not.toHaveBeenCalled()
  held.reject(Error('reply lost'))
  await tick()
  expect(ui.approval.getSnapshot().checks).toHaveLength(1)
  expect(session.get(approvals)).toHaveLength(1)
  expect(reads(answer)).toBe(1)
  expect(last().close).toHaveBeenCalledTimes(1)
})

test.each([true, false])(
  '只为同一原接纳的审批核对借用根连接，完全匹配 %s',
  async (match) => {
    const item = {
      hostEpoch: saved.hostEpoch,
      profileId: saved.profileId,
      subjectId: saved.subjectId,
      ...original,
      acceptedSeq: match ? original.acceptedSeq : 1,
      approvalId: approval.approvalId,
      invocationId: approval.invocationId,
      attemptId: crypto.randomUUID(),
    }
    store(approvals, [item])
    const ui = await open()
    const [check] = ui.approval.getSnapshot().checks
    assert(check)
    const reply = hold(checkReceipt)
    ui.approval.verify(check)
    await tick()
    expect(methods()).toEqual([turnWatch, rootRead, checkReceipt])
    expect(request.mock.calls.at(-1)?.[1]).toEqual({
      ...target,
      approvalId: item.approvalId,
      invocationId: item.invocationId,
    })
    expect(connect).toHaveBeenCalledTimes(match ? 1 : 2)
    reply.resolve({ receipt: null })
    await tick()
    expect(ui.approval.getSnapshot().checks).toHaveLength(1)
    expect(ui.info().mode).toBe('watching')
    expect(session.get(approvals)).toEqual([item])
  },
)

test('同水位撤权时连点刷新只重读一次，不替换观察或延长旧审批有效期', async () => {
  const ui = await open()
  const first = ui.info()
  expect(first.waitingForApproval).toBe(true)
  snapshot = status(8)
  first.refresh?.()
  first.refresh?.()
  await tick()
  expect(ui.info().waitingForApproval).toBeUndefined()
  expect(ui.info().watchDetail).toBe(first.watchDetail)
  expect(ui.controls.getSnapshot().action).toBeDefined()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  expect(methods()).toEqual([turnWatch, rootRead, rootRead])
  expect(connect).toHaveBeenCalledTimes(1)
})
