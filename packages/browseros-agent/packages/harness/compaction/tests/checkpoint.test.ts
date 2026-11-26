/** 用 Context 实际历史校验验证检查点和替换结果。 */
import { expect, test } from 'bun:test'
import { contextDigest } from '@browseros/harness-context/data'
import { captureHistory } from '@browseros/harness-context/history'
import {
  type ContextCompactionCheckpoint,
  type ContextHistorySnapshot,
  type ContextHistoryUnit,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import { buildCompactionCheckpoint } from '../src/checkpoints/checkpoint'
import { validateSummaryResult } from '../src/strategies/summarize'
import { validateCompactionPlan } from '../src/validation/validate-plan'

function userUnit(
  unitId: string,
  seq: number,
  retention: ContextHistoryUnit['retention'] = 'compactable',
): ContextHistoryUnit {
  return {
    unitId,
    retention,
    sources: [{ type: 'events', afterSeq: seq - 1, throughSeq: seq }],
    messages: [{ role: 'user', content: [{ type: 'text', text: unitId }] }],
  }
}

const history = {
  boundary: {
    profileId: 'profile',
    threadId: 'thread',
    throughSeq: 8,
    projectorVersion: MODEL_HISTORY_PROJECTOR_VERSION,
    revision: 'history-a',
  },
  activeInput: { turnId: 'active-turn', unitId: 'current' },
  units: [
    userUnit('prefix', 1),
    userUnit('first', 2),
    userUnit('second', 4),
    userUnit('current', 8, 'required'),
  ],
} as const satisfies ContextHistorySnapshot

function validate(
  snapshot: ContextHistorySnapshot,
  ...unitIds: [string, ...string[]]
) {
  return validateCompactionPlan(
    { boundary: snapshot.boundary, unitIds, targetInputTokens: 100 },
    snapshot,
  )
}

const identity = {
  compactionId: 'first-checkpoint',
  strategyId: 'summary',
  strategyRevision: '1',
}
const content = [
  { type: 'text', text: '  已确认的背景\n' },
  { type: 'text', text: '下一步执行验证。' },
] as const
const summary = { role: 'user', content } as const

test('使用已验证摘要替换原区间，并通过 Context 历史校验', () => {
  const fromModel = validateSummaryResult({
    status: 'completed',
    finishReason: 'stop',
    response: { role: 'assistant', content },
    usage: {
      inputTokens: 20,
      outputTokens: 6,
      cacheReadInputTokens: null,
      reasoningOutputTokens: null,
    },
    providerRequestId: null,
    error: null,
  })
  const validated = validate(history, 'first', 'second')
  const { checkpoint, effectiveHistory } = buildCompactionCheckpoint(
    validated,
    fromModel,
    identity,
  )

  expect(checkpoint).toMatchObject({
    ...identity,
    source: history.boundary,
    coveredUnitIds: ['first', 'second'],
  })
  expect(checkpoint.summary.role).toBe('user')
  expect(checkpoint.summary.content[0]?.text).toContain('historical context')
  expect(checkpoint.summary.content.slice(1)).toEqual([...content])
  expect(checkpoint.digest).toBe(contextDigest(checkpoint.summary))
  expect(effectiveHistory.boundary).toEqual({
    ...history.boundary,
    revision: effectiveHistory.boundary.revision,
  })
  expect(effectiveHistory.boundary.revision).not.toBe(history.boundary.revision)
  expect(effectiveHistory.activeInput).toEqual(history.activeInput)
  expect(effectiveHistory.units).toEqual([
    history.units[0],
    {
      unitId: 'compaction:first-checkpoint',
      retention: 'compactable',
      sources: [{ type: 'compaction', checkpoint }],
      messages: [checkpoint.summary],
    },
    history.units[3],
  ])
  expect(captureHistory(effectiveHistory)).toEqual(effectiveHistory)
  expect(validated.history.units.map(({ unitId }) => unitId)).toEqual([
    'prefix',
    'first',
    'second',
    'current',
  ])
  expect(() =>
    validateCompactionPlan(validated.plan, effectiveHistory),
  ).toThrow('压缩计划与原历史边界不一致')
})

test('相同输入得到相同 revision，版本绑定摘要、覆盖区间和策略', () => {
  const validated = validate(history, 'first', 'second')
  const initial = buildCompactionCheckpoint(validated, summary, identity)
  expect(buildCompactionCheckpoint(validated, summary, identity)).toEqual(
    initial,
  )

  const changedSummary = {
    role: 'user',
    content: [{ type: 'text', text: '不同摘要' }],
  } as const
  const alternatives = [
    buildCompactionCheckpoint(validated, changedSummary, identity),
    buildCompactionCheckpoint(validate(history, 'second'), summary, identity),
    buildCompactionCheckpoint(validated, summary, {
      ...identity,
      strategyRevision: '2',
    }),
    buildCompactionCheckpoint(validated, summary, {
      ...identity,
      compactionId: 'different-id',
    }),
  ]
  for (const alternative of alternatives) {
    expect(alternative.checkpoint.revision).not.toBe(
      initial.checkpoint.revision,
    )
    expect(alternative.effectiveHistory.boundary.revision).not.toBe(
      initial.effectiveHistory.boundary.revision,
    )
  }
  expect(alternatives[0]?.checkpoint.digest).not.toBe(initial.checkpoint.digest)
})

test('再次压缩记录直接覆盖的检查点单元并保留当前输入', () => {
  const first = buildCompactionCheckpoint(
    validate(history, 'first', 'second'),
    summary,
    identity,
  )
  const second = buildCompactionCheckpoint(
    validate(first.effectiveHistory, 'prefix', 'compaction:first-checkpoint'),
    summary,
    { ...identity, compactionId: 'second-checkpoint' },
  )
  expect(second.checkpoint.source).toEqual(first.effectiveHistory.boundary)
  expect(second.checkpoint.coveredUnitIds).toEqual([
    'prefix',
    'compaction:first-checkpoint',
  ])
  expect(second.effectiveHistory.units.map(({ unitId }) => unitId)).toEqual([
    'compaction:second-checkpoint',
    'current',
  ])
  expect(captureHistory(second.effectiveHistory)).toEqual(
    second.effectiveHistory,
  )
})

test('拒绝与当前单元或已覆盖检查点冲突的身份', () => {
  const namedHistory = {
    ...history,
    units: [
      userUnit('prefix', 1),
      userUnit('compaction:covered-id', 2),
      userUnit('current', 8, 'required'),
    ],
  }
  const validated = validate(namedHistory, 'compaction:covered-id')
  expect(() =>
    buildCompactionCheckpoint(validated, summary, {
      ...identity,
      compactionId: 'covered-id',
    }),
  ).toThrow('压缩检查点身份与原历史冲突')

  const first = buildCompactionCheckpoint(validated, summary, identity)
  const next = validate(first.effectiveHistory, 'prefix')
  for (const compactionId of [identity.compactionId, 'covered-id']) {
    expect(() =>
      buildCompactionCheckpoint(next, summary, { ...identity, compactionId }),
    ).toThrow('压缩检查点身份与原历史冲突')
  }
})

test('捕获并冻结检查点与有效历史，隔离原摘要的后续写入', () => {
  const part = { type: 'text' as const, text: '原摘要' }
  const result = buildCompactionCheckpoint(
    validate(history, 'first'),
    { role: 'user', content: [part] },
    identity,
  )
  part.text = '已改变'
  expect(result.checkpoint.summary.content[1]?.text).toBe('原摘要')
  expect(Object.isFrozen(result.checkpoint.summary.content[1])).toBe(true)
  expect(Object.isFrozen(result.checkpoint.coveredUnitIds)).toBe(true)
  expect(Object.isFrozen(result.effectiveHistory.boundary)).toBe(true)
  expect(Object.isFrozen(result.effectiveHistory.units[1]?.sources[0])).toBe(
    true,
  )
})

test('拒绝空白摘要和缺少策略版本的检查点', () => {
  const validated = validate(history, 'first')
  const blank: ContextCompactionCheckpoint['summary'] = {
    role: 'user',
    content: [{ type: 'text', text: ' \n' }],
  }
  expect(() => buildCompactionCheckpoint(validated, blank, identity)).toThrow(
    '压缩检查点缺少有效摘要文本',
  )
  expect(() =>
    buildCompactionCheckpoint(validated, summary, {
      ...identity,
      strategyRevision: '',
    }),
  ).toThrow('模型字符串字段无效')
})
