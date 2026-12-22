import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

const session = new Map<string, unknown>()
const getItem = mock(async (key: string) => session.get(key))
const setItem = mock(async (key: string, value: unknown) => {
  session.set(key, value)
})
mock.module('@wxt-dev/storage', () => ({ storage: { getItem, setItem } }))

const {
  readRecentHarnessBrowserReceipt: read,
  rememberHarnessBrowserReceipt: remember,
  reserveBrowserAdmissionOrder: reserve,
} = await import('./harness-browser-receipt')
const { captureHarnessReceiptBinding } = await import(
  './harness-session-receipt'
)

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const key = 'session:harness.browser.recent-receipt'
const binding = captureHarnessReceiptBinding({
  hostEpoch: 'host',
  session: {
    profileId: 'profile',
    subjectId: 'subject',
    connectionId: 'unused',
  },
})
const receipt = {
  threadId: 'thread',
  turnId: 'turn',
  status: 'created',
  acceptedSeq: 8,
} as const
const second = {
  ...receipt,
  threadId: 'new-thread',
  turnId: 'new-turn',
  acceptedSeq: 2,
}

beforeEach(() => {
  let pending: Promise<unknown> = Promise.resolve()
  const locks = {
    request(name: string, update: () => Promise<unknown>) {
      if (name !== key) throw new Error('错误的会话锁')
      const result = pending.then(update)
      pending = result.catch(() => undefined)
      return result
    },
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks },
  })
})
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'navigator', original)
  else Reflect.deleteProperty(globalThis, 'navigator')
  session.clear()
  getItem.mockClear()
  setItem.mockClear()
})

test('多页提交按发起顺序保留最近的确认回执，未知提交不写入任何任务信息', async () => {
  const first = reserve()
  const latest = reserve()
  expect(await Promise.all([first, latest])).toEqual([1, 2])
  expect(await read()).toBeNull()
  expect([...session.values()]).toEqual([2])
  await remember(binding, second, latest)
  await remember(binding, receipt, first)
  await reserve()
  expect(await read()).toEqual({ ...binding, receipt: second })
  expect(session.get(key)).toEqual({
    hostEpoch: 'host',
    profileId: 'profile',
    subjectId: 'subject',
    receipt: second,
    admissionOrder: 2,
  })
  expect(setItem.mock.calls.filter(([name]) => name === key)).toHaveLength(1)
})

test('未获确认的后一次提交不阻止前一次确认，次序键丢失时仍从已有回执继续', async () => {
  const first = reserve()
  await reserve()
  await remember(binding, receipt, first)
  expect(await read()).toEqual({ ...binding, receipt })
  session.delete('session:harness.browser.admission-order')
  await remember(binding, second, reserve())
  expect((await read())?.receipt).toEqual(second)
})

test('会话只读严格的接纳结构，额外字段、错误状态和无效次序均不接受', async () => {
  const saved = { ...binding, receipt, admissionOrder: 1 }
  for (const invalid of [
    { ...saved, ticket: 'secret' },
    { ...saved, url: 'sensitive' },
    { ...saved, receipt: { ...receipt, grantId: 'secret' } },
    { ...saved, receipt: { ...receipt, status: 'running' } },
    { ...saved, receipt: { ...receipt, acceptedSeq: 0 } },
    { ...saved, profileId: '' },
    { ...saved, admissionOrder: 0 },
    JSON.stringify(saved),
  ]) {
    session.set(key, invalid)
    expect(await read()).toBeNull()
  }
})

test('锁、会话存储或校验失败不改变接纳结果，也不覆盖原回执', async () => {
  await remember(binding, receipt, reserve())
  const invalid = { ...binding, ticket: 'secret' }
  await remember(invalid, second, reserve())
  setItem.mockRejectedValueOnce(new Error('不可登记'))
  await remember(binding, second, reserve())
  const next = reserve()
  await next
  setItem.mockRejectedValueOnce(new Error('不可写'))
  await remember(binding, second, next)
  getItem.mockRejectedValueOnce(new Error('不可读'))
  expect(await read()).toBeNull()
  Reflect.deleteProperty(globalThis, 'navigator')
  await remember(binding, second, reserve())
  expect(await read()).toEqual({ ...binding, receipt })
})
