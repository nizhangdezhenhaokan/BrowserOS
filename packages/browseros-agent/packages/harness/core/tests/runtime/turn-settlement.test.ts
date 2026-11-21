import { describe, expect, mock, test } from 'bun:test'
import type { DriverResult } from '@browseros/harness-core-api/execution-driver'
import type {
  PersistenceEventPosition,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { Turn } from '@browseros/harness-protocol/app/turn'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { projectEvent } from '../../src/events/project-event'
import type { DriverRunReport } from '../../src/runtime/driver-run-supervisor'
import {
  planTurnSettlement,
  type TurnSettlementInput,
  type TurnSettlementPlan,
} from '../../src/runtime/turn-settlement'

/** 测试身份只是数据，不表示拥有授权或已建立执行 owner。 */
const scope = { profileId: 'profile-1', threadId: 'thread-1' }
function turn(status: Turn['status'] = 'running'): Turn {
  return {
    threadId: scope.threadId,
    turnId: 'turn-1',
    clientRequestId: 'request-1',
    driver: 'native-loop',
    status,
    acceptedSeq: 2,
    createdAt: 100,
    startedAt: status === 'created' ? null : 150,
    completedAt: null,
    error: null,
  }
}
function result(status: DriverResult['status'] = 'completed'): DriverResult {
  return status === 'failed'
    ? {
        status,
        error: { code: 'TEST_FAILURE', message: '已识别的失败' },
        indeterminateInvocationIds: ['invocation-1'],
      }
    : { status, error: null, indeterminateInvocationIds: ['invocation-1'] }
}
function report(value: DriverResult | null = result()): DriverRunReport {
  return {
    stream: {
      status: 'eof',
      result: value,
      violation: null,
      progress: { status: 'accepted' },
    },
    exit: { status: 'fulfilled' },
  }
}
function input() {
  return {
    scope: { ...scope },
    snapshot: { turn: turn(), throughSeq: 10 },
    items: [] as ThreadItem[],
    report: report() as DriverRunReport | null,
    cancelRequested: false as boolean,
    faulted: false as boolean,
  } satisfies TurnSettlementInput
}

/** 位置由测试 Storage 分配；规划函数不能自行取得事件身份或修改发生时间。 */
function position(seq: number): PersistenceEventPosition {
  return {
    schemaVersion: 1,
    ...scope,
    eventId: `event-${seq}`,
    seq,
    occurredAt: '1970-01-01T00:00:00.200Z',
  }
}
function assistant(itemId = 'assistant-1', seq = 4): ThreadItem {
  return {
    ...scope,
    turnId: 'turn-1',
    itemId,
    createdAt: 150,
    updatedAt: 200,
    createdSeq: seq,
    lastSeq: seq,
    payload: {
      type: 'assistant_message',
      status: 'in_progress',
      text: '部分😀',
    },
  }
}
function facts(plan: TurnSettlementPlan, throughSeq = 10, now = 250) {
  return plan.facts.map((create, index) =>
    create(position(throughSeq + index + 1), now),
  )
}

/** 未经类型承诺的边界样例只走运行时入口，不放宽生产函数签名。 */
function unchecked(value: unknown) {
  return Reflect.apply(planTurnSettlement, undefined, [value])
}

/** 用项目已有 projector 形成前缀，再验证整批计划的组合关系。 */
function checkpoint(): ThreadProjectionCheckpoint {
  const createdTurn = turn('created')
  let state = projectEvent(
    null,
    HarnessLifecycleEventSchema.parse({
      ...position(1),
      type: 'thread/created',
      payload: {
        thread: {
          ...scope,
          agentDefinitionId: 'agent-1',
          driver: 'native-loop',
          title: '',
          archived: false,
          origin: { type: 'root' },
          createdAt: 100,
          updatedAt: 100,
        },
      },
    }),
  )
  state = projectEvent(
    state,
    HarnessLifecycleEventSchema.parse({
      ...position(2),
      type: 'turn/created',
      turnId: 'turn-1',
      payload: { turn: createdTurn },
    }),
  )
  state = projectEvent(
    state,
    HarnessLifecycleEventSchema.parse({
      ...position(3),
      type: 'turn/started',
      turnId: 'turn-1',
      payload: { turn: turn() },
    }),
  )
  for (const value of [assistant(), assistant('assistant-2', 5)]) {
    state = projectEvent(
      state,
      HarnessLifecycleEventSchema.parse({
        ...position(value.createdSeq),
        type: 'item/created',
        turnId: value.turnId,
        itemId: value.itemId,
        payload: { item: value },
      }),
    )
  }
  return state
}

describe('Turn 结算候选与退出边界', () => {
  const decisions: readonly [
    string,
    Turn['status'],
    DriverResult | null,
    boolean,
    boolean,
    DriverResult['status'],
  ][] = [
    ['正常完成', 'running', result(), false, false, 'completed'],
    ['已识别失败', 'running', result('failed'), false, false, 'failed'],
    ['明确中断', 'running', result('interrupted'), false, false, 'interrupted'],
    [
      'Driver 明确取消',
      'running',
      result('cancelled'),
      false,
      false,
      'cancelled',
    ],
    [
      '等待审批直接完成',
      'waiting_approval',
      result(),
      false,
      false,
      'completed',
    ],
    [
      '远端等待直接失败',
      'waiting_remote',
      result('failed'),
      false,
      false,
      'failed',
    ],
    ['取消中拒绝迟到完成', 'cancelling', result(), false, false, 'interrupted'],
    [
      '取消中拒绝迟到失败',
      'cancelling',
      result('failed'),
      false,
      false,
      'interrupted',
    ],
    [
      '取消中接纳明确取消',
      'cancelling',
      result('cancelled'),
      false,
      false,
      'cancelled',
    ],
    ['显式取消优先于未提交完成', 'running', result(), true, false, 'cancelled'],
    ['显式取消后保留故障中断', 'running', result(), true, true, 'interrupted'],
    [
      '已取消可保存操作失败事实而 Turn 仍取消',
      'running',
      result('failed'),
      true,
      false,
      'cancelled',
    ],
    ['缺少明确结果', 'running', null, false, false, 'interrupted'],
    ['异常标志收紧成功', 'running', result(), false, true, 'interrupted'],
    ['未派发即取消', 'created', null, true, false, 'cancelled'],
  ]
  test.each(decisions)(
    '%s',
    (_name, status, value, cancelled, faulted, expected) => {
      const valueInput = input()
      valueInput.snapshot.turn = turn(status)
      valueInput.report = report(value)
      valueInput.cancelRequested = cancelled
      valueInput.faulted = faulted
      const plan = planTurnSettlement(valueInput)
      expect(plan.result.status).toBe(expected)
      expect(plan.result.indeterminateInvocationIds).toEqual(
        value?.indeterminateInvocationIds ?? [],
      )
      const terminal = facts(plan).at(-1)
      expect(terminal).toMatchObject({
        type: 'turn/settled',
        turnId: 'turn-1',
        payload: {
          turn: {
            status: expected,
            startedAt: valueInput.snapshot.turn.startedAt,
          },
        },
      })
    },
  )

  test('failed 和 interrupted 的合法错误摘要保持原值', () => {
    for (const status of ['failed', 'interrupted'] as const) {
      const valueInput = input()
      const error = { code: 'KNOWN', message: '安全摘要' }
      valueInput.report = report({
        status,
        error,
        indeterminateInvocationIds: [],
      })
      expect(facts(planTurnSettlement(valueInput)).at(-1)).toMatchObject({
        payload: { turn: { error } },
      })
    }
  })

  test.each(['stream', 'progress', 'violation'] as const)(
    '%s 异常不能保留 completed',
    (source) => {
      const valueInput = input()
      const original = report()
      const streams: Record<typeof source, DriverRunReport['stream']> = {
        stream: {
          ...original.stream,
          status: 'failed',
          cause: new Error('读流失败'),
        },
        progress: {
          ...original.stream,
          progress: { status: 'failed', cause: new Error('进展提交失败') },
        },
        violation: {
          ...original.stream,
          violation: { code: 'duplicate-result' },
        },
      }
      valueInput.report = {
        stream: streams[source],
        exit: { status: 'fulfilled' },
      }
      const plan = planTurnSettlement(valueInput)
      expect(plan.result).toMatchObject({
        status: 'interrupted',
        indeterminateInvocationIds: ['invocation-1'],
      })
    },
  )

  test('退出 reject 即使候选结果合法也不得形成事实工厂', () => {
    const valueInput = input()
    valueInput.report = {
      ...report(),
      exit: { status: 'rejected', cause: new Error('清理未确认') },
    }
    expect(() => planTurnSettlement(valueInput)).toThrow('退出未确认')
  })

  test('没有单轮句柄报告不代表已退出，也不能补造完成', () => {
    const valueInput = input()
    valueInput.report = null
    expect(planTurnSettlement(valueInput).result.status).toBe('interrupted')
    valueInput.snapshot.turn = turn('created')
    valueInput.cancelRequested = true
    expect(
      facts(planTurnSettlement(valueInput)).map((fact) => fact.type),
    ).toEqual(['turn/status_changed', 'turn/settled'])
  })

  test('未开始 Turn 不能根据外部完成声明补造 startedAt', () => {
    const valueInput = input()
    valueInput.snapshot.turn = turn('created')
    expect(() => planTurnSettlement(valueInput)).toThrow('迁移不合法')
  })

  test.each(['completed', 'failed', 'cancelled', 'interrupted'] as const)(
    '拒绝再次结算 %s',
    (status) => {
      const valueInput = input()
      valueInput.snapshot.turn = {
        ...turn(),
        status,
        completedAt: 200,
        error:
          status === 'failed' ? { code: 'KNOWN', message: '已失败' } : null,
      }
      expect(() => planTurnSettlement(valueInput)).toThrow('尚未结束')
    },
  )
})

describe('有序事实、助手收尾与完整投影', () => {
  test('先 cancelling、再收敛开放助手、最后结算；统一 projector 接受整批', () => {
    const before = checkpoint()
    const valueInput = input()
    valueInput.snapshot = {
      turn: { ...(before.turns[0] as Turn) },
      throughSeq: before.snapshot.throughSeq,
    }
    valueInput.items = structuredClone(before.items) as ThreadItem[]
    valueInput.cancelRequested = true
    const plan = planTurnSettlement(valueInput)
    const events = facts(plan, before.snapshot.throughSeq)
    expect(events.map((event) => event.type)).toEqual([
      'turn/status_changed',
      'item/completed',
      'item/completed',
      'turn/settled',
    ])
    const after = events.reduce(
      (state, event) => projectEvent(state, event),
      before,
    )
    expect(after.snapshot.activeTurnId).toBeNull()
    expect(after.snapshot.throughSeq).toBe(9)
    expect(after.turns[0]?.status).toBe('cancelled')
    expect(after.items.map((item) => item.payload)).toEqual([
      { type: 'assistant_message', status: 'interrupted', text: '部分😀' },
      { type: 'assistant_message', status: 'interrupted', text: '部分😀' },
    ])
    expect(before.snapshot.activeTurnId).toBe('turn-1')
  })

  test('已有 cancelling 不追加第二条取消事实', () => {
    const valueInput = input()
    valueInput.snapshot.turn = turn('cancelling')
    valueInput.cancelRequested = true
    expect(
      facts(planTurnSettlement(valueInput)).map((event) => event.type),
    ).toEqual(['turn/settled'])
  })

  test.each(['completed', 'failed', 'cancelled', 'interrupted'] as const)(
    '开放助手保留内容，%s 结果按既有规则收紧',
    (status) => {
      const valueInput = input()
      valueInput.items.push(assistant())
      valueInput.report = report(result(status))
      const plan = planTurnSettlement(valueInput)
      const events = facts(plan)
      expect(plan.result.status).toBe(
        status === 'completed' ? 'interrupted' : status,
      )
      expect(
        events.find((event) => event.type === 'item/completed'),
      ).toMatchObject({
        itemId: 'assistant-1',
        payload: {
          item: {
            createdAt: 150,
            createdSeq: 4,
            updatedAt: 250,
            payload: {
              type: 'assistant_message',
              status: 'interrupted',
              text: '部分😀',
            },
          },
        },
      })
    },
  )

  test('已完成助手、用户输入及其他 Turn 的助手不被改写', () => {
    const valueInput = input()
    const done = assistant()
    done.payload = {
      type: 'assistant_message',
      status: 'completed',
      text: '完整内容',
    }
    const user: ThreadItem = {
      ...assistant('user', 5),
      payload: {
        type: 'user_message',
        content: [{ type: 'text', text: '输入' }],
      },
    }
    valueInput.items = [
      done,
      user,
      { ...assistant('old', 6), turnId: 'old-turn' },
    ]
    const plan = planTurnSettlement(valueInput)
    expect(plan.result.status).toBe('completed')
    expect(facts(plan)).toHaveLength(1)
  })

  test('事实元数据原样来自 Storage，时间字段只取必要最大值', () => {
    const valueInput = input()
    valueInput.items.push(assistant())
    const events = facts(planTurnSettlement(valueInput), 10, 1)
    expect(events[0]).toMatchObject({
      ...position(11),
      payload: { item: { updatedAt: 200 } },
    })
    expect(events[1]).toMatchObject({
      ...position(12),
      payload: { turn: { createdAt: 100, startedAt: 150, completedAt: 150 } },
    })
  })

  test('旧计划不能应用到已推进的 Thread 或再次结算同一 Turn', () => {
    const before = checkpoint()
    const valueInput = input()
    valueInput.snapshot = {
      turn: before.turns[0] as Turn,
      throughSeq: before.snapshot.throughSeq,
    }
    valueInput.items = structuredClone(before.items) as ThreadItem[]
    const events = facts(
      planTurnSettlement(valueInput),
      before.snapshot.throughSeq,
    )
    const first = events[0]
    if (!first) throw new Error('缺少事实')
    const advanced = projectEvent(before, first)
    expect(() => projectEvent(advanced, first)).toThrow()
  })

  test('允许最后一个安全序号，但批次越界在产生工厂前拒绝', () => {
    const valueInput = input()
    valueInput.snapshot.throughSeq = Number.MAX_SAFE_INTEGER - 1
    const plan = planTurnSettlement(valueInput)
    expect(plan.facts[0]?.(position(Number.MAX_SAFE_INTEGER), 250).seq).toBe(
      Number.MAX_SAFE_INTEGER,
    )
    valueInput.cancelRequested = true
    expect(() => planTurnSettlement(valueInput)).toThrow('序号溢出')
  })
})

describe('稳定副本与严格消费边界', () => {
  test('计划不持有可变输入，外部改写不替换原结果或助手文本', () => {
    const valueInput = input()
    valueInput.items.push(assistant())
    valueInput.report = report(result('failed'))
    const plan = planTurnSettlement(valueInput)
    valueInput.scope.profileId = 'changed'
    valueInput.snapshot.turn.createdAt = 0
    valueInput.items[0] = assistant('changed')
    valueInput.report = report()
    expect(plan.result.status).toBe('failed')
    expect(facts(plan)[0]).toMatchObject({
      profileId: 'profile-1',
      itemId: 'assistant-1',
      payload: { item: { payload: { text: '部分😀' } } },
    })
    expect(facts(plan).at(-1)).toMatchObject({
      payload: { turn: { createdAt: 100, status: 'failed' } },
    })
    expect(Object.isFrozen(valueInput)).toBe(false)
    expect(Object.isFrozen(plan)).toBe(true)
    expect(Object.isFrozen(plan.facts)).toBe(true)
    expect(Object.isFrozen(plan.result.indeterminateInvocationIds)).toBe(true)
  })

  test('相同位置和时钟产生相同独立事实，不占有原位置或服务', () => {
    const plan = planTurnSettlement(input())
    const create = plan.facts[0]
    if (!create) throw new Error('缺少工厂')
    const allocated = position(11)
    const first = create(allocated, 250)
    const second = create(allocated, 250)
    expect(first).toEqual(second)
    expect(first).not.toBe(second)
    expect(Object.isFrozen(first.payload)).toBe(true)
    expect(Object.isFrozen(allocated)).toBe(false)
  })

  test('不透明 cause 中的 getter、循环和 Error 不读取、不冻结或泄露', () => {
    const getter = mock(() => {
      throw new Error('不应读取诊断')
    })
    const cause = Object.defineProperty({ cycle: null as unknown }, 'secret', {
      get: getter,
      enumerable: true,
    })
    cause.cycle = cause
    const valueInput = input()
    valueInput.report = {
      stream: {
        status: 'failed',
        cause,
        result: result(),
        violation: null,
        progress: { status: 'failed', cause },
      },
      exit: { status: 'fulfilled' },
    }
    const plan = planTurnSettlement(valueInput)
    expect(plan.result.status).toBe('interrupted')
    expect(getter).not.toHaveBeenCalled()
    expect(Object.isFrozen(cause)).toBe(false)
    expect(JSON.stringify(facts(plan))).not.toContain('secret')
  })

  const badInputs: readonly [
    string,
    (value: ReturnType<typeof input>) => unknown,
  ][] = [
    ['多余字段', (v) => ({ ...v, allow: true })],
    ['隐含属性', (v) => Object.defineProperty(v, 'hidden', { value: true })],
    ['非法原型', (v) => Object.setPrototypeOf(v, new Date())],
    ['空 Profile', (v) => ({ ...v, scope: { ...v.scope, profileId: '' } })],
    [
      'Scope 多余字段',
      (v) => ({ ...v, scope: { ...v.scope, subjectId: '伪造' } }),
    ],
    [
      'Thread 不同',
      (v) => ({ ...v, scope: { ...v.scope, threadId: 'other' } }),
    ],
    ['伪布尔值', (v) => ({ ...v, cancelRequested: 'yes' })],
    [
      '接纳占 seq=1',
      (v) => ({
        ...v,
        snapshot: {
          ...v.snapshot,
          turn: { ...v.snapshot.turn, acceptedSeq: 1 },
        },
      }),
    ],
    [
      '非 created 零后缀',
      (v) => ({ ...v, snapshot: { ...v.snapshot, throughSeq: 2 } }),
    ],
    [
      'Item 未来水位',
      (v) => ({ ...v, items: [{ ...assistant(), lastSeq: 11 }] }),
    ],
    [
      'Item 跨 Profile',
      (v) => ({ ...v, items: [{ ...assistant(), profileId: 'other' }] }),
    ],
    [
      'Item 跨 Thread',
      (v) => ({ ...v, items: [{ ...assistant(), threadId: 'other' }] }),
    ],
    ['重复 Item 身份', (v) => ({ ...v, items: [assistant(), assistant()] })],
    [
      '本轮 Item 早于接纳',
      (v) => ({ ...v, items: [{ ...assistant(), createdSeq: 2 }] }),
    ],
    ['稀疏 Item 列表', (v) => ({ ...v, items: new Array(2) })],
    [
      '结果字段额外',
      (v) => ({
        ...v,
        report: {
          ...report(),
          stream: { ...report().stream, result: { ...result(), retry: true } },
        },
      }),
    ],
    [
      'failed 无错误',
      (v) => ({
        ...v,
        report: {
          ...report(),
          stream: {
            ...report().stream,
            result: { ...result(), status: 'failed' },
          },
        },
      }),
    ],
    [
      'completed 带错误',
      (v) => ({
        ...v,
        report: {
          ...report(),
          stream: {
            ...report().stream,
            result: { ...result('failed'), status: 'completed' },
          },
        },
      }),
    ],
    [
      '未知 invocation 为空',
      (v) => ({
        ...v,
        report: {
          ...report(),
          stream: {
            ...report().stream,
            result: { ...result(), indeterminateInvocationIds: [''] },
          },
        },
      }),
    ],
    [
      '未知流状态',
      (v) => ({
        ...v,
        report: {
          ...report(),
          stream: { ...report().stream, status: 'closed' },
        },
      }),
    ],
    [
      '未知进展状态',
      (v) => ({
        ...v,
        report: {
          ...report(),
          stream: { ...report().stream, progress: { status: 'ignored' } },
        },
      }),
    ],
    [
      '未确认退出 thenable',
      (v) => ({ ...v, report: { ...report(), exit: Promise.resolve() } }),
    ],
  ]
  test.each(badInputs)('拒绝%s', (_name, mutate) => {
    expect(() => unchecked(mutate(input()))).toThrow()
  })

  test('读取必要字段也不能执行 getter', () => {
    const getter = mock(() => report())
    const valueInput = Object.defineProperty(input(), 'report', {
      get: getter,
      enumerable: true,
    })
    expect(() => unchecked(valueInput)).toThrow('访问器')
    expect(getter).not.toHaveBeenCalled()
    const stream = Object.defineProperty({ ...report().stream }, 'result', {
      get: getter,
      enumerable: true,
    })
    expect(() =>
      unchecked({
        ...input(),
        report: { stream, exit: { status: 'fulfilled' } },
      }),
    ).toThrow('访问器')
    expect(getter).not.toHaveBeenCalled()
  })

  const badPositions: readonly [
    string,
    (value: PersistenceEventPosition) => unknown,
  ][] = [
    ['跨 Profile', (v) => ({ ...v, profileId: 'other' })],
    ['跨 Thread', (v) => ({ ...v, threadId: 'other' })],
    ['序号不连续', (v) => ({ ...v, seq: 12 })],
    ['额外 Turn', (v) => ({ ...v, turnId: 'other' })],
    ['错误版本', (v) => ({ ...v, schemaVersion: 2 })],
    ['空事件身份', (v) => ({ ...v, eventId: '' })],
  ]
  test.each(badPositions)('实际位置%s不消费', (_name, mutate) => {
    const create = planTurnSettlement(input()).facts[0]
    if (!create) throw new Error('缺少工厂')
    expect(() =>
      Reflect.apply(create, undefined, [mutate(position(11)), 250]),
    ).toThrow()
  })

  test.each([-1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    '拒绝非法结算时间 %s',
    (now) => {
      const create = planTurnSettlement(input()).facts[0]
      if (!create) throw new Error('缺少工厂')
      expect(() => create(position(11), now)).toThrow('安全整数')
    },
  )
})
