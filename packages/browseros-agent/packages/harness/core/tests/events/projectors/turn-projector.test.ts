import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  type Turn,
  type TurnSnapshot,
  TurnSnapshotSchema,
  TurnTerminalStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import {
  projectTurnEvent,
  type TurnProjectionEvent,
  type TurnProjectionScope,
} from '../../../src/events/projectors/turn-projector'

/** 固定投影标签，测试不构造认证或持久化权限。 */
const scope: TurnProjectionScope = {
  profileId: 'profile-test',
  threadId: 'thread-test',
}

/** 创建完整公共 Turn，跨记录冲突由各测试显式改变。 */
function turn(changes: Partial<Turn> = {}): Turn {
  return {
    threadId: scope.threadId,
    turnId: 'turn-test',
    clientRequestId: 'request-test',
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

/** 事件时间与 DTO 毫秒时间刻意不同，不能拿墙钟替代日志顺序。 */
function event(
  type: TurnProjectionEvent['type'],
  seq: number,
  value: Turn,
): TurnProjectionEvent {
  return {
    schemaVersion: 1,
    eventId: `event-${seq}`,
    profileId: scope.profileId,
    threadId: value.threadId,
    turnId: value.turnId,
    seq,
    occurredAt: '2026-11-07T00:00:00.000Z',
    type,
    payload: { turn: value },
  }
}

/** 已开始的前态，throughSeq 可以包含最近 Turn 事实之后的其他事件。 */
function running(changes: Partial<Turn> = {}, throughSeq = 5): TurnSnapshot {
  return {
    turn: turn({ status: 'running', startedAt: 1100, ...changes }),
    throughSeq,
  }
}

/** 模拟 JavaScript/存储边界的坏输入，不用类型断言假装已通过校验。 */
function projectUnchecked(
  current: unknown,
  fact: unknown,
  range: unknown = scope,
): unknown {
  return Reflect.apply(projectTurnEvent, undefined, [range, current, fact])
}

describe('Turn 生命周期投影', () => {
  test('创建事实产生公共快照，acceptedSeq 与事件边界一致', () => {
    const fact = event('turn/created', 2, turn())
    const result = projectTurnEvent(scope, null, fact)
    expect(result).toEqual({ turn: turn(), throughSeq: 2 })
    expect(TurnSnapshotSchema.safeParse(result).success).toBe(true)
    expect(result.turn).not.toBe(fact.payload.turn)
  })

  test('开始、两类等待、恢复与完成复用同一纯投影流程', () => {
    const accepted = projectTurnEvent(
      scope,
      null,
      event('turn/created', 2, turn()),
    )
    let current = accepted
    const facts = [
      event('turn/started', 5, turn({ status: 'running', startedAt: 1100 })),
      event(
        'turn/status_changed',
        6,
        turn({ status: 'waiting_approval', startedAt: 1100 }),
      ),
      event(
        'turn/status_changed',
        7,
        turn({ status: 'running', startedAt: 1100 }),
      ),
      event(
        'turn/status_changed',
        11,
        turn({ status: 'waiting_remote', startedAt: 1100 }),
      ),
      event(
        'turn/status_changed',
        15,
        turn({ status: 'running', startedAt: 1100 }),
      ),
      event(
        'turn/settled',
        20,
        turn({ status: 'completed', startedAt: 1100, completedAt: 1200 }),
      ),
    ]
    for (const fact of facts) {
      const before = structuredClone(current)
      const next = projectTurnEvent(scope, current, fact)
      expect(current).toEqual(before)
      expect(next).toEqual({ turn: fact.payload.turn, throughSeq: fact.seq })
      expect(next).not.toBe(current)
      current = next
    }
    expect(accepted.turn.status).toBe('created')
    expect(current.turn.status).toBe('completed')
  })

  test.each(['waiting_approval', 'waiting_remote'] as const)(
    '%s 的等待解除后允许直接结算，投影不证明真实等待条件',
    (status) => {
      const current = running({ status })
      for (const terminal of ['completed', 'failed'] as const) {
        const result = projectTurnEvent(
          scope,
          current,
          event('turn/settled', 8, {
            ...current.turn,
            status: terminal,
            completedAt: 1200,
            error:
              terminal === 'failed'
                ? { code: 'WAIT_FAILED', message: '等待失败' }
                : null,
          }),
        )
        expect(result.turn.status).toBe(terminal)
        expect(result.turn.startedAt).toBe(1100)
      }
    },
  )

  test.each(['failed', 'interrupted'] as const)(
    '尚未开始可结算为 %s，保留 startedAt=null',
    (status) => {
      const current = { turn: turn(), throughSeq: 2 }
      const result = projectTurnEvent(
        scope,
        current,
        event(
          'turn/settled',
          4,
          turn({
            status,
            completedAt: 1200,
            error: { code: 'START_FAILED', message: '启动未完成' },
          }),
        ),
      )
      expect(result.turn.status).toBe(status)
      expect(result.turn.startedAt).toBeNull()
    },
  )

  test('未启动取消经过 cancelling，收尾后仍不补造开始时间', () => {
    const accepted = { turn: turn(), throughSeq: 2 }
    const cancelling = projectTurnEvent(
      scope,
      accepted,
      event('turn/status_changed', 3, turn({ status: 'cancelling' })),
    )
    const cancelled = projectTurnEvent(
      scope,
      cancelling,
      event(
        'turn/settled',
        4,
        turn({ status: 'cancelled', completedAt: 1200 }),
      ),
    )
    expect(cancelling.turn.status).toBe('cancelling')
    expect(cancelled.turn.startedAt).toBeNull()
    expect(cancelled.turn.error).toBeNull()
  })

  test('已开始的取消也可异常中断，保留真实开始时间和错误', () => {
    const current = running({ status: 'cancelling' }, 6)
    const result = projectTurnEvent(
      scope,
      current,
      event('turn/settled', 8, {
        ...current.turn,
        status: 'interrupted',
        completedAt: 1200,
        error: { code: 'HOST_STOPPED', message: '执行异常中断' },
      }),
    )
    expect(result.turn.startedAt).toBe(1100)
    expect(result.turn.error?.code).toBe('HOST_STOPPED')
  })

  test('序号递增时允许事件时间倒退，不要求它等于 DTO 时间', () => {
    const fact = event(
      'turn/started',
      5,
      turn({ status: 'running', startedAt: 1100 }),
    )
    fact.occurredAt = '2020-01-01T00:00:00.000Z'
    expect(
      projectTurnEvent(scope, { turn: turn(), throughSeq: 2 }, fact).turn
        .startedAt,
    ).toBe(1100)
  })
})

describe('Turn 前态、身份与事件类别', () => {
  test.each([
    { type: 'turn/started', changes: { status: 'running', startedAt: 1100 } },
    { type: 'turn/status_changed', changes: { status: 'cancelling' } },
    {
      type: 'turn/settled',
      changes: { status: 'interrupted', completedAt: 1200 },
    },
  ] as const)('缺少前态时拒绝 $type', ({ type, changes }) => {
    expect(() =>
      projectTurnEvent(scope, null, event(type, 5, turn(changes))),
    ).toThrow('缺少')
  })

  test.each([{ seq: 2 }, { seq: 8 }])(
    '已有 Turn 拒绝序号 $seq 的重复创建',
    ({ seq }) => {
      expect(() =>
        projectTurnEvent(
          scope,
          { turn: turn(), throughSeq: 2 },
          event('turn/created', seq, turn({ acceptedSeq: seq })),
        ),
      ).toThrow('重复创建')
    },
  )

  test.each([
    { name: 'threadId', changes: { threadId: 'other-thread' } },
    { name: 'turnId', changes: { turnId: 'other-turn' } },
    { name: 'clientRequestId', changes: { clientRequestId: 'other-request' } },
    { name: 'driver', changes: { driver: 'acp' } },
    { name: 'acceptedSeq', changes: { acceptedSeq: 3 } },
    { name: 'createdAt', changes: { createdAt: 900 } },
  ] as const)('单条事实合法也不能改写 $name', ({ name, changes }) => {
    const current = running()
    const fact = event('turn/status_changed', 8, {
      ...current.turn,
      status: 'waiting_remote',
      ...changes,
    })
    expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
    const range =
      name === 'threadId' ? { ...scope, threadId: 'other-thread' } : scope
    expect(() => projectTurnEvent(range, current, fact)).toThrow('固定字段')
  })

  test.each(['profileId', 'threadId'] as const)(
    '范围 %s 不匹配时拒绝事实',
    (field) => {
      const fact = event('turn/created', 2, turn())
      expect(() =>
        projectTurnEvent({ ...scope, [field]: 'other-scope' }, null, fact),
      ).toThrow('范围不一致')
    },
  )

  test('拒绝借用 Thread 创建序号的旧快照', () => {
    const current = running({ acceptedSeq: 1 })
    expect(TurnSnapshotSchema.safeParse(current).success).toBe(true)
    expect(() =>
      projectTurnEvent(
        scope,
        current,
        event(
          'turn/status_changed',
          8,
          turn({ status: 'waiting_remote', startedAt: 1100 }),
        ),
      ),
    ).toThrow('Thread 创建序号')
  })

  test('首次 running 必须使用 started，等待恢复必须使用 status_changed', () => {
    const first = event(
      'turn/status_changed',
      5,
      turn({ status: 'running', startedAt: 1100 }),
    )
    expect(HarnessLifecycleEventSchema.safeParse(first).success).toBe(true)
    expect(() =>
      projectTurnEvent(scope, { turn: turn(), throughSeq: 2 }, first),
    ).toThrow('turn/started')
    const restarted = event(
      'turn/started',
      8,
      turn({ status: 'running', startedAt: 1100 }),
    )
    expect(() =>
      projectTurnEvent(scope, running({ status: 'waiting_remote' }), restarted),
    ).toThrow('首次开始')
  })

  test.each(['waiting_remote', 'completed'] as const)(
    '进入 %s 时不能改写已记录的 startedAt',
    (status) => {
      const fact = event(
        status === 'completed' ? 'turn/settled' : 'turn/status_changed',
        8,
        turn({
          status,
          startedAt: 1150,
          completedAt: status === 'completed' ? 1200 : null,
        }),
      )
      expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
      expect(() => projectTurnEvent(scope, running(), fact)).toThrow('开始时间')
    },
  )

  test.each(['cancelling', 'failed', 'interrupted'] as const)(
    '未启动进入 %s 不能补造 startedAt',
    (status) => {
      const fact = event(
        status === 'cancelling' ? 'turn/status_changed' : 'turn/settled',
        5,
        turn({
          status,
          startedAt: 1100,
          completedAt: status === 'cancelling' ? null : 1200,
          error:
            status === 'failed'
              ? { code: 'START_FAILED', message: '启动失败' }
              : null,
        }),
      )
      expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
      expect(() =>
        projectTurnEvent(scope, { turn: turn(), throughSeq: 2 }, fact),
      ).toThrow('开始时间')
    },
  )
})

describe('Turn 序号与迁移冲突', () => {
  test.each([{ seq: 3 }, { seq: 4 }, { seq: 5 }])(
    '拒绝边界 5 之前或相同序号 $seq 的事实',
    ({ seq }) => {
      const fact = event(
        'turn/status_changed',
        seq,
        turn({ status: 'waiting_remote', startedAt: 1100 }),
      )
      expect(HarnessLifecycleEventSchema.safeParse(fact).success).toBe(true)
      expect(() => projectTurnEvent(scope, running(), fact)).toThrow('快照边界')
    },
  )

  test('使用完整 Thread 水位，不能只与最近 Turn 事实序号比较', () => {
    const current = running({}, 10)
    const next = turn({ status: 'waiting_remote', startedAt: 1100 })
    expect(() =>
      projectTurnEvent(scope, current, event('turn/status_changed', 7, next)),
    ).toThrow('快照边界')
    expect(
      projectTurnEvent(scope, current, event('turn/status_changed', 15, next))
        .throughSeq,
    ).toBe(15)
  })

  test('安全整数最大边界不能重复应用，溢出序号交给协议校验', () => {
    const current = running({}, Number.MAX_SAFE_INTEGER)
    const next = turn({ status: 'waiting_remote', startedAt: 1100 })
    expect(() =>
      projectTurnEvent(
        scope,
        current,
        event('turn/status_changed', Number.MAX_SAFE_INTEGER, next),
      ),
    ).toThrow('快照边界')
    expect(() =>
      projectTurnEvent(
        scope,
        running(),
        event('turn/status_changed', Number.MAX_SAFE_INTEGER + 1, next),
      ),
    ).toThrow()
  })

  test('拒绝同态事实、跳过取消中和取消后的正常结算', () => {
    expect(() =>
      projectTurnEvent(
        scope,
        running(),
        event('turn/status_changed', 8, running().turn),
      ),
    ).toThrow('迁移不合法')
    const cancelled = event(
      'turn/settled',
      8,
      turn({ status: 'cancelled', startedAt: 1100, completedAt: 1200 }),
    )
    expect(() => projectTurnEvent(scope, running(), cancelled)).toThrow(
      '迁移不合法',
    )
    for (const status of ['completed', 'failed'] as const) {
      const fact = event(
        'turn/settled',
        8,
        turn({
          status,
          startedAt: 1100,
          completedAt: 1200,
          error:
            status === 'failed'
              ? { code: 'LATE_FAILED', message: '迟到失败' }
              : null,
        }),
      )
      expect(() =>
        projectTurnEvent(scope, running({ status: 'cancelling' }), fact),
      ).toThrow('迁移不合法')
    }
  })

  test.each(TurnTerminalStatusSchema.options)(
    '%s 之后不能再次结算',
    (status) => {
      const current = running({
        status,
        completedAt: 1200,
        error:
          status === 'failed' ? { code: 'FAILED', message: '执行失败' } : null,
      })
      const fact = event(
        'turn/settled',
        8,
        turn({ status: 'interrupted', startedAt: 1100, completedAt: 1300 }),
      )
      expect(() => projectTurnEvent(scope, current, fact)).toThrow('迁移不合法')
    },
  )
})

describe('Turn 严格校验与独立快照', () => {
  test.each(['scope', 'current', 'event'] as const)(
    '%s 的 getter 被拒绝且不会执行',
    (input) => {
      let getterCalls = 0
      const inputs = {
        scope: { ...scope },
        current: running(),
        event: event(
          'turn/status_changed',
          8,
          turn({ status: 'waiting_remote', startedAt: 1100 }),
        ),
      }
      const key =
        input === 'scope' ? 'profileId' : input === 'current' ? 'turn' : 'type'
      Object.defineProperty(inputs[input], key, {
        enumerable: true,
        get() {
          getterCalls += 1
          return undefined
        },
      })
      expect(() =>
        projectUnchecked(inputs.current, inputs.event, inputs.scope),
      ).toThrow()
      expect(getterCalls).toBe(0)
    },
  )

  test('拒绝其他已知事实及未来事件版本，不静默跳过', () => {
    const other = {
      ...event('turn/created', 3, turn()),
      type: 'item/text_delta',
      itemId: 'item-test',
      payload: { previousSeq: 2, textOffset: 0, delta: 'A' },
    }
    expect(HarnessLifecycleEventSchema.safeParse(other).success).toBe(true)
    expect(() => projectUnchecked(null, other)).toThrow('四类 Turn')
    expect(() =>
      projectUnchecked(null, {
        ...event('turn/created', 2, turn()),
        schemaVersion: 2,
      }),
    ).toThrow()
  })

  test('拒绝额外字段、隐藏属性、非法原型和不合法旧快照', () => {
    const fact = event('turn/created', 2, turn())
    expect(() => projectUnchecked(null, { ...fact, extra: true })).toThrow()
    expect(() =>
      projectUnchecked(null, fact, { ...scope, extra: true }),
    ).toThrow()
    const hidden = Object.defineProperty({ ...fact }, 'hidden', {
      value: true,
      enumerable: false,
    })
    expect(() => projectUnchecked(null, hidden)).toThrow()
    const inherited = Object.setPrototypeOf({ ...fact }, { inherited: true })
    expect(() => projectUnchecked(null, inherited)).toThrow()
    const next = event(
      'turn/status_changed',
      8,
      turn({ status: 'waiting_remote', startedAt: 1100 }),
    )
    expect(() => projectUnchecked(running({ startedAt: null }), next)).toThrow()
  })

  test('冻结输入仍能投影，返回对象及错误摘要均不与输入共享', () => {
    const current = running()
    Object.freeze(current.turn)
    Object.freeze(current)
    const failure = { code: 'FAILED', message: '原始失败' }
    const fact = event(
      'turn/settled',
      8,
      turn({
        status: 'failed',
        startedAt: 1100,
        completedAt: 1200,
        error: failure,
      }),
    )
    const before = structuredClone(fact)
    Object.freeze(fact.payload.turn)
    Object.freeze(fact.payload)
    Object.freeze(fact)
    const result = projectTurnEvent(scope, current, fact)
    expect(fact).toEqual(before)
    expect(result.turn).not.toBe(fact.payload.turn)
    expect(result.turn.error).not.toBe(failure)
    failure.message = '输入后来改变'
    expect(result.turn.error?.message).toBe('原始失败')
    if (result.turn.error !== null) result.turn.error.message = '输出后来改变'
    expect(failure.message).toBe('输入后来改变')
    expect(current.turn.status).toBe('running')
  })

  test('公共签名复用事件联合和 TurnSnapshot', () => {
    expectTypeOf(projectTurnEvent).parameters.toEqualTypeOf<
      [
        scope: TurnProjectionScope,
        current: Readonly<TurnSnapshot> | null,
        event: TurnProjectionEvent,
      ]
    >()
    expectTypeOf(projectTurnEvent).returns.toEqualTypeOf<TurnSnapshot>()
  })
})
