/** 使用完整工具提议和实际反馈验证压缩区间的两侧切点。 */
import { expect, test } from 'bun:test'
import {
  type ContextCompactionPlan,
  type ContextHistoryBoundary,
  type ContextHistorySnapshot,
  type ContextHistoryUnit,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import type {
  ModelAssistantMessage,
  ModelMessage,
} from '@browseros/harness-core-api/ports/model'
import { validateCompactionPlan } from '../src/validation/validate-plan'

const boundary: ContextHistoryBoundary = {
  profileId: 'profile',
  threadId: 'thread',
  throughSeq: 10,
  projectorVersion: MODEL_HISTORY_PROJECTOR_VERSION,
  revision: 'history-a',
}

function inputUnit(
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

const earlier = inputUnit('earlier', 1)
const previous = inputUnit('previous', 2)
const current = inputUnit('current', 10, 'required')

const proposal: ModelAssistantMessage = {
  role: 'assistant',
  content: [
    {
      type: 'tool-call',
      modelCallId: 'proposal',
      toolName: 'lookup',
      argumentsText: '{}',
    },
  ],
}
const feedback: Extract<ModelMessage, { role: 'tool' }> = {
  role: 'tool',
  modelCallId: 'proposal',
  invocationId: 'actual-invocation',
  status: 'failed',
  content: [{ type: 'text', text: '实际失败反馈' }],
}
const responseSource = {
  type: 'model-response',
  turnId: 'previous-turn',
  call: {
    modelRequestId: 'request',
    attempt: 1,
    purpose: { type: 'step', step: 1 },
  },
  status: 'completed',
} as const
const toolSource = {
  type: 'tool-invocation',
  turnId: 'previous-turn',
  invocationId: 'actual-invocation',
} as const
const exchange: ContextHistoryUnit = {
  unitId: 'exchange',
  retention: 'compactable',
  sources: [responseSource, toolSource],
  messages: [proposal, feedback],
}

const history: ContextHistorySnapshot = {
  boundary,
  activeInput: { turnId: 'active-turn', unitId: current.unitId },
  units: [earlier, previous, exchange, current],
}

function plan(...unitIds: [string, ...string[]]): ContextCompactionPlan {
  return { boundary, unitIds, targetInputTokens: 100 }
}

test('返回原顺序的左闭右开区间和独立冻结的历史、计划及实际反馈', () => {
  const originalBoundary = { ...boundary }
  const unitIds: [string, ...string[]] = [previous.unitId, exchange.unitId]
  const originalUnits = [...history.units]
  const validated = validateCompactionPlan(
    { ...plan(previous.unitId), boundary: originalBoundary, unitIds },
    { ...history, boundary: originalBoundary, units: originalUnits },
  )

  originalBoundary.revision = 'changed'
  unitIds.reverse()
  originalUnits.pop()

  expect(validated.plan).toEqual(plan(previous.unitId, exchange.unitId))
  expect(validated.history).toEqual(history)
  expect(validated.startIndex).toBe(1)
  expect(validated.endIndex).toBe(3)
  expect(validated.units).toEqual([previous, exchange])
  expect(Object.isFrozen(validated.plan.unitIds)).toBe(true)
  expect(Object.isFrozen(validated.units)).toBe(true)
  expect(Object.isFrozen(validated.units[1]?.messages[1])).toBe(true)
})

const differentBoundaries: Record<string, Partial<ContextHistoryBoundary>> = {
  Profile: { profileId: 'another-profile' },
  Thread: { threadId: 'another-thread' },
  事件水位: { throughSeq: boundary.throughSeq + 1 },
  投影版本: { projectorVersion: boundary.projectorVersion + 1 },
  '历史 revision': { revision: 'history-b' },
}

test.each(Object.entries(differentBoundaries))('拒绝不匹配的%s', (_, diff) => {
  expect(() =>
    validateCompactionPlan(
      { ...plan(previous.unitId), boundary: { ...boundary, ...diff } },
      history,
    ),
  ).toThrow('压缩计划与原历史边界不一致')
})

test('原历史与计划即使一致也拒绝未知投影版本', () => {
  const unsupported = {
    ...boundary,
    projectorVersion: boundary.projectorVersion + 1,
  }
  expect(() =>
    validateCompactionPlan(
      { ...plan(previous.unitId), boundary: unsupported },
      { ...history, boundary: unsupported },
    ),
  ).toThrow('历史与当前执行定位不一致')
})

test('拒绝空覆盖', () => {
  const empty = { ...plan(previous.unitId), unitIds: [] }
  expect(() =>
    validateCompactionPlan(empty as unknown as ContextCompactionPlan, history),
  ).toThrow('压缩计划缺少覆盖单元')
})

const invalidRegions: [string, [string, ...string[]]][] = [
  ['未知首单元', ['absent']],
  ['超出原历史', [current.unitId, 'absent']],
  ['重复', [previous.unitId, previous.unitId]],
  ['跳过', [earlier.unitId, exchange.unitId]],
  ['逆序', [exchange.unitId, previous.unitId]],
]

test.each(invalidRegions)('拒绝%s的覆盖区间', (_, unitIds) => {
  expect(() => validateCompactionPlan(plan(...unitIds), history)).toThrow(
    /压缩计划覆盖/,
  )
})

test('保留当前输入及其之前的必保留单元', () => {
  expect(() => validateCompactionPlan(plan(current.unitId), history)).toThrow(
    '压缩计划覆盖必须保留的历史单元',
  )
  expect(() =>
    validateCompactionPlan(plan(previous.unitId), {
      ...history,
      units: [
        earlier,
        { ...previous, retention: 'required' },
        exchange,
        current,
      ],
    }),
  ).toThrow('压缩计划覆盖必须保留的历史单元')
  expect(() =>
    validateCompactionPlan(plan(current.unitId), {
      ...history,
      units: [inputUnit(current.unitId, 10)],
    }),
  ).toThrow('活跃接纳输入缺少可核对的原事实')
})

test('保留结果未知的工具单元并拒绝将它标记为可压缩', () => {
  const unknown: ContextHistoryUnit = {
    ...exchange,
    retention: 'required',
    messages: [proposal, { ...feedback, status: 'indeterminate' }],
  }
  const withUnknown = { ...history, units: [previous, unknown, current] }
  expect(
    validateCompactionPlan(plan(previous.unitId), withUnknown).units,
  ).toEqual([previous])
  expect(() =>
    validateCompactionPlan(plan(exchange.unitId), withUnknown),
  ).toThrow('压缩计划覆盖必须保留的历史单元')
  expect(() =>
    validateCompactionPlan(plan(exchange.unitId), {
      ...history,
      units: [{ ...unknown, retention: 'compactable' }, current],
    }),
  ).toThrow('未知工具结果须保留')
})

test('拒绝切在工具提议和实际反馈之间的任一侧', () => {
  const split: ContextHistorySnapshot = {
    ...history,
    units: [
      {
        ...exchange,
        unitId: 'proposal-only',
        sources: [responseSource],
        messages: [proposal],
      },
      {
        ...exchange,
        unitId: 'feedback-only',
        sources: [toolSource],
        messages: [feedback],
      },
      current,
    ],
  }
  for (const unitId of ['proposal-only', 'feedback-only']) {
    expect(() => validateCompactionPlan(plan(unitId), split)).toThrow(
      '历史单元含未配对消息或来源',
    )
  }
})

test('提议和反馈数量相等时仍核对原 Turn、模型 call ID 和 invocationId', () => {
  const mismatches: ContextHistoryUnit[] = [
    {
      ...exchange,
      sources: [responseSource, { ...toolSource, turnId: 'other-turn' }],
    },
    {
      ...exchange,
      messages: [proposal, { ...feedback, modelCallId: 'other-call' }],
    },
    {
      ...exchange,
      messages: [proposal, { ...feedback, invocationId: 'other-invocation' }],
    },
  ]
  for (const unit of mismatches) {
    expect(() =>
      validateCompactionPlan(plan(unit.unitId), {
        ...history,
        units: [unit, current],
      }),
    ).toThrow('历史工具提议与实际反馈不匹配')
  }
})

test('允许当前输入为 null 的历史，压缩计划仍须有正 token 目标', () => {
  const inactive = { ...history, activeInput: null, units: [previous] }
  const candidate = { ...plan(previous.unitId), targetInputTokens: 1 }
  expect(
    validateCompactionPlan(candidate, inactive).plan.targetInputTokens,
  ).toBe(1)
  expect(() =>
    validateCompactionPlan({ ...candidate, targetInputTokens: 0 }, inactive),
  ).toThrow('模型计数字段无效')
})
