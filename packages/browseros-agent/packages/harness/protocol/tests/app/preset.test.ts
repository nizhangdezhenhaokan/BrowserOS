import { expect, test } from 'bun:test'
import {
  ChatTurnAdmissionResultSchema,
  ChatTurnStartParamsSchema,
  sameChatRequest,
} from '../../src/app/chat-turn'
import {
  PresetListRequestSchema,
  PresetListSuccessResponseSchema,
} from '../../src/app/preset'
import { presetFixture, selection } from './fixtures/preset'

test('普通对话只允许精确配置引用，拒绝自报身份、内部驱动、私有数据和重复选项', () => {
  const { request, response } = presetFixture
  expect(
    PresetListRequestSchema.safeParse({
      ...request,
      params: { profileId: 'foreign' },
    }).success,
  ).toBe(false)
  const row = response.result.presets[0]
  for (const presets of [
    [row, row],
    [{ ...row, endpoint: 'private' }],
    [{ ...row, selection: { ...selection, agentDefinitionId: 'browser' } }],
  ]) {
    expect(
      PresetListSuccessResponseSchema.safeParse({
        ...response,
        result: { ...response.result, presets },
      }).success,
    ).toBe(false)
  }
  const id = {
    threadId: 't',
    clientRequestId: crypto.randomUUID(),
    expectedThroughSeq: 1,
  }
  for (const extra of [
    { provider: 'free' },
    { tools: [] },
    { key: 'private' },
    { instructions: [] },
    { budget: {} },
    { model: { ...selection.model, apiKey: 'secret' } },
  ])
    expect(
      ChatTurnStartParamsSchema.safeParse({
        ...id,
        text: 'hello',
        selection: { ...selection, ...extra },
      }).success,
    ).toBe(false)
  const original = { ...id, textDigest: 'a'.repeat(64) }
  expect(sameChatRequest(original, { ...original, selection })).toBe(false)
  expect(
    ChatTurnAdmissionResultSchema.safeParse({
      receipt: null,
      configuration: selection,
    }).success,
  ).toBe(false)
})
