import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  type ItemPayload,
  type ThreadItem,
  ThreadItemSchema,
} from '@browseros/harness-protocol/app/item'
import {
  HarnessLifecycleEventSchema,
  type ItemCompletedEvent,
  type ItemCreatedEvent,
  type ItemTextDeltaEvent,
  type ItemUpdatedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  type ItemProjectionEvent,
  projectItemEvent,
} from '../../../src/events/projectors/item-projector'

/** 七类合法展示内容，工具和审批仅为公共记录，不包含执行能力。 */
const payloads = {
  user: { type: 'user_message', content: [{ type: 'text', text: '原始输入' }] },
  assistant: { type: 'assistant_message', text: 'A😀', status: 'in_progress' },
  tool: {
    type: 'tool_call',
    invocationId: 'invocation-test',
    toolName: 'read',
    argumentsDigest: 'digest-test',
    argumentsSummary: '脱敏参数',
    status: 'prepared',
    resultSummary: null,
    error: null,
    artifactIds: [],
  },
  approval: {
    type: 'approval',
    status: 'pending',
    resolution: null,
    request: {
      approvalId: 'approval-test',
      profileId: 'profile-test',
      threadId: 'thread-test',
      turnId: 'turn-test',
      invocationId: 'invocation-test',
      toolName: 'read',
      reason: '需要确认',
      argumentsDigest: 'digest-test',
      argumentsSummary: '',
      resourceScopeSummary: '当前资源',
      policyRevision: 'policy-v1',
      requestedAt: 1000,
      expiresAt: 3000,
    },
  },
  compaction: {
    type: 'context_compaction',
    fromSeq: 1,
    throughSeq: 2,
    projectorVersion: 1,
    summary: '压缩说明',
  },
  expert: {
    type: 'expert_task_reference',
    remoteTaskBindingId: 'binding-test',
    expertId: 'expert-test',
    expertRevision: 'v1',
    label: '专家任务',
  },
  artifact: {
    type: 'artifact_reference',
    artifactId: 'artifact-test',
    label: '附件',
  },
} satisfies Record<string, ItemPayload>

/** 所有测试使用独立记录，防止输入变更污染其他样例。 */
function item(
  payload: ItemPayload = payloads.assistant,
  changes: Partial<ThreadItem> = {},
): ThreadItem {
  return structuredClone({
    profileId: 'profile-test',
    threadId: 'thread-test',
    turnId: 'turn-test',
    itemId: 'item-test',
    createdAt: 1000,
    updatedAt: 1000,
    createdSeq: 3,
    lastSeq: 3,
    payload,
    ...changes,
  })
}

/** 可空 Turn 必须省略 envelope 字段，不能发送显式 null。 */
function full(
  type: 'item/created' | 'item/updated' | 'item/completed',
  seq: number,
  value: ThreadItem,
): ItemCreatedEvent | ItemUpdatedEvent | ItemCompletedEvent {
  return {
    schemaVersion: 1,
    eventId: `event-${seq}`,
    profileId: value.profileId,
    threadId: value.threadId,
    ...(value.turnId === null ? {} : { turnId: value.turnId }),
    itemId: value.itemId,
    seq,
    occurredAt: '1970-01-01T00:00:01.200Z',
    type,
    payload: { item: value },
  }
}

/** seq 可跨过其他 Item 的事实，但 previousSeq 必须精确匹配本条记录。 */
function delta(changes: Partial<ItemTextDeltaEvent> = {}): ItemTextDeltaEvent {
  return {
    schemaVersion: 1,
    eventId: 'event-8',
    profileId: 'profile-test',
    threadId: 'thread-test',
    turnId: 'turn-test',
    itemId: 'item-test',
    seq: 8,
    occurredAt: '1970-01-01T00:00:01.200Z',
    type: 'item/text_delta',
    payload: { previousSeq: 3, textOffset: 3, delta: '文' },
    ...changes,
  }
}

/** 模拟坏存储或 JavaScript 调用边界，不将其断言成已校验类型。 */
function unchecked(current: unknown, fact: unknown): unknown {
  return Reflect.apply(projectItemEvent, undefined, [current, fact])
}

/** 创建一个审批决定快照，提交凭据与原请求均为历史展示内容。 */
function decided(): ThreadItem {
  return item(
    {
      ...payloads.approval,
      status: 'decided',
      resolution: {
        approvalId: 'approval-test',
        threadId: 'thread-test',
        turnId: 'turn-test',
        invocationId: 'invocation-test',
        decision: 'approve_once',
        status: 'recorded',
        decidedAt: 1200,
        decidedSeq: 6,
      },
    },
    { lastSeq: 6, updatedAt: 1200 },
  )
}

describe('Item 创建与完整内容', () => {
  test.each(Object.entries(payloads))(
    '创建 %s 复用完整 protocol 载荷',
    (_name, payload) => {
      const fact = full('item/created', 3, item(payload))
      const result = projectItemEvent(null, fact)
      expect(result).toEqual(fact.payload.item)
      expect(result).not.toBe(fact.payload.item)
      expect(result.payload).not.toBe(fact.payload.item.payload)
      expect(ThreadItemSchema.safeParse(result).success).toBe(true)
    },
  )

  test.each([payloads.user, payloads.assistant, payloads.artifact])(
    '允许无线程执行关联的 $type 原子历史',
    (payload) => {
      const result = projectItemEvent(
        null,
        full('item/created', 3, item(payload, { turnId: null })),
      )
      expect(result.turnId).toBeNull()
    },
  )

  test('完整助手文本替换已应用增量，不重复拼接，完成后仍可收敛正文', () => {
    const streamed = projectItemEvent(item(), delta())
    const final = item(
      { type: 'assistant_message', status: 'completed', text: '最终正文' },
      { lastSeq: 12, updatedAt: 1300 },
    )
    const completed = projectItemEvent(
      streamed,
      full('item/completed', 12, final),
    )
    expect(streamed.payload).toEqual({ ...payloads.assistant, text: 'A😀文' })
    expect(completed).toEqual(final)
    const corrected = {
      ...final,
      lastSeq: 15,
      payload: { ...final.payload, text: '校准正文' },
    }
    expect(
      projectItemEvent(completed, full('item/updated', 15, corrected)),
    ).toEqual(corrected)
  })

  test('原子内容无需额外完成事实；已有原子内容也可接收同内容收敛', () => {
    const current = item(payloads.user)
    expect(
      projectItemEvent(
        current,
        full('item/completed', 8, { ...current, lastSeq: 8 }),
      ),
    ).toEqual({ ...current, lastSeq: 8 })
  })

  test('完整快照保留事实自身时间，允许墙钟倒退', () => {
    const current = item(payloads.assistant, { updatedAt: 1500 })
    const next = item(payloads.assistant, { lastSeq: 8, updatedAt: 1100 })
    expect(
      projectItemEvent(current, full('item/updated', 8, next)).updatedAt,
    ).toBe(1100)
  })

  test.each(['item/updated', 'item/completed'] as const)(
    '无前态不能以 %s 补造创建',
    (type) => {
      const value = item(
        { ...payloads.assistant, status: 'completed' },
        { lastSeq: 8 },
      )
      expect(() => projectItemEvent(null, full(type, 8, value))).toThrow('缺少')
    },
  )
  test('增量不能补造缺失 Item，已有 Item 不能重复创建', () => {
    expect(() => projectItemEvent(null, delta())).toThrow('缺少')
    expect(() =>
      projectItemEvent(item(), full('item/created', 3, item())),
    ).toThrow('重复创建')
  })
})

describe('Item 文本接续与水位', () => {
  test('UTF-16 计数、穿插序号与后续精确追加', () => {
    const current = item()
    const first = projectItemEvent(current, delta())
    const second = projectItemEvent(
      first,
      delta({
        seq: 10,
        payload: { previousSeq: 8, textOffset: 4, delta: '👨‍👩‍👧‍👦' },
      }),
    )
    expect(first.lastSeq).toBe(8)
    expect(first.updatedAt).toBe(1200)
    expect(second.payload).toEqual({
      ...payloads.assistant,
      text: 'A😀文👨‍👩‍👧‍👦',
    })
    expect(current).toEqual(item())
  })
  test('独立代理项可以跨增量接续，位置仍按 UTF-16 而非码点计数', () => {
    const first = projectItemEvent(
      item({ ...payloads.assistant, text: '' }),
      delta({ payload: { previousSeq: 3, textOffset: 0, delta: '\ud83d' } }),
    )
    const result = projectItemEvent(
      first,
      delta({
        seq: 9,
        payload: { previousSeq: 8, textOffset: 1, delta: '\ude00' },
      }),
    )
    expect(result.payload).toEqual({ ...payloads.assistant, text: '😀' })
  })
  test.each([2, 4, 7])(
    '拒绝不等于 lastSeq 的 previousSeq=%s',
    (previousSeq) => {
      expect(() =>
        projectItemEvent(
          item(),
          delta({ payload: { previousSeq, textOffset: 3, delta: '文' } }),
        ),
      ).toThrow('上一事实')
    },
  )
  test.each([0, 2, 4])('拒绝错误 UTF-16 偏移 %s', (textOffset) => {
    expect(() =>
      projectItemEvent(
        item(),
        delta({ payload: { previousSeq: 3, textOffset, delta: '文' } }),
      ),
    ).toThrow('UTF-16')
  })
  test.each(['completed', 'interrupted'] as const)(
    '助手 %s 后不再追加或重开',
    (status) => {
      const current = item({ ...payloads.assistant, status })
      expect(() => projectItemEvent(current, delta())).toThrow('仍在生成')
      expect(() =>
        projectItemEvent(
          current,
          full('item/updated', 8, item(payloads.assistant, { lastSeq: 8 })),
        ),
      ).toThrow('已收敛')
    },
  )
  test.each(Object.entries(payloads).filter(([name]) => name !== 'assistant'))(
    '非助手 %s 不接受文本增量',
    (_name, payload) => {
      expect(() => projectItemEvent(item(payload), delta())).toThrow('仍在生成')
    },
  )
  test.each([2, 3])('已有记录拒绝重复或倒序 seq=%s', (seq) => {
    expect(() =>
      projectItemEvent(
        item(),
        delta({ seq, payload: { previousSeq: 2, textOffset: 3, delta: '文' } }),
      ),
    ).toThrow()
    expect(() =>
      projectItemEvent(
        item(),
        full('item/updated', seq, item(payloads.assistant, { lastSeq: seq })),
      ),
    ).toThrow()
  })
  test('协议拒绝不安全结束位置、空增量与非法创建序号', () => {
    expect(() =>
      projectItemEvent(
        item(),
        delta({
          payload: {
            previousSeq: 3,
            textOffset: Number.MAX_SAFE_INTEGER,
            delta: '文',
          },
        }),
      ),
    ).toThrow()
    expect(() =>
      projectItemEvent(
        item(),
        delta({ payload: { previousSeq: 3, textOffset: 3, delta: '' } }),
      ),
    ).toThrow()
    expect(() =>
      projectItemEvent(item(payloads.assistant, { createdSeq: 1 }), delta()),
    ).toThrow('合法的已有记录')
  })
  test('最大安全 seq 可应用一次，不能再重复或越界', () => {
    const next = projectItemEvent(
      item(),
      delta({ seq: Number.MAX_SAFE_INTEGER }),
    )
    expect(next.lastSeq).toBe(Number.MAX_SAFE_INTEGER)
    expect(() =>
      projectItemEvent(next, delta({ seq: Number.MAX_SAFE_INTEGER })),
    ).toThrow()
    expect(() =>
      projectItemEvent(next, delta({ seq: Number.MAX_SAFE_INTEGER + 1 })),
    ).toThrow()
  })
  test('增量时间倒退或早于创建时不降低展示时间', () => {
    expect(
      projectItemEvent(
        item(),
        delta({ occurredAt: '1969-12-31T23:59:59.000Z' }),
      ).updatedAt,
    ).toBe(1000)
  })
})

describe('Item 固定身份与载荷来源', () => {
  test.each(['profileId', 'threadId', 'turnId', 'itemId'] as const)(
    '拒绝跨 %s 更新和增量',
    (field) => {
      const value = item(payloads.assistant, { [field]: 'other', lastSeq: 8 })
      expect(() =>
        projectItemEvent(item(), full('item/updated', 8, value)),
      ).toThrow('范围不一致')
      expect(() =>
        projectItemEvent(item(), delta({ [field]: 'other' })),
      ).toThrow('范围不一致')
    },
  )
  test.each([{ createdAt: 900 }, { createdSeq: 2 }])(
    '完整载荷不能改写创建身份 %j',
    (changes) => {
      const fact = full(
        'item/updated',
        8,
        item(payloads.assistant, { ...changes, lastSeq: 8 }),
      )
      expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
      expect(() => projectItemEvent(item(), fact)).toThrow('固定字段')
    },
  )
  test('完整快照不能更换种类、原始用户输入或执行关联', () => {
    expect(() =>
      projectItemEvent(
        item(),
        full('item/updated', 8, item(payloads.user, { lastSeq: 8 })),
      ),
    ).toThrow('种类')
    expect(() =>
      projectItemEvent(
        item(payloads.user),
        full(
          'item/updated',
          8,
          item(
            { ...payloads.user, content: [{ type: 'text', text: '替换输入' }] },
            { lastSeq: 8 },
          ),
        ),
      ),
    ).toThrow('原用户输入')
    expect(() =>
      projectItemEvent(
        item(),
        full(
          'item/updated',
          8,
          item(payloads.assistant, { turnId: null, lastSeq: 8 }),
        ),
      ),
    ).toThrow('范围不一致')
  })
  test.each([
    'invocationId',
    'toolName',
    'argumentsDigest',
    'argumentsSummary',
  ] as const)('工具不能改写 %s', (field) => {
    const next = item({ ...payloads.tool, [field]: 'other' }, { lastSeq: 8 })
    expect(() =>
      projectItemEvent(item(payloads.tool), full('item/updated', 8, next)),
    ).toThrow('工具绑定')
  })
  test('工具未知可核对为成功，不将展示收敛当作派发或重试', () => {
    const unknown = item({
      ...payloads.tool,
      status: 'indeterminate',
      error: { code: 'UNKNOWN', message: '结果待核对' },
    })
    const known = item(
      {
        ...payloads.tool,
        status: 'succeeded',
        resultSummary: '已确认',
        artifactIds: ['artifact-test'],
      },
      { lastSeq: 8 },
    )
    expect(projectItemEvent(unknown, full('item/completed', 8, known))).toEqual(
      known,
    )
  })
  test('委派绑定可建立但不能替换或移除', () => {
    const delegation = {
      delegationId: 'delegation-test',
      targetAgentId: 'agent-test',
      childThreadId: 'child-thread',
      childTurnId: 'child-turn',
    }
    const bound = item({ ...payloads.tool, delegation }, { lastSeq: 8 })
    expect(
      projectItemEvent(item(payloads.tool), full('item/updated', 8, bound)),
    ).toEqual(bound)
    const removed = item(payloads.tool, { lastSeq: 10 })
    expect(() =>
      projectItemEvent(bound, full('item/updated', 10, removed)),
    ).toThrow('移除')
    const changed = item(
      { ...payloads.tool, delegation: { ...delegation, childTurnId: 'other' } },
      { lastSeq: 10 },
    )
    expect(() =>
      projectItemEvent(bound, full('item/updated', 10, changed)),
    ).toThrow('原绑定')
  })
  test.each([
    'invocationId',
    'argumentsDigest',
    'policyRevision',
    'reason',
    'expiresAt',
    'delegationId',
  ] as const)('审批原请求 %s 不可改写', (field) => {
    const request = {
      ...payloads.approval.request,
      [field]: field === 'expiresAt' ? 4000 : 'other',
    }
    const next = item({ ...payloads.approval, request }, { lastSeq: 8 })
    expect(() =>
      projectItemEvent(item(payloads.approval), full('item/updated', 8, next)),
    ).toThrow('原绑定')
  })
  test('决定卡保留原请求、首次凭据，不能修改决定或重开', () => {
    const value = decided()
    const result = projectItemEvent(
      item(payloads.approval),
      full('item/completed', 6, value),
    )
    expect(result).toEqual(value)
    expect(() =>
      projectItemEvent(
        value,
        full('item/updated', 8, item(payloads.approval, { lastSeq: 8 })),
      ),
    ).toThrow('已结束审批卡')
    if (value.payload.type !== 'approval' || value.payload.resolution === null)
      throw new Error('测试夹具错误')
    const altered = {
      ...value,
      lastSeq: 8,
      payload: {
        ...value.payload,
        resolution: {
          ...value.payload.resolution,
          decision: 'reject' as const,
        },
      },
    }
    expect(() =>
      projectItemEvent(value, full('item/updated', 8, altered)),
    ).toThrow('原绑定')
  })
  test.each([
    {
      before: payloads.compaction,
      after: { ...payloads.compaction, projectorVersion: 2 },
    },
    {
      before: payloads.expert,
      after: { ...payloads.expert, remoteTaskBindingId: 'other' },
    },
    {
      before: payloads.artifact,
      after: { ...payloads.artifact, artifactId: 'other' },
    },
  ])('不能替换 $before.type 的持久来源', ({ before, after }) => {
    expect(() =>
      projectItemEvent(
        item(before),
        full('item/updated', 8, item(after, { lastSeq: 8 })),
      ),
    ).toThrow('不能改变')
  })
})

describe('Item 严格输入与独立副本', () => {
  test.each(['current', 'event'] as const)(
    '%s 的 getter 被拒绝且不执行',
    (target) => {
      let calls = 0
      const inputs = { current: item(), event: delta() }
      Object.defineProperty(
        inputs[target],
        target === 'current' ? 'payload' : 'type',
        {
          enumerable: true,
          get() {
            calls += 1
            return undefined
          },
        },
      )
      expect(() => unchecked(inputs.current, inputs.event)).toThrow()
      expect(calls).toBe(0)
    },
  )
  test('拒绝其他已知事件、未知类型与未来版本', () => {
    const other = {
      ...delta(),
      type: 'delegation/created',
      payload: {
        invocationId: 'invocation-test',
        delegation: {
          delegationId: 'delegation-test',
          targetAgentId: 'agent-test',
          childThreadId: 'child-thread',
          childTurnId: 'child-turn',
        },
      },
    }
    expect(HarnessLifecycleEventSchema.safeParse(other).success).toBe(true)
    expect(() => unchecked(item(), other)).toThrow('四类 Item')
    expect(() =>
      unchecked(item(), { ...delta(), type: 'item/future' }),
    ).toThrow()
    expect(() => unchecked(item(), { ...delta(), schemaVersion: 2 })).toThrow()
  })
  test('拒绝未知字段、隐藏属性、非法原型与非法旧记录', () => {
    expect(() => unchecked(item(), { ...delta(), extra: true })).toThrow()
    expect(() =>
      unchecked(
        item(),
        Object.defineProperty(delta(), 'hidden', { value: true }),
      ),
    ).toThrow()
    expect(() =>
      unchecked(item(), Object.setPrototypeOf(delta(), { inherited: true })),
    ).toThrow()
    expect(() => unchecked({ ...item(), lastSeq: NaN }, delta())).toThrow()
    expect(() => unchecked({ ...item(), extra: true }, delta())).toThrow()
  })
  test('冻结输入与嵌套只读数组可消费，输出不共享引用', () => {
    const payload = {
      ...payloads.tool,
      artifactIds: ['artifact-test'],
      status: 'succeeded' as const,
      resultSummary: '结果',
    }
    const value = item(payload)
    Object.freeze(payload.artifactIds)
    Object.freeze(value.payload)
    Object.freeze(value)
    const fact = full('item/created', 3, value)
    Object.freeze(fact.payload)
    Object.freeze(fact)
    const readonlyFact = {
      ...fact,
      payload: {
        item: {
          ...value,
          payload: {
            ...payload,
            artifactIds: payload.artifactIds as readonly string[],
          },
        },
      },
    }
    const result = projectItemEvent(null, readonlyFact)
    expect(result).toEqual(value)
    if (result.payload.type !== 'tool_call') throw new Error('测试夹具错误')
    result.payload.artifactIds.push('new')
    expect(value.payload).toEqual(payload)
    expect(payload.artifactIds).toEqual(['artifact-test'])
  })
  test('增量输出独立，公开签名直接返回 protocol ThreadItem', () => {
    const before = item()
    const fact = delta()
    const result = projectItemEvent(before, fact)
    expect(result.payload).not.toBe(before.payload)
    expect(fact.payload.delta).toBe('文')
    expectTypeOf(projectItemEvent).returns.toEqualTypeOf<ThreadItem>()
    expectTypeOf<ItemTextDeltaEvent>().toExtend<ItemProjectionEvent>()
  })
})
