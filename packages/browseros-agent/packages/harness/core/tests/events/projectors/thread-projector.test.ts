import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  type Thread,
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  type Turn,
  type TurnSnapshot,
  TurnTerminalStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  projectThreadEvent,
  type ThreadProjectionEvent,
} from '../../../src/events/projectors/thread-projector'
import {
  projectTurnEvent,
  type TurnProjectionEvent,
} from '../../../src/events/projectors/turn-projector'

/** 固定标签只服务于纯投影测试，不代表认证身份或数据库写权限。 */
const range = { profileId: 'profile-test', threadId: 'thread-test' }

/** 明确的初始元数据，活动时间与事实时间可以不同。 */
function thread(changes: Partial<Thread> = {}): Thread {
  return {
    ...range,
    agentDefinitionId: 'agent-test',
    driver: 'native-loop',
    title: '测试会话',
    archived: false,
    origin: { type: 'root' },
    createdAt: 1000,
    updatedAt: 1000,
    ...changes,
  }
}

/** 只有静态测试时间，不读取系统时钟或生成随机身份。 */
function envelope(seq: number, at = 2000) {
  return {
    ...range,
    schemaVersion: 1 as const,
    eventId: `event-${seq}`,
    seq,
    occurredAt: new Date(at).toISOString(),
  }
}

/** 创建事实支持 root 与内部 delegation，公共创建权限由后续服务核对。 */
function created(value = thread()) {
  return {
    ...envelope(1),
    profileId: value.profileId,
    threadId: value.threadId,
    type: 'thread/created' as const,
    payload: { thread: value },
  }
}

/** 返回一个已创建且可包含活跃执行的前态。 */
function snapshot(
  throughSeq = 3,
  activeTurnId: string | null = 'turn-1',
  changes: Partial<Thread> = {},
): ThreadSnapshot {
  return { thread: thread(changes), throughSeq, activeTurnId }
}

/** Turn DTO 保留本轮固定身份，便于复用真实 Turn 投影校验。 */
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

/** 构造本条 Turn 事实，而不是 Driver 进展。 */
function turnFact(
  type: TurnProjectionEvent['type'],
  seq: number,
  value: Turn,
): TurnProjectionEvent {
  return {
    ...envelope(seq),
    type,
    turnId: value.turnId,
    threadId: value.threadId,
    payload: { turn: value },
  }
}

/** 仓储读取时的 TurnSnapshot 必须携带当前 Thread 边界。 */
function prior(
  value = turn({ status: 'running', startedAt: 1100 }),
  throughSeq = 3,
): TurnSnapshot {
  return { turn: value, throughSeq }
}

/** 已知文本事实足以检查无关活动的水位推进，不在此验证 Item 历史。 */
function textFact(seq = 4, at = 2000) {
  return {
    ...envelope(seq, at),
    type: 'item/text_delta' as const,
    turnId: 'turn-1',
    itemId: 'item-test',
    payload: { previousSeq: 2, textOffset: 0, delta: 'A😀' },
  }
}

/** 覆盖所有非 Thread/Turn 事实；这些样例不是同一个有效领域历史。 */
function otherFacts(): HarnessLifecycleEvent[] {
  const base = { ...envelope(5, 5000), turnId: 'turn-1', itemId: 'item-test' }
  const item = {
    ...range,
    turnId: 'turn-1',
    itemId: 'item-test',
    createdAt: 1000,
    updatedAt: 2000,
    createdSeq: 3,
    lastSeq: 5,
    payload: { type: 'assistant_message', text: '', status: 'in_progress' },
  }
  const approval = {
    ...range,
    turnId: 'turn-1',
    approvalId: 'approval-test',
    invocationId: 'invocation-test',
    toolName: 'test/tool',
    reason: '测试审批',
    argumentsDigest: 'digest',
    argumentsSummary: '',
    resourceScopeSummary: '测试范围',
    policyRevision: 'policy-1',
    requestedAt: 1000,
    expiresAt: 4000,
  }
  const delegation = {
    delegationId: 'delegation-test',
    targetAgentId: 'browser',
    childThreadId: 'child-thread',
    childTurnId: 'child-turn',
  }
  return [
    {
      ...base,
      type: 'item/created',
      payload: { item: { ...item, createdSeq: 5 } },
    },
    { ...base, type: 'item/updated', payload: { item } },
    {
      ...base,
      type: 'item/text_delta',
      payload: { previousSeq: 3, textOffset: 0, delta: 'A' },
    },
    {
      ...base,
      type: 'item/completed',
      payload: {
        item: { ...item, payload: { ...item.payload, status: 'completed' } },
      },
    },
    { ...base, type: 'approval/requested', payload: { approval } },
    { ...base, type: 'approval/expired', payload: { approval } },
    { ...base, type: 'approval/cancelled', payload: { approval } },
    {
      ...base,
      type: 'approval/decided',
      payload: {
        result: {
          approvalId: approval.approvalId,
          threadId: range.threadId,
          turnId: 'turn-1',
          invocationId: approval.invocationId,
          decision: 'approve_once',
          status: 'recorded',
          decidedAt: 2000,
          decidedSeq: 5,
        },
      },
    },
    {
      ...base,
      type: 'delegation/created',
      payload: { invocationId: 'invocation-test', delegation },
    },
    {
      ...base,
      type: 'delegation/settled',
      payload: {
        invocationId: 'invocation-test',
        delegation,
        status: 'completed',
        childThroughSeq: 3,
        summary: '',
        error: null,
        unresolved: ['操作待核对'],
      },
    },
  ].map((fact) => HarnessLifecycleEventSchema.parse(fact))
}

/** 模拟 JavaScript/存储边界的坏输入，不用类型断言绕过编译。 */
function unchecked(
  current: unknown,
  fact: unknown,
  previousTurn: unknown = null,
): unknown {
  return Reflect.apply(projectThreadEvent, undefined, [
    current,
    fact,
    previousTurn,
  ])
}

describe('Thread 初始化与元数据', () => {
  test.each([
    { type: 'root' },
    {
      type: 'delegation',
      delegationId: 'delegation-test',
      parentThreadId: 'parent-thread',
    },
  ] as const)(
    '创建 $type Thread 保留事实元数据，建立空活跃槽位和水位 1',
    (origin) => {
      const fact = created(thread({ origin }))
      const result = projectThreadEvent(null, fact)
      expect(result).toEqual({
        thread: fact.payload.thread,
        activeTurnId: null,
        throughSeq: 1,
      })
      expect(result.thread.updatedAt).toBe(1000)
      expect(result.thread).not.toBe(fact.payload.thread)
      expect(ThreadSnapshotSchema.safeParse(result).success).toBe(true)
    },
  )

  test('支持同事务中的零水位行，来源字段顺序不影响相等性', () => {
    const staged = snapshot(0, null, {
      origin: {
        type: 'delegation',
        delegationId: 'd',
        parentThreadId: 'parent',
      },
    })
    const fact = created(
      thread({
        origin: {
          parentThreadId: 'parent',
          delegationId: 'd',
          type: 'delegation',
        },
      }),
    )
    expect(projectThreadEvent(staged, fact).throughSeq).toBe(1)
    expect(staged.throughSeq).toBe(0)
  })

  test.each([
    { name: 'threadId', changes: { threadId: 'other-thread' } },
    { name: 'profileId', changes: { profileId: 'other-profile' } },
    {
      name: 'agentDefinitionId',
      changes: { agentDefinitionId: 'other-agent' },
    },
    { name: 'driver', changes: { driver: 'acp' } },
    { name: 'title', changes: { title: '另一个标题' } },
    { name: 'archived', changes: { archived: true } },
    { name: 'createdAt', changes: { createdAt: 900 } },
    { name: 'updatedAt', changes: { updatedAt: 2000 } },
  ] as const)('创建不能覆盖暂存的 $name', ({ changes }) => {
    const fact = created(thread(changes))
    expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
    expect(() => projectThreadEvent(snapshot(0, null), fact)).toThrow(
      '暂存字段',
    )
  })

  test.each([
    { type: 'root' },
    { type: 'delegation', delegationId: 'other', parentThreadId: 'parent' },
    { type: 'delegation', delegationId: 'd', parentThreadId: 'other-parent' },
  ] as const)('创建不能改写暂存来源 $type', (origin) => {
    const staged = snapshot(0, null, {
      origin: {
        type: 'delegation',
        delegationId: 'd',
        parentThreadId: 'parent',
      },
    })
    expect(() =>
      projectThreadEvent(staged, created(thread({ origin }))),
    ).toThrow('暂存来源')
  })

  test('拒绝缺少创建前缀及重复创建', () => {
    expect(() => projectThreadEvent(null, textFact())).toThrow(
      '缺少 Thread 创建',
    )
    expect(() => projectThreadEvent(snapshot(0, null), textFact())).toThrow(
      '缺少 Thread 创建',
    )
    expect(() => projectThreadEvent(snapshot(), created())).toThrow('重复创建')
  })
})

describe('Thread 活跃槽位与 Turn 校验', () => {
  test('接纳、非 Turn 插入、开始、等待、取消、结算和下一轮可连续投影', () => {
    let current: ThreadSnapshot | null = null
    let currentTurn: TurnSnapshot | null = null
    const input = {
      ...envelope(3),
      turnId: 'turn-1',
      itemId: 'user-input',
      type: 'item/created' as const,
      payload: {
        item: {
          ...range,
          turnId: 'turn-1',
          itemId: 'user-input',
          createdAt: 1000,
          updatedAt: 1000,
          createdSeq: 3,
          lastSeq: 3,
          payload: {
            type: 'user_message' as const,
            content: [{ type: 'text' as const, text: '执行测试' }],
          },
        },
      },
    }
    const facts: HarnessLifecycleEvent[] = [
      created(),
      turnFact('turn/created', 2, turn()),
      input,
      turnFact('turn/started', 4, turn({ status: 'running', startedAt: 1100 })),
      turnFact(
        'turn/status_changed',
        5,
        turn({ status: 'waiting_approval', startedAt: 1100 }),
      ),
      turnFact(
        'turn/status_changed',
        6,
        turn({ status: 'running', startedAt: 1100 }),
      ),
      turnFact(
        'turn/status_changed',
        7,
        turn({ status: 'cancelling', startedAt: 1100 }),
      ),
      turnFact(
        'turn/settled',
        8,
        turn({ status: 'cancelled', startedAt: 1100, completedAt: 1500 }),
      ),
      turnFact(
        'turn/created',
        9,
        turn({
          turnId: 'turn-2',
          clientRequestId: 'request-2',
          acceptedSeq: 9,
        }),
      ),
    ]
    for (const fact of facts) {
      const previous = current
      const before = structuredClone(previous)
      // 仓储/聚合入口把已有 Turn 内容放在同一 Thread 读取边界上。
      const previousTurn: TurnSnapshot | null =
        currentTurn === null
          ? null
          : {
              turn: currentTurn.turn,
              throughSeq: current?.throughSeq ?? 0,
            }
      switch (fact.type) {
        case 'turn/created':
        case 'turn/started':
        case 'turn/status_changed':
        case 'turn/settled': {
          const targetTurn =
            fact.turnId === currentTurn?.turn.turnId ? previousTurn : null
          current = projectThreadEvent(current, fact, targetTurn)
          currentTurn = projectTurnEvent(range, targetTurn, fact)
          break
        }
        default:
          current = projectThreadEvent(current, fact)
      }
      expect(previous).toEqual(before)
      expect(current.throughSeq).toBe(fact.seq)
      if (fact.seq === 7) expect(current.activeTurnId).toBe('turn-1')
      if (fact.seq === 8) expect(current.activeTurnId).toBeNull()
    }
    expect(current?.activeTurnId).toBe('turn-2')
  })

  test.each(['turn-1', 'turn-2'])('已有活跃执行不能接纳 %s', (turnId) => {
    expect(() =>
      projectThreadEvent(
        snapshot(),
        turnFact('turn/created', 4, turn({ turnId, acceptedSeq: 4 })),
      ),
    ).toThrow('已有活跃 Turn')
  })

  test.each(TurnTerminalStatusSchema.options)(
    '有效 %s 结算才释放逻辑槽位',
    (status) => {
      const error =
        status === 'failed' ? { code: 'FAILED', message: '执行失败' } : null
      const previousTurn = prior(
        turn({ status: 'cancelling', startedAt: 1100 }),
      )
      if (status === 'completed' || status === 'failed')
        previousTurn.turn.status = 'running'
      const result = projectThreadEvent(
        snapshot(),
        turnFact(
          'turn/settled',
          4,
          turn({ status, startedAt: 1100, completedAt: 1500, error }),
        ),
        previousTurn,
      )
      expect(result.activeTurnId).toBeNull()
      expect(previousTurn.turn.completedAt).toBeNull()
    },
  )

  test.each([
    {
      type: 'turn/started',
      value: turn({ status: 'running', startedAt: 1100 }),
    },
    {
      type: 'turn/status_changed',
      value: turn({ status: 'cancelling', startedAt: 1100 }),
    },
    {
      type: 'turn/settled',
      value: turn({ status: 'cancelled', startedAt: 1100, completedAt: 1500 }),
    },
  ] as const)('$type 必须匹配活跃执行并提供准确前态', ({ type, value }) => {
    const fact = turnFact(type, 4, value)
    expect(() => projectThreadEvent(snapshot(3, null), fact, prior())).toThrow(
      '当前活跃执行',
    )
    expect(() =>
      projectThreadEvent(snapshot(3, 'new-turn'), fact, prior()),
    ).toThrow('当前活跃执行')
    expect(() => projectThreadEvent(snapshot(), fact)).toThrow('缺少 Turn 创建')
  })

  test.each([2, 4])(
    '拒绝与 Thread 边界 3 不同的 Turn 边界 %s',
    (throughSeq) => {
      const value = turn({ status: 'created' })
      expect(() =>
        projectThreadEvent(
          snapshot(),
          turnFact(
            'turn/started',
            4,
            turn({ status: 'running', startedAt: 1100 }),
          ),
          prior(value, throughSeq),
        ),
      ).toThrow('同一读取边界')
    },
  )

  test('取消中的迟到完成不能释放槽位，首次开始标记也不能绕过', () => {
    const state = snapshot()
    expect(() =>
      projectThreadEvent(
        state,
        turnFact(
          'turn/settled',
          4,
          turn({ status: 'completed', startedAt: 1100, completedAt: 1500 }),
        ),
        prior(turn({ status: 'cancelling', startedAt: 1100 })),
      ),
    ).toThrow('迁移不合法')
    expect(state.activeTurnId).toBe('turn-1')
    expect(() =>
      projectThreadEvent(
        snapshot(2),
        turnFact(
          'turn/status_changed',
          3,
          turn({ status: 'running', startedAt: 1100 }),
        ),
        prior(turn(), 2),
      ),
    ).toThrow('turn/started')
  })

  test('拒绝 Driver 绑定改变和复用已存在的终态 Turn 身份', () => {
    expect(() =>
      projectThreadEvent(
        snapshot(3, null),
        turnFact('turn/created', 4, turn({ acceptedSeq: 4, driver: 'acp' })),
      ),
    ).toThrow('Thread 绑定')
    const history = prior(
      turn({ status: 'completed', startedAt: 1100, completedAt: 1500 }),
      9,
    )
    expect(() =>
      projectThreadEvent(
        snapshot(9, null),
        turnFact('turn/created', 10, turn({ acceptedSeq: 10 })),
        history,
      ),
    ).toThrow('重复创建')
  })
})

describe('Thread 全流水位与活动时间', () => {
  test.each(otherFacts().map((fact) => ({ name: fact.type, fact })))(
    '$name 只推进 Thread 活动，不释放父 Turn',
    ({ fact }) => {
      const current = snapshot(4)
      const result = projectThreadEvent(current, fact)
      expect(result.throughSeq).toBe(5)
      expect(result.activeTurnId).toBe('turn-1')
      expect(result.thread.updatedAt).toBe(5000)
      expect(current.thread.updatedAt).toBe(1000)
    },
  )

  test.each([{ seq: 3 }, { seq: 4 }, { seq: 5 }, { seq: 7 }])(
    '水位 5 拒绝不连续序号 $seq',
    ({ seq }) => {
      const fact = textFact(seq)
      expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
      expect(() => projectThreadEvent(snapshot(5), fact)).toThrow(
        '序号必须连续',
      )
    },
  )

  test.each(['profileId', 'threadId'] as const)(
    '不比较其他 %s 范围的序号',
    (field) => {
      const fact = { ...textFact(), [field]: 'other-scope' }
      expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
      expect(() => projectThreadEvent(snapshot(), fact)).toThrow('范围不一致')
    },
  )

  test('允许应用安全整数末尾的事实，随后不能再推进', () => {
    const maximum = Number.MAX_SAFE_INTEGER
    const result = projectThreadEvent(snapshot(maximum - 1), textFact(maximum))
    expect(result.throughSeq).toBe(maximum)
    expect(() => projectThreadEvent(result, textFact(maximum))).toThrow(
      '序号必须连续',
    )
    expect(() =>
      unchecked(snapshot(), { ...textFact(), seq: maximum + 1 }),
    ).toThrow()
  })

  test.each([
    { at: 500, expected: 3000 },
    { at: 2000, expected: 3000 },
    { at: 4000, expected: 4000 },
  ])('事实时间 $at 只影响活动时间，不决定序号', ({ at, expected }) => {
    const current = snapshot(3, 'turn-1', {
      updatedAt: 3000,
      archived: true,
      origin: {
        type: 'delegation',
        delegationId: 'd',
        parentThreadId: 'parent',
      },
    })
    const result = projectThreadEvent(current, textFact(4, at))
    expect(result.thread).toEqual({ ...current.thread, updatedAt: expected })
    expect(result.throughSeq).toBe(4)
  })

  test('无关事实及 Thread 创建不能携带 Turn 前态', () => {
    expect(() => projectThreadEvent(snapshot(), textFact(), prior())).toThrow(
      '只有 Turn 事实',
    )
    expect(() => projectThreadEvent(null, created(), prior())).toThrow(
      '不能携带 Turn 前态',
    )
  })
})

describe('Thread 严格输入与纯函数边界', () => {
  test.each(['current', 'event', 'previousTurn'] as const)(
    '%s getter 被拒绝且不执行',
    (input) => {
      let reads = 0
      const inputs = {
        current: snapshot(),
        event: turnFact(
          'turn/status_changed',
          4,
          turn({ status: 'waiting_remote', startedAt: 1100 }),
        ),
        previousTurn: prior(),
      }
      const key =
        input === 'event' ? 'type' : input === 'current' ? 'thread' : 'turn'
      Object.defineProperty(inputs[input], key, {
        enumerable: true,
        get() {
          reads += 1
          return undefined
        },
      })
      expect(() =>
        unchecked(inputs.current, inputs.event, inputs.previousTurn),
      ).toThrow()
      expect(reads).toBe(0)
    },
  )

  test('未知事实、未来版本、额外字段、隐藏属性及非法原型均拒绝', () => {
    const fact = textFact()
    for (const invalid of [
      { ...fact, type: 'thread/future' },
      { ...fact, schemaVersion: 2 },
      { ...fact, extra: true },
      Object.defineProperty({ ...fact }, 'hidden', {
        value: 1,
        enumerable: false,
      }),
      Object.setPrototypeOf({ ...fact }, { inherited: true }),
    ])
      expect(() => unchecked(snapshot(), invalid)).toThrow()
    expect(() => unchecked({ ...snapshot(), throughSeq: -1 }, fact)).toThrow()
  })

  test('接受仓储式只读数组，返回元数据和来源均为独立副本', () => {
    const found = otherFacts().find(
      (fact) => fact.type === 'delegation/settled',
    )
    if (found?.type !== 'delegation/settled') throw new Error('测试样例缺失')
    const fact = {
      ...found,
      payload: { ...found.payload, unresolved: Object.freeze(['待核对']) },
    }
    Object.freeze(fact.payload)
    Object.freeze(fact)
    const current = snapshot(4, 'turn-1', {
      origin: {
        type: 'delegation',
        delegationId: 'd',
        parentThreadId: 'parent',
      },
    })
    Object.freeze(current.thread.origin)
    Object.freeze(current.thread)
    Object.freeze(current)
    const result = projectThreadEvent(current, fact)
    expect(result.thread).not.toBe(current.thread)
    expect(result.thread.origin).not.toBe(current.thread.origin)
    if (result.thread.origin.type === 'delegation')
      result.thread.origin.parentThreadId = 'changed'
    expect(current.thread.origin).toEqual({
      type: 'delegation',
      delegationId: 'd',
      parentThreadId: 'parent',
    })
    expect(fact.payload.unresolved).toEqual(['待核对'])
  })

  test('公开事件类型复用已知事实，返回值复用公共 ThreadSnapshot', () => {
    expectTypeOf<
      Parameters<typeof projectThreadEvent>[1]
    >().toEqualTypeOf<ThreadProjectionEvent>()
    expectTypeOf(projectThreadEvent).returns.toEqualTypeOf<ThreadSnapshot>()
  })
})
