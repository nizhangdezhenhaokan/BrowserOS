import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const key = 'session:harness.browser.approval-attempts'
const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const listeners = new Set<() => void>()
let stored: unknown
const getItem = mock(async (_: string) => stored)
const setItem = mock(async (name: string, value: unknown) => {
  expect(name).toBe(key)
  stored = structuredClone(value)
  for (const listener of listeners) listener()
})
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem,
    setItem,
    watch(name: string, listener: () => void) {
      expect(name).toBe(key)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))
const {
  reserveBrowserApprovalAttempt: reserve,
  clearBrowserApprovalAttempt: clear,
  watchBrowserApprovalAttempts: watch,
} = await import('./harness-browser-approval-attempt')

const binding = { hostEpoch: 'epoch', profileId: 'profile', subjectId: 'user' }
const ids = { threadId: 'thread', turnId: 'turn' }
const receipt = { ...ids, acceptedSeq: 4, status: 'created' } as const
const original = { ...binding, receipt }
const target = {
  ...ids,
  approvalId: 'approval',
  invocationId: 'invocation',
  decision: 'reject',
  reason: 'private',
}
const signal = new AbortController().signal

beforeEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: createTestSessionLocks((name) => expect(name).toBe(key)) },
  })
})
afterEach(() => {
  if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  stored = undefined
  mock.clearAllMocks()
  expect(listeners.size).toBe(0)
})

test('多页只登记一次，最小记录无决定、授予和说明，迟到清理不能删除新尝试', async () => {
  const [first, second] = await Promise.all([
    reserve(original, target, signal),
    reserve(original, target, signal),
  ])
  expect(first?.created).toBe(true)
  if (!first) throw new Error('缺少首次登记')
  expect(second).toEqual({ created: false, attempt: first.attempt })
  expect(stored).toEqual([
    {
      ...binding,
      ...ids,
      acceptedSeq: 4,
      approvalId: 'approval',
      invocationId: 'invocation',
      attemptId: first.attempt.attemptId,
    },
  ])
  expect(setItem).toHaveBeenCalledTimes(1)
  await clear(first.attempt)
  const next = await reserve(original, target, signal)
  expect(next?.created).toBe(true)
  await clear(first.attempt)
  expect(stored).toEqual([next?.attempt])
})

test('不同 Host 代、Profile、主体、原接纳和调用分别保存，不能跨目标清理', async () => {
  const all = [
    original,
    { ...original, hostEpoch: 'changed' },
    { ...original, profileId: 'other' },
    { ...original, subjectId: 'other' },
    { ...original, receipt: { ...receipt, acceptedSeq: 5 } },
  ]
  const entries = await Promise.all(
    all.map((saved) => reserve(saved, target, signal)),
  )
  entries.push(
    await reserve(original, { ...target, invocationId: 'other' }, signal),
  )
  expect(entries.every((item) => item?.created)).toBe(true)
  const first = entries[0]
  if (!first) throw new Error('缺少首次登记')
  await clear({ ...first.attempt, turnId: 'changed' })
  expect(stored).toHaveLength(6)
  await clear(first.attempt)
  expect(stored).toHaveLength(5)
  expect(
    await reserve(original, { ...target, threadId: 'other' }, signal),
  ).toBeUndefined()
})

test('恢复只读严格结构，重复、带决定和非法项不进入核对列表。读失败保留上次观测', async () => {
  const first = await reserve(original, target, signal)
  const attempt = first?.attempt
  stored = [
    undefined,
    { ...attempt, decision: 'approve_once' },
    { ...attempt, attemptId: 'invalid' },
    attempt,
    attempt,
  ]
  const render = mock(() => {})
  const sub = watch(render)
  try {
    await Bun.sleep(0)
    expect(render).toHaveBeenLastCalledWith([attempt])
    getItem.mockRejectedValueOnce(new Error('read failure'))
    await sub.refresh()
    expect(render).toHaveBeenCalledTimes(1)
    const pending = Promise.withResolvers<unknown>()
    getItem.mockImplementationOnce(() => pending.promise)
    const late = sub.refresh()
    stored = []
    await sub.refresh()
    pending.resolve([attempt])
    await late
    expect(render).toHaveBeenLastCalledWith([])
    expect(render).toHaveBeenCalledTimes(2)
  } finally {
    sub.unwatch()
  }
})

test('无法确认会话记录或登记已中止时不放行', async () => {
  getItem.mockRejectedValueOnce(new Error('unavailable'))
  expect(await reserve(original, target, signal)).toBeUndefined()
  expect(await reserve(original, target, AbortSignal.abort())).toBeUndefined()
  expect(setItem).not.toHaveBeenCalled()
  setItem.mockRejectedValueOnce(new Error('quota'))
  expect(await reserve(original, target, signal)).toBeUndefined()
  expect(stored).toBeUndefined()
})

test('切换执行或面板卸载时撤回排队登记，不等待另一页面的存储写入', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const prior = navigator.locks.request(key, async () => {
    entered.resolve()
    await release.promise
  })
  await entered.promise
  try {
    const controller = new AbortController()
    const pending = reserve(original, target, controller.signal)
    controller.abort()
    expect(
      await Promise.race([pending, Bun.sleep(1000).then(() => '仍在排队')]),
    ).toBeUndefined()
  } finally {
    release.resolve()
    await prior
  }
  expect(getItem).not.toHaveBeenCalled()
  expect(setItem).not.toHaveBeenCalled()
})
