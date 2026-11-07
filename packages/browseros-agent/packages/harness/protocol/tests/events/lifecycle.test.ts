import { describe, expect, expectTypeOf, test } from 'bun:test'
import { ToolCallItemPayloadSchema } from '../../src/app/item'
import { TurnSchema, type TurnStatus } from '../../src/app/turn'
import { HarnessEventSchema } from '../../src/events/envelope'
import {
  ApprovalCancelledEventSchema,
  ApprovalDecidedEventSchema,
  ApprovalExpiredEventSchema,
  ApprovalRequestedEventSchema,
  DelegationCreatedEventSchema,
  DelegationSettledEventSchema,
  HARNESS_LIFECYCLE_EVENT_TYPES,
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
  type HarnessLifecycleEventType,
  HarnessLifecycleEventTypeSchema,
  ItemCompletedEventSchema,
  ItemCreatedEventSchema,
  ItemTextDeltaEventSchema,
  ItemUpdatedEventSchema,
  ThreadCreatedEventSchema,
  TurnCreatedEventSchema,
  TurnSettledEventSchema,
  type TurnStartedEvent,
  TurnStartedEventSchema,
  TurnStatusChangedEventSchema,
} from '../../src/events/lifecycle'
import approvalFixtures from '../app/fixtures/approval.json'
import itemFixtures from '../app/fixtures/item.json'
import turnFixtures from '../app/fixtures/turn.json'
import fixtures from './fixtures/lifecycle.json'

/** fixtures 是独立的有效事实样例，不模拟整段运行或实际存储事务。 */
const variants = [
  { name: 'threadCreated', schema: ThreadCreatedEventSchema, scope: 'thread' },
  { name: 'turnCreated', schema: TurnCreatedEventSchema, scope: 'turn' },
  { name: 'turnStarted', schema: TurnStartedEventSchema, scope: 'turn' },
  {
    name: 'turnStatusChanged',
    schema: TurnStatusChangedEventSchema,
    scope: 'turn',
  },
  { name: 'turnSettled', schema: TurnSettledEventSchema, scope: 'turn' },
  { name: 'itemCreated', schema: ItemCreatedEventSchema, scope: 'item' },
  { name: 'itemUpdated', schema: ItemUpdatedEventSchema, scope: 'item' },
  { name: 'itemTextDelta', schema: ItemTextDeltaEventSchema, scope: 'item' },
  { name: 'itemCompleted', schema: ItemCompletedEventSchema, scope: 'item' },
  {
    name: 'approvalRequested',
    schema: ApprovalRequestedEventSchema,
    scope: 'item',
  },
  {
    name: 'approvalDecided',
    schema: ApprovalDecidedEventSchema,
    scope: 'item',
  },
  {
    name: 'approvalExpired',
    schema: ApprovalExpiredEventSchema,
    scope: 'item',
  },
  {
    name: 'approvalCancelled',
    schema: ApprovalCancelledEventSchema,
    scope: 'item',
  },
  {
    name: 'delegationCreated',
    schema: DelegationCreatedEventSchema,
    scope: 'item',
  },
  {
    name: 'delegationSettled',
    schema: DelegationSettledEventSchema,
    scope: 'item',
  },
] as const

for (const { name, schema, scope } of variants) {
  describe(`${name} 已知事实`, () => {
    const fixture = fixtures[name]

    test('具体 Schema、已知事件联合和基础格式均能 JSON 往返', () => {
      const before = structuredClone(fixture)
      const event = schema.parse(fixture)
      expect<unknown>(event).toEqual(before)
      expect<unknown>(
        HarnessLifecycleEventSchema.parse(JSON.parse(JSON.stringify(event))),
      ).toEqual(before)
      expect<unknown>(HarnessEventSchema.parse(event)).toEqual(before)
      expect(fixture).toEqual(before)
    })

    test.each([
      { schemaVersion: 2 },
      { seq: 0 },
      { type: 'unknown/control' },
      { payload: undefined },
      { payload: null },
      { jsonrpc: '2.0' },
    ])('拒绝错版、错名、载荷缺失及传输字段 %#', (changes) => {
      expect(schema.safeParse({ ...fixture, ...changes }).success).toBe(false)
      expect(
        HarnessLifecycleEventSchema.safeParse({ ...fixture, ...changes })
          .success,
      ).toBe(false)
    })

    test('执行关联按事件类别要求存在或省略', () => {
      if (scope === 'thread') {
        expect(schema.safeParse({ ...fixture, turnId: 'turn_1' }).success).toBe(
          false,
        )
        expect(schema.safeParse({ ...fixture, itemId: 'item_1' }).success).toBe(
          false,
        )
      } else if (scope === 'turn') {
        const withoutTurn: Record<string, unknown> = { ...fixture }
        delete withoutTurn.turnId
        expect(
          schema.safeParse({ ...fixture, turnId: undefined }).success,
        ).toBe(false)
        expect(schema.safeParse(withoutTurn).success).toBe(false)
        expect(schema.safeParse({ ...fixture, itemId: 'item_1' }).success).toBe(
          false,
        )
      } else {
        const input: Record<string, unknown> = { ...fixture }
        delete input.turnId
        expect(schema.safeParse(input).success).toBe(false)
        const withoutItem: Record<string, unknown> = { ...fixture }
        delete withoutItem.itemId
        expect(schema.safeParse(withoutItem).success).toBe(false)
      }
    })
  })
}

/** 事件集合封闭，格式可读不等于业务事件可安全应用。 */
describe('已知事件集合', () => {
  test('十五个名称各有具体 Schema 和有效样例', () => {
    const names = Object.values(HARNESS_LIFECYCLE_EVENT_TYPES)
    expect(names.length).toBe(15)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(variants.map(({ name }) => fixtures[name].type))).toEqual(
      new Set(names),
    )
    for (const name of names)
      expect(HarnessLifecycleEventTypeSchema.parse(name)).toBe(name)
  })

  test.each([
    'unknown/control',
    'turn/start',
    'approval/respond',
    'jobs/created',
  ])('不会把基础格式中的 %s 当成已知 Thread 事实', (type) => {
    const input = { ...fixtures.threadCreated, type }
    expect(HarnessEventSchema.safeParse(input).success).toBe(true)
    expect(HarnessLifecycleEventTypeSchema.safeParse(type).success).toBe(false)
    expect(HarnessLifecycleEventSchema.safeParse(input).success).toBe(false)
  })

  test('未知事件不能通过 ignorable 标记绕过', () => {
    expect(
      HarnessLifecycleEventSchema.safeParse({
        ...fixtures.threadCreated,
        type: 'unknown/control',
        ignorable: true,
      }).success,
    ).toBe(false)
  })
})

/** 测试先构造合法 Turn，避免状态标签测试被 DTO 的时间错误提前拒绝。 */
function turnWithStatus(status: TurnStatus) {
  const base = fixtures.turnStarted.payload.turn
  const terminal = ['completed', 'failed', 'cancelled', 'interrupted'].includes(
    status,
  )
  return TurnSchema.parse({
    ...base,
    status,
    startedAt: status === 'created' ? null : base.startedAt,
    completedAt: terminal ? base.createdAt + 2000 : null,
    error:
      status === 'failed'
        ? { code: 'DRIVER_FAILED', message: '执行失败' }
        : null,
  })
}

/** 执行标签区分接纳、首次运行、活跃变化与明确终态。 */
describe('Thread 与 Turn 事实', () => {
  test.each([
    { profileId: 'other-profile' },
    { threadId: 'other-thread' },
    { seq: 2 },
  ])('线程创建归属与首个序号必须一致 %#', (changes) => {
    expect(
      ThreadCreatedEventSchema.safeParse({
        ...fixtures.threadCreated,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each([
    {
      status: 'created',
      created: true,
      started: false,
      active: false,
      settled: false,
    },
    {
      status: 'running',
      created: false,
      started: true,
      active: true,
      settled: false,
    },
    {
      status: 'waiting_approval',
      created: false,
      started: false,
      active: true,
      settled: false,
    },
    {
      status: 'waiting_remote',
      created: false,
      started: false,
      active: true,
      settled: false,
    },
    {
      status: 'cancelling',
      created: false,
      started: false,
      active: true,
      settled: false,
    },
    {
      status: 'completed',
      created: false,
      started: false,
      active: false,
      settled: true,
    },
    {
      status: 'failed',
      created: false,
      started: false,
      active: false,
      settled: true,
    },
    {
      status: 'cancelled',
      created: false,
      started: false,
      active: false,
      settled: true,
    },
    {
      status: 'interrupted',
      created: false,
      started: false,
      active: false,
      settled: true,
    },
  ] as const)(
    '$status 只属于对应的执行事件类别',
    ({ status, created, started, active, settled }) => {
      const payload = { turn: turnWithStatus(status) }
      expect(
        TurnCreatedEventSchema.safeParse({ ...fixtures.turnCreated, payload })
          .success,
      ).toBe(created)
      expect(
        TurnStartedEventSchema.safeParse({ ...fixtures.turnStarted, payload })
          .success,
      ).toBe(started)
      expect(
        TurnStatusChangedEventSchema.safeParse({
          ...fixtures.turnStatusChanged,
          payload,
        }).success,
      ).toBe(active)
      expect(
        TurnSettledEventSchema.safeParse({ ...fixtures.turnSettled, payload })
          .success,
      ).toBe(settled)
    },
  )

  test.each([{ threadId: 'other-thread' }, { turnId: 'other-turn' }])(
    '执行事实不能串用其他目标 %#',
    (changes) => {
      for (const { schema, name } of variants.filter(
        ({ scope }) => scope === 'turn',
      )) {
        expect(
          schema.safeParse({ ...fixtures[name], ...changes }).success,
        ).toBe(false)
      }
    },
  )

  test('接纳凭据对应创建序号，后续事实必须使用更大的序号', () => {
    expect(TurnCreatedEventSchema.parse(fixtures.turnCreated).seq).toBe(
      turnFixtures.start.response.result.acceptedSeq,
    )
    expect(
      TurnCreatedEventSchema.safeParse({ ...fixtures.turnCreated, seq: 13 })
        .success,
    ).toBe(false)
    for (const [schema, fixture] of [
      [TurnStartedEventSchema, fixtures.turnStarted],
      [TurnStatusChangedEventSchema, fixtures.turnStatusChanged],
      [TurnSettledEventSchema, fixtures.turnSettled],
    ] as const) {
      expect(
        schema.safeParse({ ...fixture, seq: fixture.payload.turn.acceptedSeq })
          .success,
      ).toBe(false)
    }
  })

  test('驱动开始前失败仍能提交明确结算事实', () => {
    const turn = { ...turnWithStatus('failed'), startedAt: null }
    expect(
      TurnSettledEventSchema.parse({
        ...fixtures.turnSettled,
        payload: { turn },
      }).payload.turn.startedAt,
    ).toBeNull()
  })
})

/** 完整 Item 绑定自身身份及投影序号，文本增量另有明确接续信息。 */
describe('Item 快照与文本增量', () => {
  test.each(['profileId', 'threadId', 'turnId', 'itemId'])(
    '完整 Item 必须匹配 envelope 的 %s',
    (field) => {
      expect(
        ItemCreatedEventSchema.safeParse({
          ...fixtures.itemCreated,
          [field]: 'other-target',
        }).success,
      ).toBe(false)
    },
  )

  test('允许无真实 Turn 的历史用户消息，同时要求 envelope 省略 turnId', () => {
    const { turnId: _turnId, ...event } = fixtures.itemCreated
    const payload = {
      item: {
        ...fixtures.itemCreated.payload.item,
        turnId: null,
        payload: itemFixtures.payloads.userMessage,
      },
    }
    expect(
      ItemCreatedEventSchema.parse({ ...event, payload }).turnId,
    ).toBeUndefined()
    expect(
      ItemCreatedEventSchema.safeParse({ ...fixtures.itemCreated, payload })
        .success,
    ).toBe(false)
  })

  test('创建和更新不能互换，完整 Item 必须应用到自身事件序号', () => {
    expect(
      ItemCreatedEventSchema.safeParse({
        ...fixtures.itemUpdated,
        type: 'item/created',
      }).success,
    ).toBe(false)
    expect(
      ItemUpdatedEventSchema.safeParse({
        ...fixtures.itemCreated,
        type: 'item/updated',
      }).success,
    ).toBe(false)
    expect(
      ItemUpdatedEventSchema.safeParse({ ...fixtures.itemUpdated, seq: 18 })
        .success,
    ).toBe(false)
    expect(
      ItemCompletedEventSchema.safeParse({ ...fixtures.itemCompleted, seq: 17 })
        .success,
    ).toBe(false)
  })

  test.each(['in_progress', 'completed', 'interrupted'])(
    '完整助手文本的 %s 状态决定是否已收敛',
    (status) => {
      const payload = {
        item: {
          ...fixtures.itemCompleted.payload.item,
          payload: { ...fixtures.itemCompleted.payload.item.payload, status },
        },
      }
      expect(
        ItemCompletedEventSchema.safeParse({
          ...fixtures.itemCompleted,
          payload,
        }).success,
      ).toBe(status !== 'in_progress')
    },
  )

  test.each([
    { status: 'prepared', complete: false },
    { status: 'authorized', complete: false },
    { status: 'dispatched', complete: false },
    { status: 'succeeded', complete: true },
    { status: 'failed', complete: true },
    { status: 'cancelled', complete: true },
    { status: 'indeterminate', complete: true },
  ])('工具 $status 收敛不等同工具成功', ({ status, complete }) => {
    const tool = ToolCallItemPayloadSchema.parse({
      ...itemFixtures.payloads.toolCall,
      status,
      resultSummary: status === 'succeeded' ? 'ok' : null,
      error: ['failed', 'indeterminate'].includes(status)
        ? { code: 'TOOL_RESULT', message: '失败或结果未知' }
        : null,
    })
    const payload = {
      item: {
        ...fixtures.itemCompleted.payload.item,
        itemId: 'item_tool_1',
        payload: tool,
      },
    }
    expect(
      ItemCompletedEventSchema.safeParse({
        ...fixtures.itemCompleted,
        itemId: 'item_tool_1',
        payload,
      }).success,
    ).toBe(complete)
  })

  test('待决审批卡不能被 Item 完成事件伪报为已收敛', () => {
    const payload = {
      item: {
        ...fixtures.itemCompleted.payload.item,
        payload: itemFixtures.payloads.approval,
      },
    }
    expect(
      ItemCompletedEventSchema.safeParse({ ...fixtures.itemCompleted, payload })
        .success,
    ).toBe(false)
  })

  test.each([
    { previousSeq: 0 },
    { previousSeq: fixtures.itemTextDelta.seq },
    { previousSeq: fixtures.itemTextDelta.seq + 1 },
    { textOffset: -1 },
    { textOffset: 0.5 },
    { textOffset: Number.MAX_SAFE_INTEGER + 1 },
    { delta: '' },
    { delta: null },
    { text: 'replacement' },
  ])('文本增量拒绝错误位置、空增量和未定义替换字段 %#', (changes) => {
    expect(
      ItemTextDeltaEventSchema.safeParse({
        ...fixtures.itemTextDelta,
        payload: { ...fixtures.itemTextDelta.payload, ...changes },
      }).success,
    ).toBe(false)
  })

  test('Item 的接续序号不要求与 Thread 中相邻事件相等', () => {
    expect(
      ItemTextDeltaEventSchema.parse({ ...fixtures.itemTextDelta, seq: 99 })
        .payload.previousSeq,
    ).toBe(13)
  })

  test('UTF-16 位置与完整文本收敛约定一致，不以字节或码点数量计数', () => {
    const first = ItemTextDeltaEventSchema.parse(fixtures.itemTextDelta)
    const second = ItemTextDeltaEventSchema.parse({
      ...fixtures.itemTextDelta,
      eventId: 'delta_15',
      seq: 15,
      payload: { previousSeq: 14, textOffset: 3, delta: '!' },
    })
    const complete = ItemCompletedEventSchema.parse(fixtures.itemCompleted)
    expect(first.payload.delta.length).toBe(3)
    expect(second.payload.textOffset).toBe(first.payload.delta.length)
    expect(second.payload.previousSeq).toBe(first.seq)
    if (complete.payload.item.payload.type !== 'assistant_message')
      throw new Error('Expected assistant text')
    expect(complete.payload.item.payload.text).toBe(
      first.payload.delta + second.payload.delta,
    )
  })
})

/** 决定与待决数据分别沿用现有审批协议，历史状态仍由审批服务核对。 */
describe('审批事实', () => {
  test.each([
    { name: 'approvalRequested', schema: ApprovalRequestedEventSchema },
    { name: 'approvalExpired', schema: ApprovalExpiredEventSchema },
    { name: 'approvalCancelled', schema: ApprovalCancelledEventSchema },
  ] as const)('$name 核对实际 Profile/Thread/Turn', ({ name, schema }) => {
    for (const field of ['profileId', 'threadId', 'turnId']) {
      expect(
        schema.safeParse({ ...fixtures[name], [field]: 'other-target' })
          .success,
      ).toBe(false)
    }
  })

  test.each(['approve_once', 'reject'])(
    '决定 %s 都是持久事实，不表示工具已执行',
    (decision) => {
      const event = ApprovalDecidedEventSchema.parse({
        ...fixtures.approvalDecided,
        payload: {
          result: { ...fixtures.approvalDecided.payload.result, decision },
        },
      })
      expect(event.payload.result.status).toBe('recorded')
      expect(event.payload.result.decision).toBe(decision)
      expect(event.seq).toBe(approvalFixtures.response.result.decidedSeq)
    },
  )

  test.each([
    { threadId: 'other-thread' },
    { turnId: 'other-turn' },
    { seq: 21 },
  ])('决定的目标或序号不能与原凭据冲突 %#', (changes) => {
    expect(
      ApprovalDecidedEventSchema.safeParse({
        ...fixtures.approvalDecided,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('过期不能早于截止时间，也不隐式提交一个用户决定', () => {
    const event = fixtures.approvalExpired
    const expiresAt = event.payload.approval.expiresAt
    expect(
      ApprovalExpiredEventSchema.safeParse({
        ...event,
        occurredAt: new Date(expiresAt - 1).toISOString(),
      }).success,
    ).toBe(false)
    expect(
      ApprovalExpiredEventSchema.parse({
        ...event,
        occurredAt: new Date(expiresAt).toISOString(),
      }).type,
    ).toBe('approval/expired')
    expect(
      ApprovalCancelledEventSchema.safeParse({
        ...fixtures.approvalCancelled,
        payload: { ...fixtures.approvalCancelled.payload, decision: 'reject' },
      }).success,
    ).toBe(false)
  })
})

/** 父子事件游标和运行状态分别管理，不把父流当作子执行事实来源。 */
describe('本地委派事实', () => {
  test.each([{ childThreadId: 'thr_1' }, { childTurnId: 'turn_1' }])(
    '父子不能复用执行身份 %#',
    (changes) => {
      for (const [schema, event] of [
        [DelegationCreatedEventSchema, fixtures.delegationCreated],
        [DelegationSettledEventSchema, fixtures.delegationSettled],
      ] as const) {
        expect(
          schema.safeParse({
            ...event,
            payload: {
              ...event.payload,
              delegation: { ...event.payload.delegation, ...changes },
            },
          }).success,
        ).toBe(false)
      }
    },
  )

  test.each([3, 100])(
    '合法子游标 %s 无需与父流 seq 比大小',
    (childThroughSeq) => {
      const event = DelegationSettledEventSchema.parse({
        ...fixtures.delegationSettled,
        payload: { ...fixtures.delegationSettled.payload, childThroughSeq },
      })
      expect(event.payload.childThroughSeq).toBe(childThroughSeq)
      expect(event.seq).toBe(30)
    },
  )

  test.each(['completed', 'failed', 'cancelled', 'interrupted'])(
    '保留子 Turn 的 %s 终态',
    (status) => {
      const payload = {
        ...fixtures.delegationSettled.payload,
        status,
        error:
          status === 'failed'
            ? { code: 'CHILD_FAILED', message: '子执行失败' }
            : null,
      }
      expect(
        DelegationSettledEventSchema.parse({
          ...fixtures.delegationSettled,
          payload,
        }).payload.status,
      ).toBe(status)
    },
  )

  test.each([
    { status: 'running' },
    { status: 'cancelling' },
    { status: 'failed', error: null },
    { error: { code: 'ERROR', message: 'not-completed' } },
    { childThroughSeq: 0 },
    { unresolved: [''] },
    { grants: ['browser.write'] },
    { transcript: [] },
  ])('拒绝伪造子终态、错误摘要及越界载荷 %#', (changes) => {
    expect(
      DelegationSettledEventSchema.safeParse({
        ...fixtures.delegationSettled,
        payload: { ...fixtures.delegationSettled.payload, ...changes },
      }).success,
    ).toBe(false)
  })

  test('异常中断保留未知副作用事项，不宣告已回滚', () => {
    const payload = {
      ...fixtures.delegationSettled.payload,
      status: 'interrupted',
      error: { code: 'RESULT_INDETERMINATE', message: '子调用结果无法确认' },
      unresolved: ['核对已派发调用'],
    }
    expect(
      DelegationSettledEventSchema.parse({
        ...fixtures.delegationSettled,
        payload,
      }).payload.unresolved,
    ).toEqual(payload.unresolved)
  })
})

/** 已知事件联合保持 JSON 防护和按名称收窄的静态类型。 */
describe('生命周期 JSON 和类型边界', () => {
  test('在读取嵌套执行 getter 前拒绝数据', () => {
    let reads = 0
    const payload = { ...fixtures.turnStarted.payload }
    Object.defineProperty(payload, 'turn', {
      enumerable: true,
      get() {
        reads += 1
        return fixtures.turnStarted.payload.turn
      },
    })
    const event = { ...fixtures.turnStarted, payload }
    expect(TurnStartedEventSchema.safeParse(event).success).toBe(false)
    expect(HarnessLifecycleEventSchema.safeParse(event).success).toBe(false)
    expect(reads).toBe(0)
  })

  test('事件名称收窄载荷，必填 Turn 关联保留 string 类型', () => {
    const started: TurnStartedEvent = TurnStartedEventSchema.parse(
      fixtures.turnStarted,
    )
    expectTypeOf(started.turnId).toEqualTypeOf<string>()
    const event: HarnessLifecycleEvent = HarnessLifecycleEventSchema.parse(
      fixtures.itemTextDelta,
    )
    if (event.type === 'item/text_delta') {
      expectTypeOf(event.payload.delta).toEqualTypeOf<string>()
      expectTypeOf(event.itemId).toEqualTypeOf<string>()
      expect(event.payload.textOffset).toBe(0)
    }
    const type: HarnessLifecycleEventType =
      HarnessLifecycleEventTypeSchema.parse(event.type)
    expect(type).toBe(event.type)
  })
})
