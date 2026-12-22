import { expect, mock, test } from 'bun:test'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { bindThreadSummary } from './harness-thread-summary'

const target = { threadId: 'thread', turnId: 'turn', acceptedSeq: 3 }
const summary = {
  ...target,
  itemId: 'assistant',
  itemSeq: 12,
  throughSeq: 14,
  text: '摘要',
}
function setup() {
  let current: ThreadTurnView = {
    ...target,
    createdAt: 1,
    startedAt: 2,
    completedAt: 3,
    status: 'completed',
    throughSeq: 14,
  }
  const client = {
    readResult: mock(async (_params: unknown, _signal?: AbortSignal) => ({
      summary,
    })),
  }
  const host = new AbortController()
  const page = new AbortController()
  const read = bindThreadSummary(client, target, host.signal, () => current)
  return {
    host,
    client,
    read: () => read(page.signal),
    change(patch: Partial<ThreadTurnView>) {
      current = { ...current, ...patch }
    },
  }
}
test('已核验原根任务只发两字段，不依赖最近的摘要提交', async () => {
  const x = setup()
  expect(await x.read()).toEqual(summary)
  expect(x.client.readResult.mock.calls[0]?.[0]).toEqual({
    threadId: 'thread',
    turnId: 'turn',
  })
  x.change({ status: 'failed' })
  await expect(x.read()).rejects.toThrow()
  expect(x.client.readResult).toHaveBeenCalledTimes(1)
})
test.each([
  { threadId: 'other' },
  { turnId: 'later' },
  { acceptedSeq: 4 },
  { throughSeq: 13 },
  { itemSeq: 3 },
  { itemSeq: 15 },
  { itemId: '' },
  { text: ' ' },
  { text: '中'.repeat(22000) },
])('拒绝正文身份、Item 或水位冲突 %#', async (patch) => {
  const x = setup()
  x.client.readResult.mockResolvedValueOnce({
    summary: { ...summary, ...patch },
  })
  await expect(x.read()).rejects.toThrow()
})
test('读取期间推进水位、切换原任务或连接失效时不交付旧内容', async () => {
  for (const patch of [{ throughSeq: 15 }, { turnId: 'next' }, null]) {
    const x = setup()
    const result = x.read()
    if (patch) x.change(patch)
    else x.host.abort()
    await expect(result).rejects.toThrow()
  }
})
