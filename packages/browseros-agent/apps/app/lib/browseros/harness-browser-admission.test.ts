import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import type { BrowserAdmissionChecks } from '@browseros/harness-client-ui/browser-progress'
import type { PendingBrowserAdmission } from './harness-browser-pending-admission'

const pendingKey = 'session:harness.browser.pending-admission'
const binding = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
}
const request = {
  threadId: 'thread',
  clientRequestId: 'original',
  browserGrantFingerprint: 'a'.repeat(64),
}
const entry = { ...binding, request, admissionOrder: 1 }
const receipt = {
  threadId: request.threadId,
  turnId: 'turn',
  status: 'created' as const,
  acceptedSeq: 2,
}
const turn = {
  ...receipt,
  clientRequestId: request.clientRequestId,
  status: 'running',
  driver: 'native-loop',
}
const view = { snapshot: { turn, throughSeq: 3 }, pendingApproval: null }
const admission = 'browser/turn/admission'
const approval = 'browser/turn/approval/read'
const session = new Map<string, unknown>()
const listeners = new Set<() => void>()
function update(...entries: PendingBrowserAdmission[]) {
  session.set(pendingKey, { entries })
  for (const refresh of listeners) refresh()
}
const getItem = mock(async (key: string) => session.get(key))
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem,
    setItem: async (key: string, value: unknown) => {
      session.set(key, value)
      if (key === pendingKey) for (const refresh of listeners) refresh()
    },
    removeItem: async (key: string) => {
      session.delete(key)
      if (key === pendingKey) for (const refresh of listeners) refresh()
    },
    watch: (key: string, notify: () => void) => {
      expect(key).toBe(pendingKey)
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  },
}))

const connection = {
  hostEpoch: binding.hostEpoch,
  session: { ...binding, connectionId: 'renewed' },
}
const connect = mock(async () => connection)
const close = mock(() => {})
const rpc = mock(
  async (
    method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => {
    if (method === admission) return { receipt }
    if (method === approval) return view
    throw new Error('意外请求')
  },
)
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: () => ({ connect, close, request: rpc }),
}))
const { checkBrowserAdmission, watchBrowserAdmissionChecks } = await import(
  './harness-browser-admission'
)
const { readRecentHarnessBrowserReceipt: recent } = await import(
  './harness-browser-receipt'
)
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)
const accepted = mock(() => {})
const cleared = mock(() => {})
let state: BrowserAdmissionChecks
let stop: (() => void) | undefined
const methods = () => rpc.mock.calls.map(([method]) => method)
const check = (item = entry) =>
  checkBrowserAdmission(item, new AbortController().signal)
function gate() {
  if (!state.confirmation) throw new Error('缺少移除确认')
  return state.confirmation
}
function acknowledge(index = 0) {
  state.actions[index].requestDismiss?.()
  gate().acknowledge(true)
  return gate()
}
function mount(local?: PendingBrowserAdmission) {
  stop?.()
  stop = watchBrowserAdmissionChecks(
    local,
    (value) => {
      state = value
    },
    accepted,
    cleared,
  )
}
async function flush() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}
beforeEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: (_key: string, _options: LockOptions, work: () => unknown) =>
          work(),
      },
    },
  })
  update(entry)
})
afterEach(() => {
  stop?.()
  stop = undefined
  expect(listeners.size).toBe(0)
  expect(close).toHaveBeenCalledTimes(connect.mock.calls.length)
  expect(methods().every((m) => m === admission || m === approval)).toBe(true)
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  session.clear()
  for (const fn of [getItem, connect, close, rpc, accepted, cleared])
    fn.mockClear()
})

test('凭原身份换票，一条短连接核对原接纳和根快照，发布最近回执', async () => {
  const result = await check()
  expect(result).toMatchObject({
    status: 'accepted',
    ...binding,
    receipt,
    ...view,
  })
  expect(connect).toHaveBeenCalledTimes(1)
  expect(
    rpc.mock.calls.map(([method, params]) => ({ method, params })),
  ).toEqual([
    {
      method: admission,
      params: {
        ...request,
        input: [{ type: 'text', text: '请根据当前页面的快照总结内容' }],
      },
    },
    {
      method: approval,
      params: { threadId: receipt.threadId, turnId: receipt.turnId },
    },
  ])
  expect(session.has(pendingKey)).toBe(false)
  expect(await recent()).toEqual({ ...binding, receipt })
})

test.each(['hostEpoch', 'profileId', 'subjectId'] as const)(
  '换票后 %s 不同，拒绝业务查询且不清原登记',
  async (field) => {
    connect.mockResolvedValueOnce(
      field === 'hostEpoch'
        ? { ...connection, hostEpoch: 'other' }
        : {
            ...connection,
            session: { ...connection.session, [field]: 'other' },
          },
    )
    await expect(check()).rejects.toThrow()
    expect(methods()).toEqual([])
    expect(session.get(pendingKey)).toEqual({ entries: [entry] })
  },
)

test.each([
  'threadId',
  'turnId',
  'acceptedSeq',
  'clientRequestId',
  'driver',
] as const)('错误的原任务快照 %s 不能发布或清除原登记', async (field) => {
  rpc.mockResolvedValueOnce({ receipt }).mockResolvedValueOnce({
    ...view,
    snapshot: {
      ...view.snapshot,
      turn: { ...turn, [field]: field === 'acceptedSeq' ? 3 : 'other' },
    },
  })
  await expect(check()).rejects.toThrow()
  expect(methods()).toEqual([admission, approval])
  expect(await recent()).toBeNull()
  expect(session.get(pendingKey)).toEqual({ entries: [entry] })
})

test('错误 Thread 的回执不能触发审批读取，断线及暂未接纳均可手动再查', async () => {
  rpc
    .mockResolvedValueOnce({ receipt: { ...receipt, threadId: 'other' } })
    .mockRejectedValueOnce(new Error('断线'))
    .mockResolvedValueOnce({ receipt: null })
  await expect(check()).rejects.toThrow()
  await expect(check()).rejects.toThrow()
  expect(await check()).toEqual({ status: 'missing' })
  expect(await recent()).toBeNull()
  expect(session.get(pendingKey)).toEqual({ entries: [entry] })
  expect((await check()).status).toBe('accepted')
  expect(methods()).toEqual([
    admission,
    admission,
    admission,
    admission,
    approval,
  ])
})

test('无会话登记时仅凭原页面内存核对，不替换全局最近任务', async () => {
  session.clear()
  expect((await check({ ...entry, admissionOrder: 0 })).status).toBe('accepted')
  expect(methods()).toEqual([admission, approval])
  expect(session.size).toBe(0)
})

test('跨页换代后旧按钮不取票，待核对项变更时迟到的查询不能结清替代记录', async () => {
  const replaced = { ...entry, admissionOrder: 2 }
  update(replaced)
  expect(await check()).toEqual({ status: 'changed' })
  expect(connect).not.toHaveBeenCalled()
  update(entry)
  rpc.mockImplementationOnce(async () => {
    update(replaced)
    return { receipt }
  })
  expect(await check()).toEqual({ status: 'changed' })
  expect(await recent()).toBeNull()
  expect(session.get(pendingKey)).toEqual({ entries: [replaced] })
})

test('重挂筛选本代同主体请求，发现阶段零业务 RPC，连点只核对一次', async () => {
  update(
    entry,
    { ...entry, subjectId: 'foreign', admissionOrder: 2 },
    { ...entry, hostEpoch: 'old', admissionOrder: 3 },
  )
  mount()
  await flush()
  expect(state.actions).toHaveLength(1)
  expect(methods()).toEqual([])
  const old = state.actions[0]
  mount()
  old.check()
  await flush()
  expect(methods()).toEqual([])
  const current = state.actions[0]
  current.check()
  current.check()
  await flush()
  expect(accepted).toHaveBeenCalledTimes(1)
  expect(cleared).not.toHaveBeenCalled()
  expect(methods()).toEqual([admission, approval])
  expect((await recent())?.receipt).toEqual(receipt)
  expect(listeners.size).toBe(0)
})

test('本页收到其他页面精确结清后只清自身，存储读取错误不作结清', async () => {
  getItem.mockRejectedValueOnce(new Error('storage'))
  mount(entry)
  await flush()
  expect(cleared).not.toHaveBeenCalled()
  const action = state.actions[0]
  update({ ...entry, subjectId: 'other' })
  await flush()
  expect(cleared).toHaveBeenCalledTimes(1)
  action.check()
  expect(connect).not.toHaveBeenCalled()
  expect(methods()).toEqual([])
})

test('重挂读取失败可手动重读，多个待核对项按原顺序列出且只结清选中项', async () => {
  const next = {
    ...entry,
    admissionOrder: 2,
    request: {
      ...request,
      threadId: 'another-thread',
      clientRequestId: 'other',
    },
  }
  update(entry, next)
  getItem.mockRejectedValueOnce(new Error('storage'))
  mount()
  await flush()
  expect(connect).not.toHaveBeenCalled()
  const retry = state.actions[0]
  expect(retry.label).toBe('重新读取')
  retry.check()
  retry.check()
  await flush()
  expect(connect).toHaveBeenCalledTimes(1)
  expect(methods()).toEqual([])
  expect(state.actions.map(({ label }) => label)).toEqual([
    '核对网页摘要 #2',
    '核对网页摘要 #1',
  ])
  const [newer, older] = state.actions
  older.check()
  await flush()
  expect(accepted).toHaveBeenCalledTimes(1)
  expect(session.get(pendingKey)).toEqual({ entries: [next] })
  newer.check()
  await flush()
  expect(methods()).toEqual([admission, approval])
})

test('迟到的候选握手不能覆盖新的空列表，失败可手动重新连接', async () => {
  const first = Promise.withResolvers<typeof connection>()
  connect.mockImplementationOnce(() => first.promise)
  mount()
  await flush()
  update()
  await flush()
  first.resolve(connection)
  await flush()
  expect(state.actions).toHaveLength(0)
  connect.mockRejectedValueOnce(new Error('offline'))
  update(entry)
  await flush()
  expect(state.actions[0]?.label).toBe('重新连接')
  expect(state.actions[0]?.requestDismiss).toBeUndefined()
  state.actions[0].check()
  await flush()
  expect(state.actions[0]?.label).toBe('核对原回执')
  expect(methods()).toEqual([])
})

test('原页面仅允许本次勾选的记录移除，取消、旧确认和重复点击均无副作用', async () => {
  mount(entry)
  await flush()
  const row = state.actions[0]
  row.requestDismiss?.()
  expect(gate().acknowledged).toBe(false)
  gate().confirm()
  row.check()
  gate().acknowledge(true)
  const cancelled = gate()
  cancelled.cancel()
  expect(state.confirmation).toBeUndefined()
  row.requestDismiss?.()
  cancelled.confirm()
  expect(gate().acknowledged).toBe(false)
  expect(session.get(pendingKey)).toEqual({ entries: [entry] })
  gate().acknowledge(true)
  const confirmed = gate()
  confirmed.confirm()
  expect(state.busy).toBe(true)
  confirmed.confirm()
  row.check()
  await flush()
  expect(session.has(pendingKey)).toBe(false)
  expect(cleared).toHaveBeenCalledTimes(1)
  expect(accepted).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(methods()).toEqual([])
  expect(listeners.size).toBe(0)
})

test('本页内存登记只解除本页等待，不触碰另一页面的同键登记', async () => {
  mount({ ...entry, admissionOrder: 0 })
  await flush()
  getItem.mockClear()
  const selected = acknowledge()
  expect(selected.key).toBe('0')
  selected.confirm()
  await flush()
  expect(cleared).toHaveBeenCalledTimes(1)
  expect(session.get(pendingKey)).toEqual({ entries: [entry] })
  expect(getItem).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
})

test('读取失败保留原行，重试仍需确认，收起或重挂使旧确认失效', async () => {
  mount(entry)
  await flush()
  const old = acknowledge()
  mount(entry)
  await flush()
  old.confirm()
  expect(state.confirmation).toBeUndefined()
  getItem.mockRejectedValueOnce(new Error('storage'))
  acknowledge().confirm()
  await flush()
  expect(state.notice).toContain('无法移除')
  expect(state.busy).toBe(false)
  expect(state.confirmation).toBeUndefined()
  expect(cleared).not.toHaveBeenCalled()
  expect(session.get(pendingKey)).toEqual({ entries: [entry] })
  acknowledge().confirm()
  await flush()
  expect(cleared).toHaveBeenCalledTimes(1)
  expect(methods()).toEqual([])
})

test('多条候选只移除所选记录，另一页与重挂同步，不影响其他主体和最近任务', async () => {
  const other = {
    ...entry,
    admissionOrder: 2,
    request: { ...request, threadId: 'other' },
  }
  const foreign = { ...entry, admissionOrder: 3, subjectId: 'another' }
  update(foreign, other, entry)
  const peer = mock(() => {})
  const dispose = watchBrowserAdmissionChecks(entry, () => {}, accepted, peer)
  try {
    mount()
    await flush()
    expect(state.actions.map((action) => action.key)).toEqual(['2', '1'])
    const selected = acknowledge(1)
    expect(selected.key).toBe('1')
    selected.confirm()
    await flush()
    expect(peer).toHaveBeenCalledTimes(1)
    expect(session.get(pendingKey)).toEqual({ entries: [foreign, other] })
    expect(state.actions.map((action) => action.key)).toEqual(['2'])
    mount()
    await flush()
    selected.confirm()
    expect(state.actions.map((action) => action.key)).toEqual(['2'])
    expect(methods()).toEqual([])
    expect(await recent()).toBeNull()
  } finally {
    dispose()
  }
})

test('列表换代撤下待确认项，同序号换指纹后旧确认不能误删', async () => {
  mount()
  await flush()
  const old = acknowledge()
  const replacement = {
    ...entry,
    request: { ...request, browserGrantFingerprint: 'b'.repeat(64) },
  }
  update(replacement)
  await flush()
  expect(state.confirmation).toBeUndefined()
  old.confirm()
  await flush()
  expect(session.get(pendingKey)).toEqual({ entries: [replacement] })
  expect(cleared).not.toHaveBeenCalled()
  expect(methods()).toEqual([])
})

test.each([admission, approval])(
  '另一页在 %s 期间移除，关闭原读连接并丢弃迟到结果',
  async (method) => {
    const reply = Promise.withResolvers<unknown>()
    if (method === approval) rpc.mockResolvedValueOnce({ receipt })
    rpc.mockImplementationOnce(() => reply.promise)
    mount(entry)
    const action = state.actions[0]
    action.check()
    action.requestDismiss?.()
    await flush()
    expect(state.confirmation).toBeUndefined()
    expect(state.busy).toBe(true)
    const peer = mock(() => {})
    let controls: BrowserAdmissionChecks | undefined
    const dispose = watchBrowserAdmissionChecks(
      undefined,
      (value) => {
        controls = value
      },
      accepted,
      peer,
    )
    try {
      await flush()
      controls?.actions[0]?.requestDismiss?.()
      controls?.confirmation?.acknowledge(true)
      controls?.confirmation?.confirm()
      await flush()
      expect(peer).toHaveBeenCalledTimes(1)
      expect(rpc.mock.calls.at(-1)?.[2].signal.aborted).toBe(true)
      expect(close).toHaveBeenCalledTimes(connect.mock.calls.length)
      reply.resolve(method === admission ? { receipt } : view)
      await flush()
      expect(cleared).toHaveBeenCalledTimes(1)
      expect(methods()).toEqual(
        method === admission ? [admission] : [admission, approval],
      )
      expect(accepted).not.toHaveBeenCalled()
      expect(session.has(pendingKey)).toBe(false)
      expect(await recent()).toBeNull()
    } finally {
      dispose()
    }
  },
)

test.each([admission, approval])(
  '在 %s 返回前卸载释放短连接和监听，原记录留待下次核对',
  async (method) => {
    const entered = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<unknown>()
    if (method === approval) rpc.mockResolvedValueOnce({ receipt })
    rpc.mockImplementationOnce(() => {
      entered.resolve()
      return reply.promise
    })
    mount(entry)
    state.actions[0].check()
    await entered.promise
    stop?.()
    expect(close).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(0)
    reply.resolve(method === admission ? { receipt } : view)
    await flush()
    expect(methods()).toEqual(
      method === admission ? [admission] : [admission, approval],
    )
    expect(accepted).not.toHaveBeenCalled()
    expect(session.get(pendingKey)).toEqual({ entries: [entry] })
    expect(await recent()).toBeNull()
  },
)

test('提纲核对只还原固定原文及原选项，错代操作在握手前拒绝', async () => {
  const extraction = {
    purpose: 'page_outline',
    version: '1',
    schemaVersion: 1,
    pluginId: 'browseros.page-outline',
    generation: crypto.randomUUID(),
    configRevision: '7'.repeat(64),
  } as const
  const selected = { ...entry, request: { ...request, extraction } }
  update(selected)
  const signal = new AbortController().signal
  expect(await checkBrowserAdmission({ ...selected, request }, signal)).toEqual(
    { status: 'changed' },
  )
  expect(connect).not.toHaveBeenCalled()
  expect(await checkBrowserAdmission(selected, signal)).toMatchObject({
    status: 'accepted',
    purpose: 'page_outline',
    receipt,
  })
  expect(methods()).toEqual([admission, approval])
  expect(rpc.mock.calls[0]?.[1]).toMatchObject({
    ...request,
    extraction,
    input: [{ type: 'text', text: expect.stringContaining('标题和提纲候选') }],
  })
  expect(session.get('session:harness.browser.recent-receipt')).toEqual({
    ...binding,
    receipt,
    admissionOrder: 1,
    purpose: 'page_outline',
  })
})
