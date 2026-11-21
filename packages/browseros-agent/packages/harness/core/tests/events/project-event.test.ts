import { describe, expect, expectTypeOf, test } from 'bun:test'
import type { ThreadProjectionCheckpoint } from '@browseros/harness-core-api/ports/persistence'
import type {
  ItemPayload,
  ThreadItem,
} from '@browseros/harness-protocol/app/item'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { Turn } from '@browseros/harness-protocol/app/turn'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../src/events/project-event'
import type { ItemProjectionEvent } from '../../src/events/projectors/item-projector'
import type { TurnProjectionEvent } from '../../src/events/projectors/turn-projector'

/** 固定可信测试范围，不代表已建立认证或写权限。 */
const range = { profileId: 'profile-test', threadId: 'thread-test' }
const thread: Thread = {
  ...range,
  agentDefinitionId: 'agent-test',
  driver: 'native-loop',
  title: '',
  archived: false,
  origin: { type: 'root' },
  createdAt: 1000,
  updatedAt: 1000,
}

/** 全部序号和时间显式控制，不依赖系统时钟。 */
function envelope(seq: number) {
  return {
    ...range,
    schemaVersion: 1 as const,
    eventId: `event-${seq}`,
    seq,
    occurredAt: '1970-01-01T00:00:02.000Z',
  }
}
function created() {
  return {
    ...envelope(1),
    type: 'thread/created' as const,
    payload: { thread: structuredClone(thread) },
  }
}

/** Turn 前态在检查点中只存 DTO，全流边界由入口统一补入。 */
function turn(changes: Partial<Turn> = {}): Turn {
  return {
    threadId: range.threadId,
    turnId: 'turn-1',
    clientRequestId: 'request-1',
    driver: 'native-loop',
    status: 'created',
    acceptedSeq: 2,
    createdAt: 1000,
    startedAt: null,
    completedAt: null,
    error: null,
    ...changes,
  }
}
function turnFact(
  type: TurnProjectionEvent['type'],
  seq: number,
  value = turn(),
): TurnProjectionEvent {
  return {
    ...envelope(seq),
    type,
    turnId: value.turnId,
    payload: { turn: value },
  }
}

/** 公共 Item 不存储完整模型历史或私有调用授权。 */
function item(
  payload: ItemPayload = {
    type: 'assistant_message',
    status: 'in_progress',
    text: '',
  },
  changes: Partial<ThreadItem> = {},
): ThreadItem {
  return {
    ...range,
    turnId: 'turn-1',
    itemId: 'item-1',
    createdAt: 1000,
    updatedAt: 1000,
    createdSeq: 3,
    lastSeq: 3,
    payload,
    ...changes,
  }
}
function itemFact(
  type: 'item/created' | 'item/updated' | 'item/completed',
  seq: number,
  value = item(),
): ItemProjectionEvent {
  return {
    ...envelope(seq),
    type,
    itemId: value.itemId,
    ...(value.turnId === null ? {} : { turnId: value.turnId }),
    payload: { item: value },
  }
}
function delta(seq = 4, previousSeq = 3) {
  return {
    ...envelope(seq),
    type: 'item/text_delta' as const,
    turnId: 'turn-1',
    itemId: 'item-1',
    payload: { previousSeq, textOffset: 0, delta: 'A😀' },
  }
}

/** 从真实前缀得到可用于恢复测试的完整公共检查点。 */
function accepted(): ThreadProjectionCheckpoint {
  return projectEvent(
    projectEvent(null, created()),
    turnFact('turn/created', 2),
  )
}
function withItem(): ThreadProjectionCheckpoint {
  return projectEvent(accepted(), itemFact('item/created', 3))
}

/** 不将坏输入强制断言成已验证的 DTO。 */
function unchecked(current: unknown, fact: unknown): unknown {
  return Reflect.apply(projectEvent, undefined, [current, fact])
}

/** 审批与工具引用样例只用于公共关联核对。 */
const request = {
  ...range,
  turnId: 'turn-1',
  approvalId: 'approval-1',
  invocationId: 'invocation-1',
  toolName: 'tool-test',
  reason: '确认操作',
  argumentsDigest: 'digest-1',
  argumentsSummary: '',
  resourceScopeSummary: '测试资源',
  policyRevision: 'policy-1',
  requestedAt: 1000,
  expiresAt: 3000,
}
const delegation = {
  delegationId: 'delegation-1',
  targetAgentId: 'agent-child',
  childThreadId: 'thread-child',
  childTurnId: 'turn-child',
}
const tool: ItemPayload = {
  type: 'tool_call',
  invocationId: 'invocation-1',
  toolName: 'tool-test',
  argumentsDigest: 'digest-1',
  argumentsSummary: '',
  status: 'prepared',
  resultSummary: null,
  error: null,
  artifactIds: [],
}

function approvalState(): ThreadProjectionCheckpoint {
  return projectEvent(
    accepted(),
    itemFact(
      'item/created',
      3,
      item({ type: 'approval', status: 'pending', request, resolution: null }),
    ),
  )
}
function domainFacts(): HarnessLifecycleEvent[] {
  const base = { ...envelope(4), turnId: 'turn-1', itemId: 'item-1' }
  return [
    { ...base, type: 'approval/requested', payload: { approval: request } },
    {
      ...base,
      type: 'approval/expired',
      occurredAt: '1970-01-01T00:00:03.000Z',
      payload: { approval: request },
    },
    { ...base, type: 'approval/cancelled', payload: { approval: request } },
    {
      ...base,
      type: 'approval/decided',
      payload: {
        result: {
          approvalId: request.approvalId,
          threadId: range.threadId,
          turnId: request.turnId,
          invocationId: request.invocationId,
          decision: 'approve_once',
          status: 'recorded',
          decidedAt: 2000,
          decidedSeq: 4,
        },
      },
    },
    {
      ...base,
      type: 'delegation/created',
      payload: { invocationId: 'invocation-1', delegation },
    },
    {
      ...base,
      type: 'delegation/settled',
      payload: {
        invocationId: 'invocation-1',
        delegation,
        status: 'interrupted',
        childThroughSeq: 1000,
        summary: '子执行中断',
        error: null,
        unresolved: ['结果未知'],
      },
    },
  ]
}

describe('统一投影与全流边界', () => {
  test('创建返回独立且版本明确的完整公共检查点', () => {
    const fact = created()
    const result = projectEvent(null, fact)
    expect(result).toEqual({
      projectorVersion: CORE_PROJECTOR_VERSION,
      snapshot: { thread, activeTurnId: null, throughSeq: 1 },
      turns: [],
      items: [],
    })
    expect(result.snapshot.thread).not.toBe(fact.payload.thread)
  })
  test('接纳、穿插 Item、首次开始、文本完成与 Turn 结算共享完整水位', () => {
    const initial = withItem()
    const streamed = projectEvent(initial, delta())
    const running = projectEvent(
      streamed,
      turnFact('turn/started', 5, turn({ status: 'running', startedAt: 1500 })),
    )
    const completed = projectEvent(
      running,
      itemFact(
        'item/completed',
        6,
        item(
          { type: 'assistant_message', status: 'completed', text: '最终文本' },
          { lastSeq: 6, updatedAt: 2000 },
        ),
      ),
    )
    const settled = projectEvent(
      completed,
      turnFact(
        'turn/settled',
        7,
        turn({ status: 'completed', startedAt: 1500, completedAt: 2000 }),
      ),
    )
    expect(initial.snapshot.throughSeq).toBe(3)
    expect(streamed.items[0]?.payload).toEqual({
      type: 'assistant_message',
      status: 'in_progress',
      text: 'A😀',
    })
    expect(running.snapshot.activeTurnId).toBe('turn-1')
    expect(completed.items[0]?.lastSeq).toBe(6)
    expect(settled.snapshot.throughSeq).toBe(7)
    expect(settled.snapshot.activeTurnId).toBeNull()
    expect(settled.turns[0]?.status).toBe('completed')
    expect(settled.items[0]?.payload).toEqual({
      type: 'assistant_message',
      status: 'completed',
      text: '最终文本',
    })
  })
  test('取消不因中间 Item 事实释放槽位，收尾后才允许新身份接纳', () => {
    const cancelling = projectEvent(
      withItem(),
      turnFact('turn/status_changed', 4, turn({ status: 'cancelling' })),
    )
    const updated = projectEvent(
      cancelling,
      itemFact(
        'item/updated',
        5,
        item(
          {
            type: 'assistant_message',
            status: 'interrupted',
            text: '部分输出',
          },
          { lastSeq: 5 },
        ),
      ),
    )
    expect(updated.snapshot.activeTurnId).toBe('turn-1')
    expect(() =>
      projectEvent(
        updated,
        turnFact(
          'turn/created',
          6,
          turn({
            turnId: 'turn-2',
            clientRequestId: 'request-2',
            acceptedSeq: 6,
          }),
        ),
      ),
    ).toThrow('活跃 Turn')
    const stopped = projectEvent(
      updated,
      turnFact(
        'turn/settled',
        6,
        turn({ status: 'cancelled', completedAt: 2000 }),
      ),
    )
    const next = projectEvent(
      stopped,
      turnFact(
        'turn/created',
        7,
        turn({
          turnId: 'turn-2',
          clientRequestId: 'request-2',
          acceptedSeq: 7,
        }),
      ),
    )
    expect(next.snapshot.activeTurnId).toBe('turn-2')
    expect(next.turns.map((value) => value.status)).toEqual([
      'cancelled',
      'created',
    ])
    expect(next.items[0]?.lastSeq).toBe(5)
  })
  test('拒绝复用已结算 Turn 或 clientRequestId，前态不受失败影响', () => {
    const stopped = projectEvent(
      accepted(),
      turnFact(
        'turn/settled',
        3,
        turn({ status: 'interrupted', completedAt: 2000 }),
      ),
    )
    const before = structuredClone(stopped)
    expect(() =>
      projectEvent(
        stopped,
        turnFact('turn/created', 4, turn({ acceptedSeq: 4 })),
      ),
    ).toThrow('重复创建')
    expect(() =>
      projectEvent(
        stopped,
        turnFact('turn/created', 4, turn({ turnId: 'turn-2', acceptedSeq: 4 })),
      ),
    ).toThrow('接纳请求身份')
    expect(stopped).toEqual(before)
  })
  test('恢复已验证检查点后重放后缀与从头重放一致', () => {
    const checkpoint = withItem()
    const suffix: HarnessLifecycleEvent[] = [
      delta(),
      turnFact('turn/started', 5, turn({ status: 'running', startedAt: 1500 })),
    ]
    const continuous = suffix.reduce(projectEvent, checkpoint)
    const restored = suffix.reduce<ThreadProjectionCheckpoint>(
      (state, fact) => projectEvent(state, fact),
      JSON.parse(JSON.stringify(checkpoint)),
    )
    expect(restored).toEqual(continuous)
    expect(restored.turns[0]).not.toBe(checkpoint.turns[0])
    expect(restored.items[0]).not.toBe(checkpoint.items[0])
  })
  test('线程级原子 Item 无需虚构 Turn，Item 保持创建序号排序', () => {
    const initial = projectEvent(null, created())
    const first = item(
      { type: 'artifact_reference', artifactId: 'artifact-1', label: '附件' },
      { turnId: null, createdSeq: 2, lastSeq: 2 },
    )
    const a = projectEvent(initial, itemFact('item/created', 2, first))
    const b = projectEvent(
      a,
      itemFact(
        'item/created',
        3,
        item(
          { type: 'user_message', content: [{ type: 'text', text: '输入' }] },
          { itemId: 'item-2', turnId: null },
        ),
      ),
    )
    expect(b.turns).toEqual([])
    expect(b.items.map((value) => value.createdSeq)).toEqual([2, 3])
  })
  test('零水位暂存仅接受原元数据的 Thread 创建', () => {
    const initial = {
      projectorVersion: CORE_PROJECTOR_VERSION,
      snapshot: { thread, throughSeq: 0, activeTurnId: null },
      turns: [],
      items: [],
    }
    expect(projectEvent(initial, created())).toEqual(
      projectEvent(null, created()),
    )
    expect(() => projectEvent(initial, turnFact('turn/created', 2))).toThrow(
      '创建事实',
    )
  })
  test.each([3, 4, 6])('完整边界 4 拒绝重复、倒序或缺口 seq=%s', (seq) => {
    const current = projectEvent(withItem(), delta())
    expect(() =>
      projectEvent(
        current,
        turnFact(
          'turn/started',
          seq,
          turn({ status: 'running', startedAt: 1500 }),
        ),
      ),
    ).toThrow('连续')
  })
  test.each(['profileId', 'threadId'] as const)(
    '拒绝混入其他 %s 的事件',
    (field) => {
      expect(() =>
        unchecked(withItem(), { ...delta(), [field]: 'other' }),
      ).toThrow('范围不一致')
    },
  )
  test('后续 Item 校验失败也不能推进调用者 Thread 水位', () => {
    const current = withItem()
    const before = structuredClone(current)
    expect(() =>
      projectEvent(current, {
        ...delta(),
        payload: { previousSeq: 3, textOffset: 1, delta: 'x' },
      }),
    ).toThrow('UTF-16')
    expect(current).toEqual(before)
    expect(projectEvent(current, delta()).snapshot.throughSeq).toBe(4)
  })
  test('显式 Item 引用的 Turn 必须已经存在，不能补造', () => {
    const initial = projectEvent(null, created())
    const orphan = item(undefined, { createdSeq: 2, lastSeq: 2 })
    expect(() =>
      projectEvent(initial, itemFact('item/created', 2, orphan)),
    ).toThrow('Turn 尚不存在')
    expect(() => projectEvent(withItem(), delta(4, 2))).toThrow('上一事实')
  })
})

describe('审批和委派的显式分派', () => {
  test.each(domainFacts())(
    '$type 只推进公共 Thread，不改卡片或父 Turn',
    (fact) => {
      const state = fact.type.startsWith('approval/')
        ? approvalState()
        : projectEvent(
            accepted(),
            itemFact('item/created', 3, item({ ...tool, delegation })),
          )
      const next = projectEvent(state, fact)
      expect(next.snapshot.throughSeq).toBe(4)
      expect(next.snapshot.activeTurnId).toBe('turn-1')
      expect(next.turns).toEqual(state.turns)
      expect(next.items).toEqual(state.items)
    },
  )
  test('审批决定事实后由对应完整 Item 事实更新卡片', () => {
    const fact = domainFacts().find(
      (value) => value.type === 'approval/decided',
    )
    if (fact?.type !== 'approval/decided') throw new Error('测试夹具错误')
    const decided = projectEvent(approvalState(), fact)
    const after = item(
      {
        type: 'approval',
        status: 'decided',
        request,
        resolution: fact.payload.result,
      },
      { lastSeq: 5, updatedAt: 2000 },
    )
    expect(
      projectEvent(decided, itemFact('item/completed', 5, after)).items[0],
    ).toEqual(after)
  })
  test('缺失目标、错误卡片种类或调用绑定均拒绝', () => {
    const facts = domainFacts()
    const requested = facts[0]
    const delegated = facts[4]
    if (
      requested?.type !== 'approval/requested' ||
      delegated?.type !== 'delegation/created'
    )
      throw new Error('测试夹具错误')
    expect(() => projectEvent(accepted(), { ...requested, seq: 3 })).toThrow(
      '已存在',
    )
    expect(() => projectEvent(withItem(), requested)).toThrow('审批 Item')
    const toolState = projectEvent(
      accepted(),
      itemFact('item/created', 3, item(tool)),
    )
    expect(() =>
      projectEvent(toolState, {
        ...delegated,
        payload: { ...delegated.payload, invocationId: 'other' },
      }),
    ).toThrow('原工具调用')
    expect(() =>
      projectEvent(approvalState(), {
        ...requested,
        payload: { approval: { ...request, policyRevision: 'other' } },
      }),
    ).toThrow('原绑定')
    const bound = projectEvent(
      accepted(),
      itemFact('item/created', 3, item({ ...tool, delegation })),
    )
    expect(() =>
      projectEvent(bound, {
        ...delegated,
        payload: {
          ...delegated.payload,
          delegation: { ...delegation, childTurnId: 'other' },
        },
      }),
    ).toThrow('原绑定')
  })
  test.each([999, 3000])(
    '单条决定合法也必须核对原有效区间：%s',
    (decidedAt) => {
      const fact = domainFacts().find(
        (value) => value.type === 'approval/decided',
      )
      if (fact?.type !== 'approval/decided') throw new Error('测试夹具错误')
      const invalid = {
        ...fact,
        payload: { result: { ...fact.payload.result, decidedAt } },
      }
      expect(HarnessLifecycleEventSchema.safeParse(invalid).success).toBe(true)
      expect(() => projectEvent(approvalState(), invalid)).toThrow('有效区间')
    },
  )
  test('首次委派事实可以引用尚未带公开委派字段的原工具卡', () => {
    const fact = domainFacts()[4]
    if (fact === undefined) throw new Error('测试夹具错误')
    const state = projectEvent(
      accepted(),
      itemFact('item/created', 3, item(tool)),
    )
    expect(projectEvent(state, fact).items).toEqual(state.items)
  })
})

/** 分别覆盖重复内容与改绑内容，避免只拦截有明显字段差异的冲突。 */
const identityCollisions: {
  name: string
  first: ItemPayload
  second: ItemPayload
  identity: string
}[] = [
  {
    name: '同一调用的相同内容',
    first: tool,
    second: tool,
    identity: 'invocationId',
  },
  {
    name: '同一调用改换工具',
    first: tool,
    second: { ...tool, toolName: 'other-tool' },
    identity: 'invocationId',
  },
  {
    name: '同一调用改换参数',
    first: tool,
    second: { ...tool, argumentsDigest: 'other-digest' },
    identity: 'invocationId',
  },
  ...[
    { name: '同一审批的相同内容', nextRequest: request },
    {
      name: '同一审批改换调用',
      nextRequest: { ...request, invocationId: 'other-invocation' },
    },
    {
      name: '同一审批改换策略',
      nextRequest: { ...request, policyRevision: 'other-policy' },
    },
  ].map(({ name, nextRequest }) => ({
    name,
    first: {
      type: 'approval' as const,
      status: 'pending' as const,
      request,
      resolution: null,
    },
    second: {
      type: 'approval' as const,
      status: 'pending' as const,
      request: nextRequest,
      resolution: null,
    },
    identity: 'approvalId',
  })),
]

describe('跨 Item 的调用与审批身份', () => {
  test.each(identityCollisions)(
    '新卡片拒绝 $name，失败不推进水位',
    ({ first, second, identity }) => {
      const state = projectEvent(
        accepted(),
        itemFact('item/created', 3, item(first)),
      )
      const before = structuredClone(state)
      const collision = itemFact(
        'item/created',
        4,
        item(second, { itemId: 'item-2', createdSeq: 4, lastSeq: 4 }),
      )
      expect(HarnessLifecycleEventSchema.safeParse(collision).success).toBe(
        true,
      )
      expect(() => projectEvent(state, collision)).toThrow(identity)
      expect(state).toEqual(before)
      expect(state.snapshot.throughSeq).toBe(3)
    },
  )

  test.each(identityCollisions)(
    '加载检查点拒绝 $name，不能携带到后续事件',
    ({ first, second, identity }) => {
      const initial = projectEvent(
        accepted(),
        itemFact('item/created', 3, item(first)),
      )
      // 模拟已保存的坏检查点；各 DTO 均合法，冲突只存在于不同 Item 之间。
      const checkpoint: ThreadProjectionCheckpoint = {
        ...initial,
        snapshot: { ...initial.snapshot, throughSeq: 4 },
        items: [
          ...initial.items,
          item(second, { itemId: 'item-2', createdSeq: 4, lastSeq: 4 }),
        ],
      }
      const before = structuredClone(checkpoint)
      expect(() =>
        projectEvent(
          checkpoint,
          turnFact(
            'turn/started',
            5,
            turn({ status: 'running', startedAt: 1500 }),
          ),
        ),
      ).toThrow(identity)
      expect(checkpoint).toEqual(before)
    },
  )

  test('工具、审批的身份空间独立，多个新审批可引用同一调用并正常更新', () => {
    const toolState = projectEvent(
      accepted(),
      itemFact('item/created', 3, item(tool)),
    )
    const approval = {
      type: 'approval' as const,
      status: 'pending' as const,
      request: { ...request, approvalId: 'invocation-1' },
      resolution: null,
    }
    const firstCard = projectEvent(
      toolState,
      itemFact(
        'item/created',
        4,
        item(approval, { itemId: 'card-1', createdSeq: 4, lastSeq: 4 }),
      ),
    )
    const secondCard = projectEvent(
      firstCard,
      itemFact(
        'item/created',
        5,
        item(
          { ...approval, request: { ...request, approvalId: 'approval-2' } },
          { itemId: 'card-2', createdSeq: 5, lastSeq: 5 },
        ),
      ),
    )
    const updated = projectEvent(
      secondCard,
      itemFact(
        'item/updated',
        6,
        item({ ...tool, status: 'authorized' }, { lastSeq: 6 }),
      ),
    )
    const cardUpdated = projectEvent(
      updated,
      itemFact(
        'item/updated',
        7,
        item(
          { ...approval, status: 'cancelled' },
          { itemId: 'card-1', createdSeq: 4, lastSeq: 7 },
        ),
      ),
    )
    expect(cardUpdated.snapshot.throughSeq).toBe(7)
    expect(cardUpdated.items.map((value) => value.payload.type)).toEqual([
      'tool_call',
      'approval',
      'approval',
    ])
    expect(cardUpdated.items.map((value) => value.lastSeq)).toEqual([6, 7, 5])
    expect(toolState.items[0]?.lastSeq).toBe(3)
  })

  test('不同工具调用可以共存', () => {
    const a = projectEvent(accepted(), itemFact('item/created', 3, item(tool)))
    const b = projectEvent(
      a,
      itemFact(
        'item/created',
        4,
        item(
          { ...tool, invocationId: 'invocation-2', toolName: 'other-tool' },
          { itemId: 'tool-2', createdSeq: 4, lastSeq: 4 },
        ),
      ),
    )
    expect(b.items).toHaveLength(2)
    expect(b.snapshot.throughSeq).toBe(4)
  })

  test('工具已经完成且原 Turn 已结算，也不能在下一 Turn 复用调用身份', () => {
    const a = projectEvent(
      accepted(),
      itemFact(
        'item/created',
        3,
        item({ ...tool, status: 'succeeded', resultSummary: '已有结果' }),
      ),
    )
    const stopped = projectEvent(
      a,
      turnFact(
        'turn/settled',
        4,
        turn({ status: 'interrupted', completedAt: 2000 }),
      ),
    )
    const next = projectEvent(
      stopped,
      turnFact(
        'turn/created',
        5,
        turn({
          turnId: 'turn-2',
          clientRequestId: 'request-2',
          acceptedSeq: 5,
        }),
      ),
    )
    expect(() =>
      projectEvent(
        next,
        itemFact(
          'item/created',
          6,
          item(tool, {
            turnId: 'turn-2',
            itemId: 'tool-2',
            createdSeq: 6,
            lastSeq: 6,
          }),
        ),
      ),
    ).toThrow('invocationId')
    expect(next.snapshot.throughSeq).toBe(5)
    expect(next.items).toHaveLength(1)
  })
})

describe('检查点恢复边界与不变量', () => {
  test.each([0, 2, -1, Number.MAX_SAFE_INTEGER + 1])(
    '拒绝不支持的投影版本 %s',
    (projectorVersion) => {
      expect(() =>
        projectEvent({ ...withItem(), projectorVersion }, delta()),
      ).toThrow('投影算法版本')
    },
  )
  test.each(['snapshot', 'turns', 'items', 'projectorVersion'] as const)(
    '缺少 %s 时拒绝，不自动补默认值',
    (field) => {
      const value = Object.fromEntries(
        Object.entries(withItem()).filter(([key]) => key !== field),
      )
      expect(() => unchecked(value, delta())).toThrow()
    },
  )
  test('拒绝多个活跃执行、缺失活跃 Turn 或错误槽位', () => {
    const state = withItem()
    const other = turn({
      turnId: 'turn-2',
      clientRequestId: 'request-2',
      acceptedSeq: 3,
    })
    expect(() =>
      projectEvent({ ...state, turns: [turn(), other] }, delta()),
    ).toThrow('多个活跃')
    expect(() => projectEvent({ ...state, turns: [] }, delta())).toThrow(
      '活跃槽位',
    )
    expect(() =>
      projectEvent(
        { ...state, snapshot: { ...state.snapshot, activeTurnId: null } },
        delta(),
      ),
    ).toThrow('活跃槽位')
  })
  test.each([
    { threadId: 'other' },
    { driver: 'acp' as const },
    { acceptedSeq: 1 },
    { acceptedSeq: 4 },
  ])('拒绝检查点 Turn 的非法范围或边界 %j', (changes) => {
    expect(() =>
      projectEvent({ ...withItem(), turns: [turn(changes)] }, delta()),
    ).toThrow()
  })
  test('拒绝重复 Turn、接纳请求或创建事件身份', () => {
    const state = {
      ...withItem(),
      snapshot: { ...withItem().snapshot, throughSeq: 8 },
    }
    const old = turn({ status: 'interrupted', completedAt: 2000 })
    const duplicateRequest = turn({ turnId: 'turn-2', acceptedSeq: 4 })
    expect(() =>
      projectEvent({ ...state, turns: [old, duplicateRequest] }, delta(9)),
    ).toThrow('接纳身份')
    expect(() =>
      projectEvent({ ...state, turns: [old, turn()] }, delta(9)),
    ).toThrow('接纳身份')
    expect(() =>
      projectEvent(
        {
          ...state,
          turns: [
            old,
            turn({ turnId: 'turn-2', clientRequestId: 'request-2' }),
          ],
        },
        delta(9),
      ),
    ).toThrow('接纳身份')
  })
  test.each([
    { profileId: 'other' },
    { threadId: 'other' },
    { lastSeq: 4 },
    { createdSeq: 1 },
    { createdSeq: 2 },
    { turnId: 'missing-turn' },
  ])('拒绝检查点 Item 的非法关联或边界 %j', (changes) => {
    expect(() =>
      projectEvent(
        { ...withItem(), items: [item(undefined, changes)] },
        delta(),
      ),
    ).toThrow()
  })
  test('拒绝重复或倒序 Item，未排序检查点不能被静默排序修复', () => {
    const state = {
      ...withItem(),
      snapshot: { ...withItem().snapshot, throughSeq: 4 },
    }
    const second = item(undefined, {
      itemId: 'item-2',
      createdSeq: 4,
      lastSeq: 4,
    })
    expect(() =>
      projectEvent({ ...state, items: [second, item()] }, delta(5)),
    ).toThrow('顺序')
    expect(() =>
      projectEvent({ ...state, items: [item(), item()] }, delta(5)),
    ).toThrow('顺序')
  })
})

describe('统一入口的严格输入和纯函数行为', () => {
  test.each(['current', 'event', 'turn'] as const)(
    '%s 的 getter 被拒绝且不会执行',
    (target) => {
      let calls = 0
      const current = structuredClone(withItem())
      const fact = delta()
      const value =
        target === 'current'
          ? current
          : target === 'event'
            ? fact
            : current.turns[0]
      if (value === undefined) throw new Error('测试夹具错误')
      Object.defineProperty(
        value,
        target === 'current'
          ? 'snapshot'
          : target === 'event'
            ? 'type'
            : 'status',
        {
          enumerable: true,
          get() {
            calls += 1
            return undefined
          },
        },
      )
      expect(() => unchecked(current, fact)).toThrow()
      expect(calls).toBe(0)
    },
  )
  test('拒绝隐藏/额外字段、非法原型、稀疏数组、循环及未来格式', () => {
    const current = withItem()
    expect(() => unchecked({ ...current, extra: true }, delta())).toThrow()
    expect(() =>
      unchecked(
        Object.defineProperty({ ...current }, 'hidden', { value: true }),
        delta(),
      ),
    ).toThrow()
    expect(() =>
      unchecked(
        Object.setPrototypeOf({ ...current }, { inherited: true }),
        delta(),
      ),
    ).toThrow()
    expect(() =>
      unchecked({ ...current, items: new Array(1) }, delta()),
    ).toThrow()
    const cyclic: Record<string, unknown> = { ...current }
    cyclic.items = [cyclic]
    expect(() => unchecked(cyclic, delta())).toThrow()
    expect(() =>
      unchecked(current, { ...delta(), type: 'future/event' }),
    ).toThrow()
    expect(() => unchecked(current, { ...delta(), schemaVersion: 2 })).toThrow()
  })
  test('冻结输入可重放，未改变的记录也不共享可变引用', () => {
    const current = withItem()
    Object.freeze(current.turns[0])
    Object.freeze(current.turns)
    Object.freeze(current.items[0]?.payload)
    Object.freeze(current.items[0])
    Object.freeze(current.items)
    Object.freeze(current.snapshot.thread)
    Object.freeze(current.snapshot)
    Object.freeze(current)
    const fact = delta()
    Object.freeze(fact.payload)
    Object.freeze(fact)
    const result = projectEvent(current, fact)
    expect(result.turns).not.toBe(current.turns)
    expect(result.turns[0]).not.toBe(current.turns[0])
    expect(result.snapshot.thread).not.toBe(current.snapshot.thread)
    expect(result.items[0]?.payload).not.toBe(current.items[0]?.payload)
    expect(current.items[0]?.lastSeq).toBe(3)
    expectTypeOf(
      projectEvent,
    ).returns.toEqualTypeOf<ThreadProjectionCheckpoint>()
  })
})
