import { expect, mock, test } from 'bun:test'
import type { BrowserTurnDelegationReadResult } from '@browseros/harness-protocol/app/browser-turn'

const receipt = { threadId: 'thread', turnId: 'original', acceptedSeq: 3 }
const owner = { hostEpoch: 'one', profileId: 'p', subjectId: 's', receipt }
const child = {
  status: 'running',
  throughSeq: 10,
  axStatus: 'dispatched',
  settled: false,
} as const
const initial: BrowserTurnDelegationReadResult = {
  ...receipt,
  throughSeq: 9,
  delegation: { approval: 'approve_once', status: 'dispatched', child },
}
const create = mock(() => {
  throw new Error('详情不能另开连接')
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
const { bindThreadDelegation } = await import('./harness-thread-delegation')
function setup() {
  const readDelegation = mock(
    async (_target: typeof receipt, _signal?: AbortSignal) => initial,
  )
  const ownerLifetime = new AbortController()
  let floor = 8
  const { source, read } = bindThreadDelegation(
    { readDelegation },
    owner,
    ownerLifetime.signal,
    () => floor,
  )
  return {
    source,
    read: () => read(new AbortController().signal),
    readDelegation,
    ownerLifetime,
    advance() {
      floor = 10
    },
  }
}
test('原审批预检和详情借用同一连接，父水位不变允许子流推进，拒绝回退', async () => {
  const d = setup()
  expect(d.source.getSnapshot()).toBe(false)
  expect(await d.read()).toEqual(initial.delegation)
  expect(d.source.getSnapshot()).toBe(true)
  const next = { ...child, throughSeq: 11, axStatus: 'succeeded' } as const
  d.readDelegation.mockResolvedValueOnce({
    ...initial,
    delegation: { approval: 'approve_once', status: 'dispatched', child: next },
  })
  expect((await d.source.read(new AbortController().signal))?.child).toEqual(
    next,
  )
  await expect(d.read()).rejects.toThrow()
  expect(d.readDelegation.mock.calls.map(([target]) => target)).toEqual([
    receipt,
    receipt,
    receipt,
  ])
  expect(create).not.toHaveBeenCalled()
})
test('在途读取遇到父流更新或展开行释放，迟到结果不再交付', async () => {
  for (const abort of [true, false]) {
    const d = setup()
    const gate = Promise.withResolvers<BrowserTurnDelegationReadResult>()
    d.readDelegation.mockReturnValueOnce(gate.promise)
    const work = d.read()
    if (abort) d.ownerLifetime.abort()
    else d.advance()
    gate.resolve(initial)
    await expect(work).rejects.toThrow()
    expect(d.source.getSnapshot()).toBe(false)
    if (abort) {
      await expect(d.read()).rejects.toThrow()
      expect(d.readDelegation).toHaveBeenCalledTimes(1)
    }
  }
})
test('身份、接纳、父水位和响应白名单独立核对后才显示入口', async () => {
  for (const change of [
    { turnId: 'another' },
    { threadId: 'other' },
    { acceptedSeq: 2 },
    { throughSeq: 7 },
    { privateText: 'secret' },
  ]) {
    const d = setup()
    d.readDelegation.mockResolvedValueOnce({ ...initial, ...change })
    await expect(d.read()).rejects.toThrow()
    expect(d.source.getSnapshot()).toBe(false)
  }
})
