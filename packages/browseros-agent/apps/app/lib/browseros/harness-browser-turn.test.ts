import { expect, mock, test } from 'bun:test'
import {
  type BrowserTurnClient,
  readHarnessBrowserTurnSummary,
} from './harness-browser-turn'

const target = { threadId: 'thread', turnId: 'turn' }
const receipt = { ...target, acceptedSeq: 3, status: 'created' } as const
const summary = {
  ...target,
  acceptedSeq: 3,
  throughSeq: 12,
  itemId: 'assistant',
  itemSeq: 9,
  text: '原根任务的正文',
}
const signal = new AbortController().signal

test.each([12, 14])(
  '只发送原根任务身份，允许相同或更新的正文水位 %i',
  async (throughSeq) => {
    const original = { ...summary, throughSeq }
    const readResult = mock<BrowserTurnClient['readResult']>(async () => ({
      summary: original,
    }))
    const result = await readHarnessBrowserTurnSummary(
      { readResult },
      receipt,
      12,
      signal,
    )
    expect(readResult.mock.calls).toEqual([[target, signal]])
    expect(result).toBe(original)
  },
)

test.each([
  { threadId: 'other' },
  { turnId: 'other' },
  { acceptedSeq: 2 },
  { throughSeq: 11 },
])('拒绝非原接纳或水位回退的正文 %#', async (change) => {
  const readResult = async () => ({ summary: { ...summary, ...change } })
  await expect(
    readHarnessBrowserTurnSummary({ readResult }, receipt, 12, signal),
  ).rejects.toThrow('Unexpected Browser Turn summary')
})

test('Host 明确的空结果和查询失败分别处理', async () => {
  const readResult = async () => ({ summary: null })
  expect(
    await readHarnessBrowserTurnSummary({ readResult }, receipt, 12, signal),
  ).toBeNull()
  const failure = new Error('connection lost')
  await expect(
    readHarnessBrowserTurnSummary(
      { readResult: () => Promise.reject(failure) },
      receipt,
      12,
      signal,
    ),
  ).rejects.toBe(failure)
})
