import { afterEach, expect, mock, test } from 'bun:test'

const session = new Map<string, unknown>()
const getItem = mock(async (key: string) => session.get(key))
const setItem = mock(async (key: string, value: unknown) => {
  session.set(key, value)
})
mock.module('@wxt-dev/storage', () => ({ storage: { getItem, setItem } }))

const {
  captureHarnessWorkspaceReceiptBinding,
  matchesHarnessWorkspaceReceiptBinding,
  readRecentHarnessWorkspaceReceipt,
  rememberHarnessWorkspaceReceipt,
} = await import('./harness-workspace-receipt')

const identity = {
  hostEpoch: 'host',
  session: { profileId: 'profile', subjectId: 'subject', connectionId: 'old' },
}
const binding = captureHarnessWorkspaceReceiptBinding(identity)
const workspaceId = '9bb6f815-9b65-4116-af3d-79902d5cf74a'
const receipt = {
  threadId: 'thread',
  turnId: 'turn',
  status: 'created',
  acceptedSeq: 2,
} as const

afterEach(() => {
  session.clear()
  getItem.mockClear()
  setItem.mockClear()
})

test('会话中只保存最近一条确认回执和它的授予 ID', async () => {
  await rememberHarnessWorkspaceReceipt(binding, receipt, workspaceId)
  const latestReceipt = { ...receipt, turnId: 'latest' }
  await rememberHarnessWorkspaceReceipt(
    captureHarnessWorkspaceReceiptBinding({
      ...identity,
      session: { ...identity.session, connectionId: 'fresh' },
    }),
    latestReceipt,
    workspaceId,
  )

  expect(session.size).toBe(1)
  expect(setItem.mock.calls[0]?.[0]).toStartWith('session:')
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual({
    hostEpoch: 'host',
    profileId: 'profile',
    subjectId: 'subject',
    receipt: latestReceipt,
    workspaceId,
  })
})

test('缺少授予 ID 的旧格式回执仍可用于状态恢复', async () => {
  await rememberHarnessWorkspaceReceipt(binding, receipt, workspaceId)
  const key = setItem.mock.calls[0]?.[0]
  if (!key) throw new Error('缺少会话存储键')
  session.set(key, { ...binding, receipt })
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual({
    ...binding,
    receipt,
  })
})

test('信任重新校验的数据，存储中的损坏或额外字段不能成为接续目标', async () => {
  await rememberHarnessWorkspaceReceipt(binding, receipt, workspaceId)
  const key = setItem.mock.calls[0]?.[0]
  if (!key) throw new Error('缺少会话存储键')
  const original = await readRecentHarnessWorkspaceReceipt()
  for (const value of [
    JSON.stringify(original),
    { ...original, receipt: { ...receipt, status: 'running' } },
    { ...original, receipt: { ...receipt, acceptedSeq: 0 } },
    { ...original, path: 'private/file.txt' },
    { ...original, ticket: 'expired' },
    { ...original, workspaceId: 'invalid grant' },
  ]) {
    session.set(key, value)
    expect(await readRecentHarnessWorkspaceReceipt()).toBeNull()
  }
})

test('换票保留原身份，跨代、跨 Profile 和跨主体均不能借用回执', async () => {
  await rememberHarnessWorkspaceReceipt(binding, receipt, workspaceId)
  const saved = await readRecentHarnessWorkspaceReceipt()
  if (!saved) throw new Error('缺少已保存的接纳回执')
  expect(
    matchesHarnessWorkspaceReceiptBinding(saved, {
      ...identity,
      session: { ...identity.session, connectionId: 'fresh' },
    }),
  ).toBe(true)
  for (const connection of [
    undefined,
    { ...identity, hostEpoch: 'other' },
    { ...identity, session: { ...identity.session, profileId: 'other' } },
    { ...identity, session: { ...identity.session, subjectId: 'other' } },
  ])
    expect(matchesHarnessWorkspaceReceiptBinding(saved, connection)).toBe(false)
})

test('可选写入或读取失败时保留原接续线索', async () => {
  expect(
    await rememberHarnessWorkspaceReceipt(binding, receipt, workspaceId),
  ).toBe(true)
  setItem.mockRejectedValueOnce(new Error('session write unavailable'))
  expect(
    await rememberHarnessWorkspaceReceipt(
      binding,
      { ...receipt, turnId: 'other' },
      workspaceId,
    ),
  ).toBe(false)
  getItem.mockRejectedValueOnce(new Error('session read unavailable'))
  expect(await readRecentHarnessWorkspaceReceipt()).toBeNull()
  expect((await readRecentHarnessWorkspaceReceipt())?.receipt).toEqual(receipt)
})
