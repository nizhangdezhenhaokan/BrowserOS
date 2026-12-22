import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

const session = new Map<string, unknown>()
const getItem = mock(async (key: string) => session.get(key))
const setItem = mock(async (key: string, value: unknown) => {
  session.set(key, value)
})
const removeItem = mock(async (key: string) => {
  session.delete(key)
})
mock.module('@wxt-dev/storage', () => ({
  storage: { getItem, setItem, removeItem },
}))

const {
  confirmPendingHarnessWorkspaceAdmission: confirm,
  dismissPendingHarnessWorkspaceAdmission: dismiss,
  readPendingHarnessWorkspaceAdmissions: read,
  rememberPendingHarnessWorkspaceAdmission: remember,
} = await import('./harness-workspace-pending-admission')
const { readRecentHarnessWorkspaceReceipt: recent } = await import(
  './harness-workspace-receipt'
)

const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)
const pendingKey = 'session:harness.workspace.pending-admission'
const binding = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
}
const original = {
  threadId: 'thread',
  clientRequestId: 'original',
  workspaceId: '9bb6f815-9b65-4116-af3d-79902d5cf74a',
  path: 'private/file.txt',
}
const next = {
  ...original,
  clientRequestId: 'next',
  workspaceId: '99484335-4a19-419d-9fb2-8ea7e4032d68',
}
const receipt = {
  threadId: original.threadId,
  turnId: 'turn',
  acceptedSeq: 2,
  status: 'created',
} as const

beforeEach(() => {
  // 两个页面的存储调用通过同一个锁排队。
  const locks = new Map<string, Promise<unknown>>()
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request(
          key: string,
          first: LockOptions | (() => Promise<unknown>),
          run?: () => Promise<unknown>,
        ) {
          const job = (locks.get(key) ?? Promise.resolve()).then(() => {
            if (typeof first === 'function') return first()
            first.signal?.throwIfAborted()
            return run?.()
          })
          locks.set(
            key,
            job.catch(() => undefined),
          )
          return job
        },
      },
    },
  })
})

afterEach(() => {
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  session.clear()
  getItem.mockClear()
  setItem.mockClear()
  removeItem.mockClear()
})

test('并行原请求独立保存，损坏项不会遮住有效项', async () => {
  await remember(binding, original)
  await remember(binding, next)
  expect(session.size).toBe(1)
  const entries = await read()
  expect(entries).toEqual([
    { ...binding, request: next, admissionOrder: 2 },
    { ...binding, request: original, admissionOrder: 1 },
  ])
  const key = setItem.mock.calls[0]?.[0]
  if (!key) throw new Error('缺少待核对存储键')
  expect(key).toStartWith('session:')
  for (const value of [
    { ...binding, request: { ...next, ticket: 'connection ticket' } },
    { ...binding, request: { ...next, workspaceId: 'bad workspace' } },
    { ...binding, request: next, connectionId: 'socket' },
    null,
  ]) {
    session.set(key, { entries: [value, ...entries, entries[0]] })
    expect(await read()).toEqual(entries)
  }
  session.set(key, { ...binding, request: original })
  expect(await read()).toEqual([
    { ...binding, request: original, admissionOrder: 0 },
  ])
  await remember(binding, next)
  expect((await read()).map(({ request }) => request)).toEqual([next, original])
})

test('确认回执存储失败时仍保留原待核对记录', async () => {
  await remember(binding, original)
  setItem.mockRejectedValueOnce(new Error('cannot save receipt'))
  await confirm(binding, original, receipt, 1)
  expect((await read()).map(({ request }) => request)).toEqual([original])
  expect(removeItem).not.toHaveBeenCalled()
})

test('正在写确认回执时，新页面保存的记录等原清理结束后写入', async () => {
  await remember(binding, original)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  setItem.mockImplementationOnce(async (key, value) => {
    entered.resolve()
    await release.promise
    session.set(key, value)
  })
  const promotion = confirm(binding, original, receipt, 1)
  await entered.promise
  const replacement = remember(binding, next)
  try {
    expect((await read()).map(({ request }) => request)).toEqual([original])
  } finally {
    release.resolve()
  }
  await Promise.all([promotion, replacement])
  expect((await read()).map(({ request }) => request)).toEqual([next])
  expect(await recent()).toEqual({
    ...binding,
    receipt,
    workspaceId: original.workspaceId,
  })
})

test('反序回执只清理对应原请求，最近的确认回执按登记顺序保留', async () => {
  await remember(binding, original)
  await remember(binding, next)
  const nextReceipt = { ...receipt, turnId: 'next turn' }
  await confirm(binding, next, nextReceipt, 2)
  expect((await read()).map(({ request }) => request)).toEqual([original])
  await confirm(binding, original, receipt, 1)
  expect(await read()).toEqual([])
  expect(await recent()).toEqual({
    ...binding,
    receipt: nextReceipt,
    workspaceId: next.workspaceId,
  })
})

test('同一请求键只登记一次，冲突输入保留原记录供核对', async () => {
  await remember(binding, original)
  await remember(binding, next)
  await remember(binding, original)
  await remember(binding, { ...original, path: 'different.txt' })
  expect((await read()).map(({ request }) => request)).toEqual([next, original])
  await confirm(binding, { ...original, path: 'different.txt' }, receipt, 1)
  expect(await recent()).toBeNull()
  await confirm(binding, original, receipt, 1)
  expect((await read()).map(({ request }) => request)).toEqual([next])
})

test('只按完整输入与身份清理，页面取消也保留原记录', async () => {
  await remember(binding, original)
  await confirm(binding, { ...original, path: 'different.txt' }, receipt, 1)
  await confirm(
    binding,
    { ...original, workspaceId: next.workspaceId },
    receipt,
    1,
  )
  await confirm({ ...binding, subjectId: 'another' }, original, receipt, 1)
  await confirm(binding, original, { ...receipt, threadId: 'another' }, 1)
  await confirm(binding, original, receipt, 1, AbortSignal.abort())
  expect((await read()).map(({ request }) => request)).toEqual([original])
  expect(removeItem).not.toHaveBeenCalled()
})

test('移除只删除完整匹配的登记，保留另一条和最近回执', async () => {
  const confirmed = { ...original, clientRequestId: 'confirmed' }
  await remember(binding, confirmed)
  await confirm(binding, confirmed, receipt, 1)
  const olderReceipt = await recent()
  await remember(binding, original)
  await remember(binding, next)
  const [other, selected] = await read()
  if (!other || !selected) throw new Error('缺少并行接纳记录')
  expect(await dismiss({ ...selected, subjectId: 'another' })).toBe(false)
  expect(
    await dismiss({
      ...selected,
      request: { ...original, path: 'different.txt' },
    }),
  ).toBe(false)
  expect(await dismiss(selected)).toBe(true)
  expect(await read()).toEqual([other])
  expect(await recent()).toEqual(olderReceipt)
})

test('移除序号最高的一条后，清空和重新登记不会复用其序号', async () => {
  await remember(binding, original)
  await remember(binding, next)
  const [removed] = await read()
  if (!removed) throw new Error('缺少待移除接纳记录')
  expect(await dismiss(removed)).toBe(true)
  await confirm(binding, original, receipt, 1)
  expect(await read()).toEqual([])
  // 空会话槽只保留计数，避免旧页命中后续同键登记。
  expect(session.get(pendingKey)).toEqual({
    entries: [],
    lastAdmissionOrder: 2,
  })
  expect(await remember(binding, next)).toBe(3)
  expect(await dismiss(removed)).toBe(false)
  await confirm(
    binding,
    next,
    { ...receipt, turnId: 'late' },
    removed.admissionOrder,
  )
  expect(await read()).toEqual([
    { ...binding, request: next, admissionOrder: 3 },
  ])
  expect((await recent())?.receipt).toEqual(receipt)
})

test('旧单条记录支持移除，写入失败时仍保留原入口', async () => {
  session.set(pendingKey, { ...binding, request: original })
  const [legacy] = await read()
  if (!legacy) throw new Error('缺少旧接纳记录')
  setItem.mockRejectedValueOnce(new Error('session quota'))
  expect(await dismiss(legacy)).toBeUndefined()
  expect(await read()).toEqual([legacy])
  expect(await dismiss(legacy)).toBe(true)
  expect(await remember(binding, original)).toBe(1)
  expect(await dismiss(legacy)).toBe(false)
  expect(await read()).toEqual([
    { ...binding, request: original, admissionOrder: 1 },
  ])
})

test('同一把锁内接纳结清先完成，迟到移除不能改写最近回执', async () => {
  await remember(binding, original)
  const [entry] = await read()
  if (!entry) throw new Error('缺少原登记')
  const results = await Promise.all([
    confirm(binding, original, receipt, 1),
    dismiss(entry, new AbortController().signal),
  ])
  expect(results).toEqual(['confirmed', false])
  expect(await read()).toEqual([])
  expect((await recent())?.receipt).toEqual(receipt)
})

test('同一把锁内移除先完成，迟到核对和重复移除不能发布回执或复用序号', async () => {
  await remember(binding, original)
  const [entry] = await read()
  if (!entry) throw new Error('缺少原登记')
  const results = await Promise.all([
    dismiss(entry, new AbortController().signal),
    confirm(binding, original, receipt, 1),
    dismiss(entry, new AbortController().signal),
    remember(binding, original),
  ])
  expect(results).toEqual([true, 'changed', false, 2])
  expect(await read()).toEqual([{ ...entry, admissionOrder: 2 }])
  expect(await recent()).toBeNull()
})

test('已持锁但仍在读原登记时页面退出，不提交移除写入', async () => {
  await remember(binding, original)
  const [entry] = await read()
  if (!entry) throw new Error('缺少原登记')
  const lifetime = new AbortController()
  const started = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<unknown>()
  getItem.mockImplementationOnce(() => {
    started.resolve()
    return snapshot.promise
  })
  const result = dismiss(entry, lifetime.signal)
  await started.promise
  lifetime.abort()
  snapshot.resolve(session.get(pendingKey))
  expect(await result).toBeUndefined()
  expect(await read()).toEqual([entry])
  expect(setItem).toHaveBeenCalledTimes(1)
  expect(removeItem).not.toHaveBeenCalled()
})
