import { expect, test } from 'bun:test'
import {
  ChatTurnAdmissionParamsSchema,
  ChatTurnCreateResultSchema,
  ChatTurnStartParamsSchema,
  matchesChatReceipt,
} from '../../src/app/chat-turn'
import { HarnessRequestSchema } from '../../src/app/schema'
import { TurnStartResultSchema } from '../../src/app/turn'
import { chat } from './fixtures/chat-turn'

test('原生普通文本保留原文，拒绝裸命令参数、身份、附件、预算及超限正文', () => {
  const { params } = chat.start.request
  const text = '  !pwd\n@active /stop  '
  expect(ChatTurnStartParamsSchema.parse({ ...params, text }).text).toBe(text)
  expect(
    ChatTurnStartParamsSchema.safeParse({ ...params, text: 'a'.repeat(4096) })
      .success,
  ).toBe(true)
  for (const change of [
    { text: '' },
    { text: '\n  ' },
    { text: '\ud800' },
    { text: '好'.repeat(1366) },
    { text: '\n'.repeat(3072) },
    // 原文合法且低于 4096 字节，只有 JSON 字符串超过 6144 字节。
    { text: `${'\n'.repeat(3071)}x` },
    { text: ['file'] },
    { clientRequestId: 'x' },
    { expectedThroughSeq: 0 },
    { expectedThroughSeq: 1.2 },
    { expectedThroughSeq: Number.MAX_SAFE_INTEGER },
    { model: 'custom' },
    { tools: [] },
    { input: [] },
    { profileId: 'p' },
    { subjectId: 's' },
    { budget: {} },
    { tabId: 2 },
    { agentDefinitionId: 'orchestrator' },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...chat.start.request,
        params: { ...params, ...change },
      }).success,
    ).toBe(false)
  }
  expect(
    HarnessRequestSchema.safeParse({
      ...chat.create.request,
      params: { title: 'x' },
    }).success,
  ).toBe(false)
})
test('只允许核对单条原请求，回执必须来自同一线程且精确消费原水位', () => {
  const { params } = chat.admission.request
  for (const change of [
    { text: 'x' },
    { textDigest: 'A'.repeat(64) },
    { expectedThroughSeq: undefined },
    { turnId: 'x' },
  ])
    expect(
      ChatTurnAdmissionParamsSchema.safeParse({ ...params, ...change }).success,
    ).toBe(false)
  const receipt = TurnStartResultSchema.parse(chat.start.response.result)
  expect(matchesChatReceipt(params, receipt)).toBe(true)
  expect(matchesChatReceipt(params, { ...receipt, acceptedSeq: 3 })).toBe(false)
  expect(matchesChatReceipt(params, { ...receipt, threadId: 'other' })).toBe(
    false,
  )
  const snapshot = chat.create.response.result
  for (const change of [
    { throughSeq: 2 },
    { activeTurnId: 'busy' },
    { thread: { ...snapshot.thread, archived: true } },
    { thread: { ...snapshot.thread, agentDefinitionId: 'orchestrator' } },
  ])
    expect(
      ChatTurnCreateResultSchema.safeParse({ ...snapshot, ...change }).success,
    ).toBe(false)
})
