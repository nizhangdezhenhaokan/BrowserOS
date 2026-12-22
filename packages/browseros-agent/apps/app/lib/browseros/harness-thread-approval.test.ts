import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import {
  createThreadTurns,
  ThreadDirectoryError,
  type ThreadTurnRead,
} from '@browseros/harness-client-ui/thread-history'
import type {
  ApprovalDecision,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const key = 'session:harness.browser.approval-attempts'
const proof = 'browser/turn/delegation/read'
const read = 'browser/turn/approval/read'
const respond = 'approval/respond'
const check = 'browser/turn/approval/receipt/read'
const stop = 'browser/turn/interrupt'
const identity = {
  profileId: 'profile',
  subjectId: 'principal',
  hostEpoch: 'epoch',
}
const ids = { threadId: 'thread', turnId: 'root' }
const target = { ...ids, approvalId: 'approval', invocationId: 'invocation' }
const saved = { ...identity, receipt: { ...ids, acceptedSeq: 3 } }
const attempt = {
  ...identity,
  ...target,
  acceptedSeq: 3,
  attemptId: crypto.randomUUID(),
}
const pending: PendingApproval = {
  ...target,
  profileId: identity.profileId,
  toolName: 'delegate_agent',
  requestedAt: 2,
  expiresAt: Date.now() + 60_000,
  policyRevision: 'p1',
  resourceScopeSummary: '原文档',
  reason: '读取网页',
  argumentsSummary: '一次委派',
  argumentsDigest: 'hash',
}
const running: ThreadTurnView = {
  ...saved.receipt,
  throughSeq: 8,
  status: 'running',
  createdAt: 1,
  startedAt: 2,
  completedAt: null,
}
const approval = {
  snapshot: {
    turn: {
      ...ids,
      acceptedSeq: 3,
      status: 'running',
      createdAt: 1,
      startedAt: 2,
      driver: 'native-loop',
      clientRequestId: 'original',
      completedAt: null,
      error: null,
    },
    throughSeq: 8,
  },
  pendingApproval: pending,
}
const evidence = {
  ...saved.receipt,
  throughSeq: 8,
  delegation: { approval: 'pending', status: 'prepared', child: null },
}
const decision = (choice: ApprovalDecision = 'approve_once') => ({
  ...target,
  status: 'recorded',
  decision: choice,
  decidedAt: 10,
  decidedSeq: 9,
})
const records = new Map<string, unknown>()
const listeners = new Map<string, Set<() => void>>()
function change(name: string, value?: unknown) {
  if (value === undefined) records.delete(name)
  else records.set(name, structuredClone(value))
  for (const listener of listeners.get(name) ?? []) listener()
}
const write = mock(async (name: string, value: unknown) => change(name, value))
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: async (name: string) => records.get(name),
    setItem: write,
    removeItem: async (name: string) => change(name),
    watch(name: string, listener: () => void) {
      const group = listeners.get(name) ?? new Set()
      group.add(listener)
      listeners.set(name, group)
      return () => group.delete(listener)
    },
  },
}))
const rpc = mock(
  async (
    method: string,
    params: unknown,
    { signal }: { signal: AbortSignal },
  ): Promise<unknown> => {
    signal.throwIfAborted()
    if (method === proof) return evidence
    if (method === read) return approval
    if (method === respond)
      return decision((params as { decision: ApprovalDecision }).decision)
    if (method === check) return { receipt: decision() }
    if (method === stop) return { ...ids, throughSeq: 11, status: 'cancelling' }
    throw Error(method)
  },
)
const connect = mock(() => {
  throw Error('不得另开连接')
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: () => ({ request: rpc, connect }),
}))
const { createBrowserOSHarnessClient } = await import('./harness-connection')
const { bindHarnessThreadInterrupt } = await import(
  './harness-thread-interrupt'
)
const tick = () => Bun.sleep(0)
const calls = (method: string) =>
  rpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params)
const releases = new Set<() => void>()
const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
beforeEach(() => {
  const locks = createTestSessionLocks()
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks },
  })
})
afterEach(async () => {
  for (const leave of releases) leave()
  releases.clear()
  await tick()
  expect(connect).not.toHaveBeenCalled()
  for (const group of listeners.values()) expect(group.size).toBe(0)
  if (original) Object.defineProperty(globalThis, 'navigator', original)
  else Reflect.deleteProperty(globalThis, 'navigator')
  records.clear()
  mock.clearAllMocks()
})

async function mount(history = false, initial = running, scope = identity) {
  const owner = new AbortController()
  const turns = createThreadTurns(() => {})
  const current = {
    thread: {
      threadId: ids.threadId,
      profileId: identity.profileId,
      driver: 'native-loop' as const,
      agentDefinitionId: 'orchestrator',
      title: '原根',
      archived: false,
      createdAt: 1,
      updatedAt: 2,
      origin: { type: 'root' as const },
    },
    throughSeq: initial.throughSeq,
    activeTurnId: initial.status === 'completed' ? null : initial.turnId,
  }
  const readTurn = mock<ThreadTurnRead>(async () => initial)
  const session = {
    signal: owner.signal,
    readTurn,
    bindInterrupt: bindHarnessThreadInterrupt(
      createBrowserOSHarnessClient(),
      scope,
      history ? ids.threadId : undefined,
    ),
  }
  const leave = () => {
    owner.abort()
    turns.disconnect()
  }
  releases.add(leave)
  const toggle = () => turns.toggle({ turnId: ids.turnId, throughSeq: 8 })
  turns.confirm(current, session)
  await tick()
  toggle()
  await tick()
  const control = () => turns.getSnapshot().approval
  const view = () => control()?.getSnapshot()
  return {
    turns,
    owner,
    readTurn,
    current,
    session,
    leave,
    toggle,
    control,
    view,
    async refresh() {
      turns.refresh(ids.turnId)
      await tick()
    },
    answer(choice: ApprovalDecision = 'approve_once') {
      const prompt = view()?.prompt
      if (!prompt) throw Error('缺少待审批')
      control()?.answer(prompt, choice)
      control()?.answer(prompt, choice)
    },
    async verify() {
      const item = view()?.checks[0]
      if (!item) throw Error('缺少核对入口')
      control()?.verify(item)
      control()?.verify(item)
      await tick()
    },
    cancel() {
      const interrupt = turns.getSnapshot().interrupt
      const action = interrupt?.getSnapshot().action
      if (!action) throw Error('缺少停止')
      interrupt?.interrupt(action)
    },
  }
}

test.each(['approve_once', 'reject'] as const)(
  '原会话借用观察连接，%s 只写一次，回执不能代替执行终态',
  async (choice) => {
    const p = await mount(choice === 'reject')
    expect(p.view()?.prompt?.resourceScopeSummary).toBe('原文档')
    expect(calls(proof)).toEqual([saved.receipt])
    expect(calls(read)).toEqual([ids])
    p.answer(choice)
    await tick()
    expect(calls(read)).toEqual([ids, ids])
    expect(calls(respond)).toEqual([{ ...target, decision: choice }])
    expect(p.view()?.notice?.text).toContain('审批记录序号 9')
    expect(p.view()?.prompt).toBeUndefined()
    expect(records.get(key)).toEqual([])
    expect(p.turns.getSnapshot().entries.get(ids.turnId)?.value?.status).toBe(
      'running',
    )
    expect(p.readTurn).toHaveBeenCalledTimes(2)
    await p.refresh()
    expect(p.view()?.prompt).toBeUndefined()
    expect(calls(respond)).toHaveLength(1)
  },
)

test('目录与历史同时提交相反决定，跨面板只登记原目标，另一页的旧操作不能补答', async () => {
  const a = await mount()
  const b = await mount(true)
  const gate = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(gate.promise)
  a.answer()
  b.answer('reject')
  await tick()
  const prompt = b.view()
  expect(prompt?.prompt).toBeUndefined()
  expect(prompt?.checks).toHaveLength(1)
  expect(records.get(key)).toEqual([
    { ...attempt, attemptId: expect.any(String) },
  ])
  expect(calls(respond)).toHaveLength(0)
  gate.resolve(approval)
  await tick()
  expect(calls(respond)).toEqual([{ ...target, decision: 'approve_once' }])
  expect(b.view()?.checks).toHaveLength(0)
  expect(b.view()?.prompt).toBeUndefined()
  expect(records.get(key)).toEqual([])
})

test('原答复已送出但回执丢失，重挂只核对四字段。空回执保留，实际决定可在终态后恢复', async () => {
  const a = await mount()
  rpc
    .mockResolvedValueOnce(approval)
    .mockRejectedValueOnce(Error('disconnected'))
  a.answer()
  await tick()
  expect(a.view()?.notice?.text).toContain('未确认')
  expect(a.view()?.checks).toHaveLength(1)
  await a.refresh()
  expect(a.view()?.prompt).toBeUndefined()
  a.leave()
  const b = await mount(true)
  expect(b.view()?.prompt).toBeUndefined()
  rpc.mockResolvedValueOnce({ receipt: null })
  await b.verify()
  expect(b.view()?.checks).toHaveLength(1)
  b.leave()
  const terminal = await mount(true, {
    ...running,
    throughSeq: 14,
    status: 'completed',
    completedAt: 111,
  })
  expect(terminal.view()?.prompt).toBeUndefined()
  rpc.mockResolvedValueOnce({ receipt: decision('reject') })
  await terminal.verify()
  expect(terminal.view()?.notice?.text).toContain('已记录拒绝')
  expect(calls(check)).toEqual([target, target])
  expect(calls(respond)).toHaveLength(1)
  expect(records.get(key)).toEqual([])
})

test.each([
  'profileId',
  'subjectId',
  'hostEpoch',
  'acceptedSeq',
  'threadId',
  'turnId',
] as const)('不展示另一原接纳的核对记录 %s', async (field) => {
  change(key, [
    { ...attempt, [field]: field === 'acceptedSeq' ? 4 : 'different' },
  ])
  const p = await mount()
  expect(p.view()?.checks).toHaveLength(0)
  expect(p.view()?.prompt).toBeDefined()
  expect(calls(respond)).toHaveLength(0)
})

test.each([
  { acceptedSeq: 4 },
  { threadId: 'another' },
  { turnId: 'next' },
  { startedAt: 6 },
  { createdAt: 0 },
])('审批快照归属或时间不匹配 %j，停止仍可用', async (patch) => {
  rpc.mockResolvedValueOnce(evidence).mockResolvedValueOnce({
    ...approval,
    snapshot: {
      ...approval.snapshot,
      turn: { ...approval.snapshot.turn, ...patch },
    },
  })
  const a = await mount()
  expect(a.view()?.prompt).toBeUndefined()
  expect(a.turns.getSnapshot().interrupt?.getSnapshot().action).toBeDefined()
  expect(calls(respond)).toHaveLength(0)
})

test('历史审批不能越过过期、撤权、低水位或委派证据缺失，刷新不答复', async () => {
  const a = await mount()
  const stale = a.view()?.prompt
  if (!stale) throw Error()
  for (const reply of [
    { ...approval, pendingApproval: null },
    { ...approval, pendingApproval: { ...pending, expiresAt: Date.now() - 1 } },
    { ...approval, snapshot: { ...approval.snapshot, throughSeq: 7 } },
  ]) {
    rpc.mockResolvedValueOnce(reply)
    await a.refresh()
    expect(a.view()?.prompt).toBeUndefined()
    a.control()?.answer(stale, 'approve_once')
  }
  rpc.mockRejectedValueOnce(Error('审批授权拒绝'))
  await a.refresh()
  expect(a.view()?.prompt).toBeUndefined()
  expect(a.turns.getSnapshot().interrupt?.getSnapshot().action).toBeDefined()
  a.leave()
  rpc.mockResolvedValueOnce({ ...evidence, delegation: null })
  const b = await mount(true)
  expect(b.view()?.prompt).toBeUndefined()
  expect(calls(respond)).toHaveLength(0)
})

test('同页停止使等待原审批预检的答复失效，只有原停止可发送', async () => {
  const p = await mount(true)
  const gate = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(gate.promise)
  p.answer()
  await tick()
  p.cancel()
  await tick()
  gate.resolve(approval)
  await tick()
  expect(calls(stop)).toEqual([saved.receipt])
  expect(calls(respond)).toHaveLength(0)
  expect(records.get(key)).toEqual([])
})

test('活动槽替换时旧预检和旧答复按钮失效，后继执行不接收原操作', async () => {
  const p = await mount()
  const gate = Promise.withResolvers<unknown>()
  const old = p.view()?.prompt
  if (!old) throw Error()
  rpc.mockReturnValueOnce(gate.promise)
  p.answer('reject')
  await tick()
  p.readTurn.mockImplementation(async ({ turnId }) =>
    turnId === ids.turnId
      ? { ...running, status: 'completed', completedAt: 18, throughSeq: 20 }
      : { ...running, turnId, throughSeq: 20, acceptedSeq: 16 },
  )
  p.turns.confirm(
    { ...p.current, throughSeq: 20, activeTurnId: 'next' },
    p.session,
  )
  await tick()
  gate.resolve(approval)
  await tick()
  p.control()?.answer(old, 'approve_once')
  await tick()
  expect(calls(respond)).toHaveLength(0)
  expect(p.turns.getSnapshot().entries.get('next')?.value?.status).toBe(
    'running',
  )
  expect(records.get(key)).toEqual([])
})

test('在途审批详情晚于收起、重开或状态授权失效时不得重新挂载', async () => {
  const gate = Promise.withResolvers<unknown>()
  rpc.mockResolvedValueOnce(evidence).mockReturnValueOnce(gate.promise)
  const p = await mount()
  p.toggle()
  gate.resolve(approval)
  await tick()
  expect(p.control()).toBeUndefined()
  p.toggle()
  await tick()
  const old = p.view()?.prompt
  if (!old) throw Error()
  const source = p.control()
  p.readTurn.mockRejectedValueOnce(new ThreadDirectoryError('denied', 'turn'))
  await p.refresh()
  source?.answer(old, 'reject')
  expect(p.control()).toBeUndefined()
  expect(calls(respond)).toHaveLength(0)
})

test('核对期间同一审批改为另一条尝试，迟到回执只核销原登记，保留新核对入口', async () => {
  change(key, [attempt])
  const a = await mount(true)
  const waiting = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(waiting.promise)
  await a.verify()
  const next = { ...attempt, attemptId: crypto.randomUUID() }
  change(key, [next])
  await tick()
  waiting.resolve({ receipt: decision() })
  await tick()
  expect(records.get(key)).toEqual([next])
  expect(a.view()?.busy).toBe(false)
  expect(a.view()?.checks).toHaveLength(1)
  expect(a.view()?.notice).toBeUndefined()
  expect(a.readTurn).toHaveBeenCalledTimes(1)
  await a.verify()
  expect(records.get(key)).toEqual([])
  expect(a.view()?.notice?.text).toContain('审批记录序号 9')
  expect(calls(check)).toEqual([target, target])
  expect(calls(respond)).toEqual([])
})

test('答复已发出后关闭原会话，迟到响应不进入重挂面板，也不能清理后来登记的同目标尝试', async () => {
  const a = await mount()
  const waiting = Promise.withResolvers<unknown>()
  rpc.mockResolvedValueOnce(approval).mockReturnValueOnce(waiting.promise)
  a.answer()
  await tick()
  expect(calls(respond)).toHaveLength(1)
  a.leave()
  change(key, [attempt])
  const b = await mount(true)
  waiting.resolve(decision())
  await tick()
  expect(records.get(key)).toEqual([attempt])
  expect(b.view()?.checks).toHaveLength(1)
  expect(b.view()?.notice).toBeUndefined()
  expect(b.view()?.prompt).toBeUndefined()
  expect(calls(check)).toHaveLength(0)
  expect(calls(respond)).toHaveLength(1)
})

test('同页答复等待中登记被另一尝试替换，旧回调不覆盖新入口', async () => {
  const a = await mount()
  const waiting = Promise.withResolvers<unknown>()
  rpc.mockResolvedValueOnce(approval).mockReturnValueOnce(waiting.promise)
  a.answer()
  await tick()
  expect(calls(respond)).toHaveLength(1)
  change(key, [attempt])
  await tick()
  waiting.resolve(decision())
  await tick()
  expect(records.get(key)).toEqual([attempt])
  expect(a.view()?.checks).toHaveLength(1)
  expect(a.view()?.notice).toBeUndefined()
  expect(a.view()?.busy).toBe(false)
  expect(a.readTurn).toHaveBeenCalledTimes(1)
  expect(calls(respond)).toHaveLength(1)
})

test('明确答复已送达时又停止，迟到的批准凭据只归原审批，不改变实际取消终态', async () => {
  const page = await mount(true)
  const peer = await mount()
  const held = Promise.withResolvers<unknown>()
  rpc.mockResolvedValueOnce(approval).mockReturnValueOnce(held.promise)
  page.answer()
  await tick()
  expect(calls(respond)).toHaveLength(1)
  expect(peer.view()?.checks).toHaveLength(1)
  peer.cancel()
  await tick()
  expect(calls(stop)).toEqual([saved.receipt])
  const terminal = {
    ...running,
    status: 'cancelled' as const,
    completedAt: 16,
    throughSeq: 14,
  }
  page.readTurn.mockResolvedValue(terminal)
  page.turns.confirm(
    { ...page.current, activeTurnId: null, throughSeq: 14 },
    page.session,
  )
  await tick()
  held.resolve(decision())
  await tick()
  expect(page.view()?.notice?.text).toContain('审批记录序号 9')
  expect(page.view()?.prompt).toBeUndefined()
  expect(page.turns.getSnapshot().entries.get(ids.turnId)?.value).toEqual(
    terminal,
  )
  expect(
    page.turns.getSnapshot().interrupt?.getSnapshot().action,
  ).toBeUndefined()
  expect(calls(respond)).toHaveLength(1)
  expect(calls(stop)).toHaveLength(1)
})

test('设置与进度共用的原答复先登记，历史只能核对，回执确认不重发任何决定', async () => {
  const { respondToBrowserApproval } = await import(
    './harness-browser-approval'
  )
  const { browserRootControl } = await import('./harness-browser-turn')
  const page = await mount(true)
  const gate = Promise.withResolvers<unknown>()
  const prompt = page.view()?.prompt
  if (!prompt) throw Error('缺少审批')
  rpc.mockResolvedValueOnce(approval).mockReturnValueOnce(gate.promise)
  const controller = new AbortController()
  const setting = respondToBrowserApproval(
    saved,
    pending,
    8,
    'reject',
    controller.signal,
    {
      borrow: async (target, signal, send) => {
        expect(target).toBe(saved)
        return send(browserRootControl(createBrowserOSHarnessClient()), signal)
      },
    },
  )
  await tick()
  expect(page.view()?.prompt).toBeUndefined()
  expect(page.view()?.checks).toHaveLength(1)
  page.control()?.answer(prompt, 'approve_once')
  gate.reject(Error('丢失设置页回执'))
  expect((await setting).status).toBe('unconfirmed')
  rpc.mockResolvedValueOnce({ receipt: decision('reject') })
  await page.verify()
  expect(page.view()?.notice?.text).toContain('已记录拒绝')
  expect(calls(respond)).toEqual([{ ...target, decision: 'reject' }])
  expect(calls(check)).toEqual([target])
  expect(records.get(key)).toEqual([])
})

test.each(['missing', 'failed'] as const)(
  '另一页已核销尝试时，原核对的迟到 %s 不再显示待核对提示',
  async (outcome) => {
    change(key, [attempt])
    const a = await mount()
    const b = await mount(true)
    const gate = Promise.withResolvers<unknown>()
    rpc.mockReturnValueOnce(gate.promise)
    await a.verify()
    await b.verify()
    expect(records.get(key)).toEqual([])
    expect(b.view()?.notice?.text).toContain('审批记录序号 9')
    if (outcome === 'failed') gate.reject(Error('迟到失败'))
    else gate.resolve({ receipt: null })
    await tick()
    expect(a.view()?.busy).toBe(false)
    expect(a.view()?.checks).toHaveLength(0)
    expect(a.view()?.notice).toBeUndefined()
    expect(calls(check)).toEqual([target, target])
    expect(calls(respond)).toEqual([])
  },
)

test('停止尚未登记时撤下旧审批，手动刷新可重新查证同水位的原审批', async () => {
  const page = await mount(true)
  const previous = page.view()?.prompt
  if (!previous) throw Error('缺少审批')
  write.mockRejectedValueOnce(Error('会话存储暂时不可用'))
  page.cancel()
  await tick()
  expect(calls(stop)).toEqual([])
  expect(page.view()?.prompt).toBeUndefined()
  expect(
    page.turns.getSnapshot().interrupt?.getSnapshot().notice?.text,
  ).toContain('未能登记')
  await page.refresh()
  expect(page.view()?.prompt?.reason).toBe(pending.reason)
  expect(page.view()?.prompt).not.toBe(previous)
  page.control()?.answer(previous, 'reject')
  await tick()
  expect(calls(respond)).toEqual([])
})
