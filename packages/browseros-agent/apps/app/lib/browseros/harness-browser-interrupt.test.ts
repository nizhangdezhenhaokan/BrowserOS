import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  createBrowserTurnApproval,
  createTurnInterrupt,
} from '@browseros/harness-client-ui/browser-progress'
import {
  createThreadTurns,
  ThreadDirectoryError,
  type ThreadTurnRead,
} from '@browseros/harness-client-ui/thread-history'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import {
  HARNESS_ERROR_CODES,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import { createTestSessionLocks } from './__fixtures__/session-locks'
import type { PendingBrowserInterrupt } from './harness-browser-pending-interrupt'

const recent = 'session:harness.browser.recent-receipt'
const attempts = 'session:harness.browser.pending-interrupt'
const approvals = 'session:harness.browser.approval-attempts'
const read = 'browser/turn/approval/read'
const interrupt = 'browser/turn/interrupt'
const proof = 'browser/turn/delegation/read'
const result = 'browser/turn/result/read'
const target = { threadId: 'thread', turnId: 'root' }
const receipt = { ...target, acceptedSeq: 3, status: 'created' } as const
const saved = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
  receipt,
}
const next = {
  ...saved,
  receipt: { ...receipt, turnId: 'later', threadId: 'later-thread' },
}
const original = {
  attemptId: crypto.randomUUID(),
  target: saved,
  throughSeq: 8,
}
const successor = { ...original, attemptId: crypto.randomUUID() }
const decision = {
  ...target,
  approvalId: 'approval',
  invocationId: 'invocation',
}
const pendingApproval = {
  ...decision,
  profileId: saved.profileId,
  toolName: 'delegate_agent',
  reason: '原任务审批',
  argumentsDigest: 'digest',
  argumentsSummary: '一次委派',
  resourceScopeSummary: '原 Tab',
  policyRevision: 'v1',
  requestedAt: 2,
  expiresAt: Date.now() + 600_000,
}
function status(status = 'running', throughSeq = 8) {
  return {
    snapshot: { throughSeq, turn: { ...receipt, status } },
    pendingApproval: null,
  }
}
const running = status()
const stopping = { ...target, throughSeq: 10, status: 'cancelling' }
const finished = status('cancelled', 12)
const page = Object.assign(new EventTarget(), { hidden: false })
const session = new Map<string, unknown>()
const watchers = new Map<string, Set<() => void>>()
function update(key: string, value?: unknown) {
  if (value === undefined) session.delete(key)
  else session.set(key, structuredClone(value))
  for (const listener of watchers.get(key) ?? []) listener()
}
function pending(...entries: PendingBrowserInterrupt[]) {
  update(attempts, { entries })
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
const request = mock(
  async (
    method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => {
    if (method === read) return running
    if (method === proof)
      return {
        ...target,
        acceptedSeq: receipt.acceptedSeq,
        throughSeq: 8,
        delegation: null,
      }
    if (method === interrupt) return stopping
    throw new Error(method)
  },
)
const connect = mock(async () => ({
  capabilities: { transport: { subscriptions: false } },
  hostEpoch: saved.hostEpoch,
  session: { profileId: saved.profileId, subjectId: saved.subjectId },
}))
const close = mock(() => {})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: () => ({
    connect,
    close,
    request,
    connectionSignal: new AbortController().signal,
  }),
}))
const { createSidebarBrowserProgress } = await import(
  './harness-browser-progress'
)
const { createBrowserOSHarnessClient } = await import('./harness-connection')
const { bindHarnessThreadInterrupt } = await import(
  './harness-thread-interrupt'
)
const { browserInterrupts } = await import(
  './harness-browser-pending-interrupt'
)

const previous = new Map<string, PropertyDescriptor | undefined>()
function install(key: string, value: unknown) {
  if (!previous.has(key))
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value })
}
const tick = () => Bun.sleep(0)
const releases = new Set<() => void>()
let storageLocks: ReturnType<typeof createTestSessionLocks>
const held = new Set<string>()
function lockRequest(
  key: string,
  options: LockOptions | (() => Promise<unknown>),
  callback?: (lock: object | null) => Promise<unknown>,
) {
  if (key === attempts) return storageLocks.request(key, options, callback)
  if (typeof options === 'function' || !callback || !options.ifAvailable)
    throw Error('未按原任务试取')
  if (held.has(key)) return callback(null)
  held.add(key)
  return callback({ name: key }).finally(() => held.delete(key))
}
beforeEach(() => {
  storageLocks = createTestSessionLocks()
  page.hidden = false
  install('chrome', { browserOS: { getHarnessConnection() {} } })
  install('document', page)
  install('window', new EventTarget())
  install('navigator', { locks: { request: lockRequest } })
  update(recent, { ...saved, admissionOrder: 1 })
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
  for (const set of watchers.values()) expect(set.size).toBe(0)
  expect(held.size).toBe(0)
  expect(close).toHaveBeenCalledTimes(connect.mock.calls.length)
  for (const [method, params] of request.mock.calls) {
    if (method === 'agent/execution/read') {
      expect(params).toEqual({
        ...target,
        acceptedSeq: receipt.acceptedSeq,
        throughSeq: running.snapshot.throughSeq,
      })
      continue
    }
    expect([read, interrupt, result, proof]).toContain(method)
    expect(params).toEqual(
      method === interrupt || method === proof
        ? { ...target, acceptedSeq: receipt.acceptedSeq }
        : target,
    )
  }
  watchers.clear()
  session.clear()
  mock.clearAllMocks()
})
const methods = () => request.mock.calls.map(([method]) => method)
async function mount() {
  const controls = createTurnInterrupt()
  const approval = createBrowserTurnApproval()
  const progress = createSidebarBrowserProgress(approval, controls)
  const leave = progress.subscribe(() => {})
  releases.add(leave)
  await tick()
  const { getSnapshot, interrupt, verify } = controls.source
  const current = progress.getSnapshot
  return {
    leave,
    current,
    getSnapshot,
    interrupt,
    verify,
    approval: approval.source,
    async view() {
      const entry = current()
      if (entry.state !== 'available') throw Error('缺少上次摘要')
      entry.view()
      await tick()
    },
    async refresh() {
      const entry = current()
      if (entry.state !== 'status' || !entry.refresh)
        throw Error('缺少原摘要刷新')
      entry.refresh()
      await tick()
    },
    cancel() {
      const { action } = getSnapshot()
      if (!action) throw Error('缺少取消操作')
      interrupt(action)
      interrupt(action)
    },
    async check() {
      const [item] = getSnapshot().checks
      if (!item) throw Error('缺少核对入口')
      verify(item)
      verify(item)
      await tick()
    },
  }
}

test('审批期间停止只发送原根任务，Slot 无控制权，收尾和实际终态分别确认', async () => {
  const ui = await mount()
  expect(connect).not.toHaveBeenCalled()
  request.mockResolvedValueOnce({ ...running, pendingApproval })
  await ui.view()
  const shown = ui.approval.getSnapshot().prompt
  if (!shown) throw Error('缺少原审批')
  expect(ui.current()).toMatchObject({
    status: 'running',
    waitingForApproval: true,
  })
  expect(Object.keys(ui.current()).sort()).toEqual([
    'dismiss',
    'mode',
    'readDetail',
    'readExecution',
    'refresh',
    'state',
    'status',
    'waitingForApproval',
    'watchDetail',
  ])
  update(recent, { ...next, admissionOrder: 2 })
  await tick()
  ui.cancel()
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  ui.approval.answer(shown, 'reject')
  await tick()
  expect(ui.current()).toMatchObject({ status: 'cancelling' })
  expect(ui.current()).not.toHaveProperty('waitingForApproval')
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(session.has(attempts)).toBe(false)
  expect(session.has(approvals)).toBe(false)
  request.mockResolvedValueOnce(finished)
  await ui.refresh()
  expect(ui.current()).toMatchObject({ status: 'cancelled' })
  expect(ui.current()).not.toHaveProperty('readResult')
  expect(methods()).toEqual([read, interrupt, read])
  expect(connect).toHaveBeenCalledTimes(3)
})

test('进度 Slot 只拿到原接纳的配置读取函数。新回执不改变目标，旧视图释放后不能请求', async () => {
  const ui = await mount()
  await ui.view()
  const entry = ui.current()
  if (entry.state !== 'status' || !entry.readExecution)
    throw new Error('缺少原接纳读取入口')
  const execution = {
    agentDefinitionId: 'orchestrator',
    driver: 'native-loop',
    agentRevision: '1',
    preset: { presetId: 'orchestrator', revision: '1' },
    acpRevision: null,
    capabilities: {
      interrupt: true,
      resume: false,
      steer: false,
      approvalBridge: false,
      contextInspection: 'full',
    },
  } as const
  const original = { ...target, throughSeq: 8, acceptedSeq: 3 }
  update(recent, { ...next, admissionOrder: 2 })
  await tick()
  request.mockResolvedValueOnce({ ...original, execution })
  expect(await entry.readExecution(new AbortController().signal)).toEqual(
    execution,
  )
  expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    'agent/execution/read',
    original,
  ])
  expect(session.has(attempts)).toBe(false)
  expect(session.has(approvals)).toBe(false)
  entry.dismiss()
  await expect(
    entry.readExecution(new AbortController().signal),
  ).rejects.toThrow()
  expect(methods()).toEqual([read, 'agent/execution/read'])
})

test('取消时已完成，正文仍绑定原接纳并拒绝早于完成水位的结果', async () => {
  const ui = await mount()
  await ui.view()
  request.mockResolvedValueOnce({ ...stopping, status: 'completed' })
  ui.cancel()
  await tick()
  const entry = ui.current()
  if (entry.state !== 'status' || !entry.readResult)
    throw Error('缺少已完成的原摘要')
  expect(entry.status).toBe('completed')
  const summary = {
    ...target,
    acceptedSeq: 3,
    throughSeq: 10,
    text: '原摘要',
    itemId: 'assistant',
    itemSeq: 9,
  }
  request.mockResolvedValueOnce({ summary: { ...summary, throughSeq: 9 } })
  await expect(entry.readResult(new AbortController().signal)).rejects.toThrow()
  request.mockResolvedValueOnce({ summary })
  expect(await entry.readResult(new AbortController().signal)).toBe(
    summary.text,
  )
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(methods()).toEqual([read, interrupt, result, result])
})

test('两页同时停止只派发一次，第三次显式点击也不能排队重发；另一页只读核对仍可用', async () => {
  const a = await mount()
  const b = await mount()
  request.mockResolvedValueOnce({ ...running, pendingApproval })
  request.mockResolvedValueOnce({ ...running, pendingApproval })
  await Promise.all([a.view(), b.view()])
  const reply = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => reply.promise)
  a.cancel()
  b.cancel()
  await tick()
  expect(methods()).toEqual([read, read, interrupt])
  expect(a.getSnapshot().busy).toBe(true)
  expect(a.approval.getSnapshot().prompt).toBeUndefined()
  expect(b.approval.getSnapshot().prompt).toBeUndefined()
  const [entry] = await browserInterrupts.read()
  expect(entry).toEqual({ ...original, attemptId: expect.any(String) })
  expect(b.getSnapshot().checks).toHaveLength(1)
  await b.check()
  expect(b.getSnapshot().action?.checkedAttemptId).toBe(entry?.attemptId)
  b.cancel()
  await tick()
  expect(await browserInterrupts.read()).toEqual([entry])
  expect(methods()).toEqual([read, read, interrupt, read])
  reply.resolve(stopping)
  await tick()
  expect(a.current()).toMatchObject({ status: 'cancelling' })
  expect(b.getSnapshot()).toMatchObject({
    action: undefined,
    checks: [],
    notice: undefined,
  })
  expect(session.has(attempts)).toBe(false)
})

test('回包丢失后重挂只发现原尝试，普通查看不解锁，显式核对及再次点击固定原任务', async () => {
  const first = await mount()
  await first.view()
  request.mockRejectedValueOnce(Error('响应丢失'))
  first.cancel()
  await tick()
  const [entry] = await browserInterrupts.read()
  expect(entry).toEqual({ ...original, attemptId: expect.any(String) })
  expect(first.getSnapshot().notice?.text).toContain('未确认')
  await first.refresh()
  expect(first.getSnapshot().action).toBeUndefined()
  expect(methods()).toEqual([read, interrupt, read])
  first.leave()
  update(recent, { ...next, admissionOrder: 2 })
  const ui = await mount()
  expect(ui.getSnapshot().checks).toHaveLength(1)
  expect(methods()).toEqual([read, interrupt, read])
  await ui.check()
  expect(methods()).toEqual([read, interrupt, read, read])
  expect(ui.getSnapshot().action?.checkedAttemptId).toBe(entry?.attemptId)
  await ui.refresh()
  expect(ui.getSnapshot().action).toBeUndefined()
  await ui.check()
  ui.cancel()
  await tick()
  expect(methods()).toEqual([
    read,
    interrupt,
    read,
    read,
    read,
    read,
    interrupt,
  ])
  expect(ui.current()).toMatchObject({ status: 'cancelling' })
  expect(session.has(attempts)).toBe(false)
  expect(session.get(recent)).toEqual({ ...next, admissionOrder: 2 })
  expect(setItem.mock.calls[1]?.[1]).not.toEqual(setItem.mock.calls[0]?.[1])
})

test.each(['hide', 'leave', 'profile'] as const)(
  '发送后退出 %s，迟到回复不改视图，重挂只读结清原尝试',
  async (mode) => {
    const ui = await mount()
    await ui.view()
    const reply = Promise.withResolvers<unknown>()
    request.mockReturnValueOnce(reply.promise)
    ui.cancel()
    await tick()
    const signal = request.mock.calls[1]?.[2].signal
    expect(signal?.aborted).toBe(false)
    if (mode === 'hide') {
      page.hidden = true
      page.dispatchEvent(new Event('visibilitychange'))
    } else if (mode === 'profile')
      update(recent, { ...saved, profileId: 'else', admissionOrder: 2 })
    else ui.leave()
    await tick()
    expect(signal?.aborted).toBe(true)
    reply.resolve(stopping)
    await tick()
    expect(ui.getSnapshot().checks).toHaveLength(0)
    expect(await browserInterrupts.read()).toHaveLength(1)
    ui.leave()
    page.hidden = false
    update(recent, { ...saved, admissionOrder: 1 })
    const peer = await mount()
    expect(methods()).toEqual([read, interrupt])
    request.mockResolvedValueOnce(finished)
    await peer.check()
    expect(methods()).toEqual([read, interrupt, read])
    expect(peer.current()).toMatchObject({ status: 'cancelled' })
    expect(session.has(attempts)).toBe(false)
  },
)

test.each([
  { turnId: 'child' },
  { threadId: 'other' },
  { throughSeq: 7 },
  { throughSeq: 8 },
  { status: 'running' },
  { extra: true },
])('错目标、旧水位或畸形取消回复保留原尝试 %#', async (change) => {
  const ui = await mount()
  await ui.view()
  request.mockResolvedValueOnce({ ...stopping, ...change })
  ui.cancel()
  await tick()
  expect(ui.current()).toMatchObject({ status: 'running' })
  expect(ui.getSnapshot().checks).toHaveLength(1)
  expect(ui.getSnapshot().notice?.text).toContain('未确认')
  expect(methods()).toEqual([read, interrupt])
})

test.each(['hostEpoch', 'profileId', 'subjectId'] as const)(
  '换票后 %s 改变，不发送取消也不泄漏其他身份登记',
  async (field) => {
    pending({ ...original, target: { ...saved, [field]: 'foreign' } })
    const ui = await mount()
    expect(ui.getSnapshot().checks).toHaveLength(0)
    await ui.view()
    const foreign = { ...saved, [field]: 'foreign' }
    connect.mockResolvedValueOnce({
      capabilities: { transport: { subscriptions: false } },
      hostEpoch: foreign.hostEpoch,
      session: { profileId: foreign.profileId, subjectId: foreign.subjectId },
    })
    ui.cancel()
    await tick()
    expect(methods()).toEqual([read])
    expect(ui.getSnapshot().notice?.text).toContain('未发送')
    expect(await browserInterrupts.read()).toEqual([
      { ...original, target: foreign },
    ])
    expect(setItem).not.toHaveBeenCalled()
  },
)

test.each(['locks', 'write', 'read'] as const)(
  '跨页登记不可用时不发送，恢复后需用户再次点击 %s',
  async (fault) => {
    const ui = await mount()
    await ui.view()
    if (fault === 'locks') install('navigator', {})
    if (fault === 'write') setItem.mockRejectedValueOnce(Error('写失败'))
    if (fault === 'read') getItem.mockRejectedValueOnce(Error('读失败'))
    ui.cancel()
    await tick()
    expect(methods()).toEqual([read])
    expect(ui.getSnapshot().notice?.text).toContain('未发送')
    expect(session.has(attempts)).toBe(false)
    install('navigator', { locks: { request: lockRequest } })
    ui.cancel()
    await tick()
    expect(methods()).toEqual([read, interrupt])
  },
)

test.each([
  HARNESS_ERROR_CODES.PERMISSION_DENIED,
  HARNESS_ERROR_CODES.STALE_RESOURCE,
  HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
])('签名取消返回 %s，只有明确拒绝才释放原记录', async (code) => {
  const ui = await mount()
  await ui.view()
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      message: '失败',
      data: { code },
    }),
  )
  ui.cancel()
  await tick()
  const unknown = code === HARNESS_ERROR_CODES.HOST_UNAVAILABLE
  expect(session.has(attempts)).toBe(unknown)
  expect(ui.getSnapshot().notice?.text).toContain(unknown ? '未确认' : '被拒绝')
  expect(ui.current()).toMatchObject({ status: 'running' })
})

test.each(['replace', 'clear'] as const)(
  '显式核对期间原登记被另一页 %s，迟到的运行快照不解锁停止',
  async (action) => {
    pending(original)
    const ui = await mount()
    const reply = Promise.withResolvers<unknown>()
    request.mockReturnValueOnce(reply.promise)
    await ui.check()
    if (action === 'replace') pending(successor)
    else update(attempts)
    reply.resolve(running)
    await tick()
    expect(ui.getSnapshot().action).toBeUndefined()
    expect(await browserInterrupts.read()).toEqual(
      action === 'replace' ? [successor] : [],
    )
    expect(methods()).toEqual([read])
  },
)

test('重挂的核对拒绝倒退、矛盾状态和错接纳，迟到的确认不误删替换项或改写原审批登记', async () => {
  pending(original)
  const decisionCheck = {
    ...decision,
    attemptId: crypto.randomUUID(),
    hostEpoch: saved.hostEpoch,
    profileId: saved.profileId,
    subjectId: saved.subjectId,
    acceptedSeq: 3,
  }
  update(approvals, [decisionCheck])
  const ui = await mount()
  for (const reply of [
    status('running', 7),
    status('cancelling', 8),
    {
      snapshot: {
        ...finished.snapshot,
        turn: { ...finished.snapshot.turn, acceptedSeq: 4 },
      },
      pendingApproval: null,
    },
  ]) {
    request.mockResolvedValueOnce(reply)
    await ui.check()
    expect(ui.current().state).toBe('unavailable')
    expect(ui.getSnapshot().action).toBeUndefined()
    expect(await browserInterrupts.read()).toEqual([original])
  }
  const later = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(later.promise)
  await ui.check()
  pending(successor)
  later.resolve(finished)
  await tick()
  expect(await browserInterrupts.read()).toEqual([successor])
  expect(session.get(approvals)).toEqual([decisionCheck])
  expect(ui.approval.getSnapshot().checks).toHaveLength(1)
  expect(methods()).toEqual([read, read, read, read])
})

test('等待登记时收起立即释放发送锁，不等其他页面解锁也不发送', async () => {
  const ui = await mount()
  await ui.view()
  const gate = Promise.withResolvers<void>()
  void storageLocks.request(attempts, () => gate.promise)
  ui.cancel()
  await tick()
  expect(held.size).toBe(1)
  const entry = ui.current()
  if (entry.state !== 'status') throw Error('原任务状态丢失')
  entry.dismiss()
  try {
    await tick()
    expect(held.size).toBe(0)
  } finally {
    gate.resolve()
  }
  await tick()
  expect(methods()).toEqual([read])
  expect(setItem).not.toHaveBeenCalled()
  expect(ui.getSnapshot().action).toBeUndefined()
})

test('清理排队时卸载立即释放发送锁，重挂仍按原尝试只读核对', async () => {
  const ui = await mount()
  await ui.view()
  const reply = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(reply.promise)
  ui.cancel()
  await tick()
  const [entry] = await browserInterrupts.read()
  expect(entry?.target).toEqual(saved)
  const gate = Promise.withResolvers<void>()
  void storageLocks.request(attempts, () => gate.promise)
  try {
    reply.resolve(stopping)
    await tick()
    expect(held.size).toBe(1)
    ui.leave()
    await tick()
    expect(held.size).toBe(0)
  } finally {
    gate.resolve()
  }
  const remounted = await mount()
  expect(methods()).toEqual([read, interrupt])
  expect(await browserInterrupts.read()).toEqual([entry])
  request.mockResolvedValueOnce(finished)
  await remounted.check()
  expect(methods()).toEqual([read, interrupt, read])
  expect(remounted.current()).toMatchObject({ status: 'cancelled' })
  expect(await browserInterrupts.read()).toEqual([])
})

test('未确认的原尝试在等待替换时已经结清，不能变成初次取消', async () => {
  pending(original)
  const ui = await mount()
  await ui.check()
  const gate = Promise.withResolvers<void>()
  void storageLocks.request(attempts, () => gate.promise)
  ui.cancel()
  await tick()
  update(attempts)
  gate.resolve()
  await tick()
  expect(methods()).toEqual([read])
  expect(ui.getSnapshot().action).toBeUndefined()
  expect(await browserInterrupts.read()).toEqual([])
})

test('记录按原接纳与尝试分别去重，坏项不遮住相邻任务，跨 Profile 不暴露核对入口', async () => {
  const sibling = { ...successor, target: next }
  const other = {
    ...successor,
    attemptId: crypto.randomUUID(),
    target: { ...saved, subjectId: 'other' },
  }
  update(attempts, {
    entries: [
      { ...original, secret: 'ticket' },
      { ...original, throughSeq: 2 },
      { ...original, attemptId: 'bad' },
      original,
      { ...sibling, attemptId: original.attemptId },
      successor,
      sibling,
      other,
    ],
  })
  const ui = await mount()
  expect(ui.getSnapshot().checks.map((i) => i.turnId)).toEqual([
    'root',
    'later',
  ])
  expect(await browserInterrupts.read()).toEqual([original, sibling, other])
  request.mockResolvedValueOnce(status('cancelling', 9))
  await ui.check()
  expect(await browserInterrupts.read()).toEqual([sibling, other])
  expect(ui.getSnapshot().checks.map((i) => i.turnId)).toEqual(['later'])
  expect(ui.current()).toMatchObject({ status: 'cancelling' })
  request.mockResolvedValueOnce(status('running', 10))
  await ui.refresh()
  expect(ui.current().state).toBe('unavailable')
  expect(ui.getSnapshot().action).toBeUndefined()
})

const identity = {
  hostEpoch: saved.hostEpoch,
  profileId: saved.profileId,
  subjectId: saved.subjectId,
}
const active: ThreadTurnView = {
  ...target,
  acceptedSeq: 3,
  status: 'running',
  throughSeq: 8,
  createdAt: 100,
  startedAt: 101,
  completedAt: null,
}

async function mountThread(
  scope = identity,
  originalThread?: string,
  agentDefinitionId = 'orchestrator',
) {
  const turns = createThreadTurns(() => {})
  const controller = new AbortController()
  const readTurn = mock<ThreadTurnRead>(async () => active)
  const connection = {
    signal: controller.signal,
    readTurn,
    bindInterrupt: bindHarnessThreadInterrupt(
      createBrowserOSHarnessClient(),
      scope,
      originalThread,
    ),
  }
  const thread = {
    threadId: target.threadId,
    profileId: identity.profileId,
    driver: 'native-loop' as const,
    agentDefinitionId,
    createdAt: 1,
    updatedAt: 2,
    title: '测试',
    archived: false,
    origin: { type: 'root' as const },
  }
  const current = { thread, activeTurnId: target.turnId, throughSeq: 8 }
  const leave = () => {
    controller.abort()
    turns.disconnect()
  }
  releases.add(leave)
  turns.confirm(current, connection)
  await tick()
  const toggle = () => turns.toggle({ turnId: target.turnId, throughSeq: 8 })
  toggle()
  await tick()
  const controls = () => turns.getSnapshot().interrupt
  const view = () => controls()?.getSnapshot()
  return {
    leave,
    turns,
    connection,
    current,
    readTurn,
    toggle,
    controls,
    view,
    cancel() {
      const action = view()?.action
      if (!action) throw new Error('未核验原接纳')
      controls()?.interrupt(action)
      controls()?.interrupt(action)
    },
    async check() {
      const check = view()?.checks[0]
      if (!check) throw new Error('未找到原核对')
      controls()?.verify(check)
      await tick()
    },
  }
}

test('目录停止使用本代连接，和进度及审批共用原登记，最近回执不能代换旧接纳', async () => {
  const ui = await mount()
  request.mockResolvedValueOnce({ ...running, pendingApproval })
  await ui.view()
  const history = await mountThread()
  expect(methods()).toEqual([read, proof])
  expect(ui.approval.getSnapshot().prompt).toBeDefined()
  const calls = connect.mock.calls.length
  update(recent, { ...next, admissionOrder: 2 })
  const reply = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(reply.promise)
  history.cancel()
  ui.cancel()
  await tick()
  expect(methods()).toEqual([read, proof, interrupt])
  expect(ui.approval.getSnapshot().prompt).toBeUndefined()
  const [record] = await browserInterrupts.read()
  expect(record).toEqual({
    attemptId: expect.any(String),
    target: { ...identity, receipt: { ...target, acceptedSeq: 3 } },
    throughSeq: 8,
  })
  expect(connect.mock.calls).toHaveLength(calls)
  history.readTurn.mockResolvedValue({
    ...active,
    status: 'cancelling',
    throughSeq: 10,
  })
  reply.resolve(stopping)
  await tick()
  expect(history.view()?.action).toBeUndefined()
  expect(
    history.turns.getSnapshot().entries.get(target.turnId)?.value?.status,
  ).toBe('cancelling')
  expect(await browserInterrupts.read()).toEqual([])
  expect(ui.getSnapshot().checks).toHaveLength(0)
  expect(connect.mock.calls).toHaveLength(calls)
})

test('历史取消未确认，普通刷新和进度重挂不重发，原进度入口可核对精简定位', async () => {
  const history = await mountThread(identity, target.threadId)
  request.mockRejectedValueOnce(new Error('取消回执丢失'))
  history.cancel()
  await tick()
  history.turns.refresh(target.turnId)
  await tick()
  expect(history.view()?.action).toBeUndefined()
  expect(history.view()?.checks).toHaveLength(1)
  history.leave()
  const progress = await mount()
  expect(progress.getSnapshot().checks).toHaveLength(1)
  expect(methods().filter((m) => m === interrupt)).toHaveLength(1)
  request.mockResolvedValueOnce(finished)
  await progress.check()
  expect(progress.current()).toMatchObject({ status: 'cancelled' })
  expect(await browserInterrupts.read()).toEqual([])
  expect(methods().filter((m) => m === interrupt)).toHaveLength(1)
})

test('进度的原登记可在固定历史核对，换尝试后旧点击不能再次取消或误删', async () => {
  pending(original)
  const item = await mountThread(identity, target.threadId)
  expect(item.view()?.action).toBeUndefined()
  await item.check()
  const old = item.view()?.action
  if (!old) throw new Error('缺少重试')
  expect(old.checkedAttemptId).toBe(original.attemptId)
  pending(successor)
  await tick()
  item.controls()?.interrupt(old)
  await tick()
  expect(await browserInterrupts.read()).toEqual([successor])
  expect(methods()).not.toContain(interrupt)
  item.readTurn.mockResolvedValue({
    ...active,
    status: 'cancelled',
    throughSeq: 12,
    completedAt: 120,
  })
  await item.check()
  expect(await browserInterrupts.read()).toEqual([])
  expect(methods()).not.toContain(interrupt)
})

test('已离槽或预检期间换轮不会发送，旧动作不作用于后继执行', async () => {
  const item = await mountThread()
  const blocked = Promise.withResolvers<ThreadTurnView>()
  item.readTurn.mockReturnValueOnce(blocked.promise)
  item.cancel()
  await tick()
  item.readTurn.mockImplementation(async ({ turnId }) =>
    turnId === target.turnId
      ? { ...active, status: 'completed', throughSeq: 15, completedAt: 120 }
      : { ...active, turnId, acceptedSeq: 12, throughSeq: 15 },
  )
  item.turns.confirm(
    { ...item.current, activeTurnId: 'second', throughSeq: 15 },
    item.connection,
  )
  blocked.resolve(active)
  await tick()
  expect(
    item.turns.getSnapshot().entries.get(target.turnId)?.value?.status,
  ).toBe('completed')
  expect(item.turns.getSnapshot().entries.get('second')?.value?.status).toBe(
    'running',
  )
  expect(item.view()?.action).toBeUndefined()
  expect(methods()).toEqual([proof])
  expect(session.has(attempts)).toBe(false)
})

test('核对前权限撤回，旧闭包及晚到的归属响应均不能恢复停止操作', async () => {
  const deferred = Promise.withResolvers<unknown>()
  request.mockReturnValueOnce(deferred.promise)
  const item = await mountThread()
  expect(item.view()?.action).toBeUndefined()
  item.toggle()
  deferred.resolve({
    ...target,
    acceptedSeq: 3,
    throughSeq: 8,
    delegation: null,
  })
  await tick()
  expect(item.controls()).toBeUndefined()
  item.toggle()
  await tick()
  item.readTurn.mockRejectedValueOnce(
    new ThreadDirectoryError('denied', 'turn'),
  )
  item.cancel()
  await tick()
  expect(item.controls()).toBeUndefined()
  expect(item.turns.getSnapshot().entries.get(target.turnId)?.issue).toBe(
    'denied',
  )
  expect(methods()).toEqual([proof, proof])
  expect(await browserInterrupts.read()).toEqual([])
})

test.each([
  { acceptedSeq: 2 },
  { threadId: 'other' },
  { turnId: 'other' },
  { throughSeq: 7 },
])('拒绝不匹配的 Browser 证明 %j，原生执行状态仍可查看', async (patch) => {
  request.mockResolvedValueOnce({
    ...target,
    acceptedSeq: 3,
    throughSeq: 8,
    delegation: null,
    ...patch,
  })
  const item = await mountThread()
  expect(item.view()?.action).toBeUndefined()
  expect(item.turns.getSnapshot().entries.get(target.turnId)?.value).toEqual(
    active,
  )
  expect(methods()).toEqual([proof])
})

test('连接或原线程不匹配、非 Browser 根、主体与 Host 换代均不能继承旧操作', async () => {
  pending(original)
  for (const item of [
    await mountThread({ ...identity, profileId: 'other' }),
    await mountThread(identity, 'other'),
    await mountThread(identity, undefined, 'workspace'),
  ])
    expect(item.controls()).toBeUndefined()
  expect(methods()).toEqual([])
  for (const scope of [
    { ...identity, subjectId: 'other' },
    { ...identity, hostEpoch: 'other' },
  ]) {
    request.mockRejectedValueOnce(new Error('无 Browser 归属'))
    const item = await mountThread(scope)
    expect(item.view()?.checks).toHaveLength(0)
    expect(item.view()?.action).toBeUndefined()
  }
  expect(connect).not.toHaveBeenCalled()
  expect(await browserInterrupts.read()).toEqual([original])
})

test('目录已通过预检但登记锁仍被其他页占用，活动槽换轮立即释放且不发送', async () => {
  const item = await mountThread()
  const gate = Promise.withResolvers<void>()
  void storageLocks.request(attempts, () => gate.promise)
  try {
    item.cancel()
    await tick()
    expect(held.size).toBe(1)
    expect(item.readTurn).toHaveBeenCalledTimes(2)
    item.readTurn.mockImplementation(async ({ turnId }) =>
      turnId === target.turnId
        ? { ...active, status: 'completed', throughSeq: 15, completedAt: 120 }
        : { ...active, turnId, acceptedSeq: 12, throughSeq: 15 },
    )
    item.turns.confirm(
      { ...item.current, activeTurnId: 'next', throughSeq: 15 },
      item.connection,
    )
    await tick()
    expect(held.size).toBe(0)
    expect(item.view()?.action).toBeUndefined()
  } finally {
    gate.resolve()
  }
  await tick()
  expect(methods()).toEqual([proof])
  expect(setItem).not.toHaveBeenCalled()
})

test('确认取消后旧的运行快照不恢复写资格，实际中断由持久执行查询确认', async () => {
  const item = await mountThread()
  item.cancel()
  await tick()
  expect(methods()).toEqual([proof, interrupt])
  expect(item.view()?.action).toBeUndefined()
  expect(item.readTurn).toHaveBeenCalledTimes(3)
  item.readTurn.mockResolvedValue({
    ...active,
    status: 'interrupted',
    throughSeq: 12,
    completedAt: 180,
  })
  item.turns.confirm(
    { ...item.current, activeTurnId: null, throughSeq: 12 },
    item.connection,
  )
  await tick()
  expect(
    item.turns.getSnapshot().entries.get(target.turnId)?.value?.status,
  ).toBe('interrupted')
  expect(item.view()?.action).toBeUndefined()
  expect(await browserInterrupts.read()).toEqual([])
})

test('历史未确认操作只核对原点击水位，拒绝倒退、同水位结算和被替换的尝试', async () => {
  pending({ ...original, throughSeq: 12 })
  const item = await mountThread()
  await item.check()
  expect(item.view()?.notice?.text).toContain('无法核对')
  item.readTurn.mockResolvedValue({
    ...active,
    status: 'cancelling',
    throughSeq: 12,
  })
  await item.check()
  expect(item.view()?.notice?.text).toContain('无法核对')
  expect(item.view()?.action).toBeUndefined()
  const late = Promise.withResolvers<ThreadTurnView>()
  item.readTurn.mockReturnValueOnce(late.promise)
  await item.check()
  pending(successor)
  late.resolve({
    ...active,
    status: 'cancelled',
    throughSeq: 13,
    completedAt: 180,
  })
  await tick()
  expect(await browserInterrupts.read()).toEqual([successor])
  expect(methods()).not.toContain(interrupt)
})
