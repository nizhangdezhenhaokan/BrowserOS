import { describe, expect, expectTypeOf, test } from 'bun:test'
import { ThreadSnapshotSchema } from '../../src/app/thread'
import {
  isTerminalTurnStatus,
  matchesThreadTurn,
  ThreadTurnReadParamsSchema,
  ThreadTurnViewSchema,
  TURN_INTERRUPT_METHOD,
  TURN_READ_METHOD,
  TURN_START_METHOD,
  type Turn,
  TurnBudgetLimitsSchema,
  TurnErrorSchema,
  TurnInputItemSchema,
  TurnInputSchema,
  TurnInterruptParamsSchema,
  TurnInterruptRequestSchema,
  TurnInterruptResultSchema,
  TurnInterruptSuccessResponseSchema,
  TurnReadParamsSchema,
  TurnReadRequestSchema,
  TurnReadResultSchema,
  TurnReadSuccessResponseSchema,
  TurnSchema,
  type TurnSnapshot,
  TurnSnapshotSchema,
  type TurnStartParams,
  TurnStartParamsSchema,
  type TurnStartRequest,
  TurnStartRequestSchema,
  TurnStartResultSchema,
  TurnStartSuccessResponseSchema,
  type TurnStatus,
  TurnStatusSchema,
  type TurnTerminalStatus,
  TurnTerminalStatusSchema,
} from '../../src/app/turn'
import { parseJsonRpcMessage } from '../../src/rpc/schema'
import threadFixtures from './fixtures/thread.json'
import fixtures from './fixtures/turn.json'

/** 三个公开方法都必须保留请求 ID、参数和各自的固定方法名。 */
const methods = [
  {
    name: 'start',
    method: TURN_START_METHOD,
    requestSchema: TurnStartRequestSchema,
    responseSchema: TurnStartSuccessResponseSchema,
    fixture: fixtures.start,
  },
  {
    name: 'read',
    method: TURN_READ_METHOD,
    requestSchema: TurnReadRequestSchema,
    responseSchema: TurnReadSuccessResponseSchema,
    fixture: fixtures.read,
  },
  {
    name: 'interrupt',
    method: TURN_INTERRUPT_METHOD,
    requestSchema: TurnInterruptRequestSchema,
    responseSchema: TurnInterruptSuccessResponseSchema,
    fixture: fixtures.interrupt,
  },
] as const

for (const {
  name,
  method,
  requestSchema,
  responseSchema,
  fixture,
} of methods) {
  describe(`turn/${name} 消息`, () => {
    test('完整请求和响应保持格式，并通过通用 RPC 解析往返', () => {
      const request = requestSchema.parse(fixture.request)
      const response = responseSchema.parse(fixture.response)
      expect(request.method).toBe(method)
      expect(response.id).toBe(request.id)
      for (const message of [request, response]) {
        expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
          success: true,
          data: message,
        })
      }
    })

    test('保留 0 和字符串 ID', () => {
      for (const id of [0, 'ui:turn:1']) {
        expect(requestSchema.parse({ ...fixture.request, id }).id).toBe(id)
        expect(responseSchema.parse({ ...fixture.response, id }).id).toBe(id)
      }
    })

    test('拒绝缺少请求 ID 或参数对象的消息', () => {
      const { id: _id, ...notification } = fixture.request
      const { params: _params, ...withoutParams } = fixture.request
      expect(requestSchema.safeParse(notification).success).toBe(false)
      expect(requestSchema.safeParse(withoutParams).success).toBe(false)
    })

    test.each([
      { jsonrpc: '1.0' },
      { id: null },
      { id: 0.5 },
      { method: 'turn/unknown' },
      { params: undefined },
      { result: {} },
      { profileId: 'other-profile' },
    ])('拒绝错误或混合请求 envelope %#', (changes) => {
      expect(
        requestSchema.safeParse({ ...fixture.request, ...changes }).success,
      ).toBe(false)
    })

    test.each([
      { jsonrpc: '1.0' },
      { id: null },
      { result: undefined },
      { method: 'turn/read' },
      { params: {} },
      { error: { code: -32603, message: 'Failure' } },
    ])('拒绝错误或混合成功响应 envelope %#', (changes) => {
      expect(
        responseSchema.safeParse({ ...fixture.response, ...changes }).success,
      ).toBe(false)
    })
  })
}

/** 状态分类依据执行语义，不能把取消中当作已释放线程槽位。 */
describe('执行状态与终态', () => {
  test.each([
    { status: 'created', terminal: false },
    { status: 'running', terminal: false },
    { status: 'waiting_approval', terminal: false },
    { status: 'waiting_remote', terminal: false },
    { status: 'cancelling', terminal: false },
    { status: 'completed', terminal: true },
    { status: 'failed', terminal: true },
    { status: 'cancelled', terminal: true },
    { status: 'interrupted', terminal: true },
  ])('$status 的终态分类正确', ({ status, terminal }) => {
    const parsed = TurnStatusSchema.parse(status)
    expect(isTerminalTurnStatus(parsed)).toBe(terminal)
    expect(TurnTerminalStatusSchema.safeParse(parsed).success).toBe(terminal)
  })

  test.each([
    'CREATED',
    'inProgress',
    'paused',
    'waiting_child',
    'steering',
    '',
  ])('拒绝未定义的状态 %s', (status) => {
    expect(TurnStatusSchema.safeParse(status).success).toBe(false)
  })
})

/** 输入只允许首期明确支持的文本项，不会把客户端字段转成权限。 */
describe('执行输入与启动参数', () => {
  test('保留多个文本项的原文及顺序', () => {
    const input = [
      { type: 'text', text: '  first\n' },
      { type: 'text', text: 'second' },
    ]
    expect<unknown>(TurnInputSchema.parse(input)).toEqual(input)
    expect(TurnInputItemSchema.parse({ type: 'text', text: ' ' }).text).toBe(
      ' ',
    )
  })

  test.each([
    { input: [] },
    { input: null },
    { input: 'text' },
    { input: [{ type: 'text', text: '' }] },
    { input: [{ type: 'text', text: null }] },
    { input: [{ type: 'text', text: undefined }] },
    { input: [{ type: 'image', url: 'https://example.test/image.png' }] },
    { input: [{ type: 'tool_result', output: 'done' }] },
    { input: [{ type: 'text', text: 'text', role: 'system' }] },
    { input: [{ type: 'text', text: 'text', itemId: 'chosen-by-client' }] },
    { input: [{ type: 'text', text: 'text', grants: ['browser.write'] }] },
  ])('拒绝空输入、非法项及额外角色/权限字段 %#', ({ input }) => {
    expect(TurnInputSchema.safeParse(input).success).toBe(false)
  })

  test('最小启动参数与设计示例一致，不自动填入预算', () => {
    const { budget: _budget, ...params } = fixtures.start.request.params
    const parsed = TurnStartParamsSchema.parse(params)
    expect<unknown>(parsed).toEqual(params)
    expect(Object.hasOwn(parsed, 'budget')).toBe(false)
  })

  test.each([
    { threadId: '' },
    { clientRequestId: '' },
    { clientRequestId: undefined },
    { budget: undefined },
    { profileId: 'other-profile' },
    { subjectId: 'other-subject' },
    { driver: 'acp' },
    { agentDefinitionId: 'browser' },
    { providerId: 'other-provider' },
    { grants: ['browser.write'] },
    { parentTurnId: 'turn_parent' },
    { turnId: 'client-chosen-turn' },
  ])('拒绝无效启动字段和执行配置覆盖 %#', (changes) => {
    expect(
      TurnStartParamsSchema.safeParse({
        ...fixtures.start.request.params,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('RPC id 改变时仍原样保留持久幂等键和输入', () => {
    const first = TurnStartRequestSchema.parse(fixtures.start.request)
    const retry = TurnStartRequestSchema.parse({
      ...fixtures.start.request,
      id: 2,
    })
    expect(first.id).not.toBe(retry.id)
    expect(retry.params).toEqual(first.params)
  })
})

/** 预算仅描述上限的格式，不在协议模块模拟服务端配额求交。 */
describe('执行预算限制', () => {
  const fields = [
    'maxSteps',
    'maxModelAttempts',
    'maxToolCalls',
    'maxInputTokens',
    'maxOutputTokens',
    'timeoutMs',
    'maxConcurrency',
    'maxArtifactBytes',
  ] as const

  test('允许省略全部预算字段，不填默认值', () => {
    expect(TurnBudgetLimitsSchema.parse({})).toEqual({})
  })

  test.each([...fields])('%s 支持安全整数上界且拒绝显式 undefined', (field) => {
    const budget = { [field]: Number.MAX_SAFE_INTEGER }
    expect<unknown>(TurnBudgetLimitsSchema.parse(budget)).toEqual(budget)
    expect(
      TurnBudgetLimitsSchema.safeParse({ [field]: undefined }).success,
    ).toBe(false)
  })

  test.each([...fields])('%s 拒绝负数、小数、非有限数和字符串', (field) => {
    for (const value of [
      -1,
      0.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
    ]) {
      expect(TurnBudgetLimitsSchema.safeParse({ [field]: value }).success).toBe(
        false,
      )
    }
  })

  test('计数、token 和 artifact 预算允许 0，时间与并发必须为正数', () => {
    const zeros = {
      maxSteps: 0,
      maxModelAttempts: 0,
      maxToolCalls: 0,
      maxInputTokens: 0,
      maxOutputTokens: 0,
      maxArtifactBytes: 0,
    }
    expect<unknown>(TurnBudgetLimitsSchema.parse(zeros)).toEqual(zeros)
    expect(TurnBudgetLimitsSchema.safeParse({ timeoutMs: 0 }).success).toBe(
      false,
    )
    expect(
      TurnBudgetLimitsSchema.safeParse({ maxConcurrency: 0 }).success,
    ).toBe(false)
  })

  test('拒绝未知预算字段和 null 预算', () => {
    expect(TurnBudgetLimitsSchema.safeParse({ unlimited: true }).success).toBe(
      false,
    )
    expect(
      TurnStartParamsSchema.safeParse({
        ...fixtures.start.request.params,
        budget: null,
      }).success,
    ).toBe(false)
  })
})

/** 接纳响应始终描述原接纳事实，不能把它当成最新运行状态。 */
describe('执行接纳凭据', () => {
  test('与读取快照关联同一 Thread/Turn、接纳序号和幂等键', () => {
    const result = TurnStartResultSchema.parse(fixtures.start.response.result)
    const snapshot = TurnReadResultSchema.parse(fixtures.read.response.result)
    expect(result.threadId).toBe(snapshot.turn.threadId)
    expect(result.turnId).toBe(snapshot.turn.turnId)
    expect(result.acceptedSeq).toBe(snapshot.turn.acceptedSeq)
    expect(snapshot.turn.clientRequestId).toBe(
      fixtures.start.request.params.clientRequestId,
    )
    expect(result.status).toBe('created')
    expect(snapshot.turn.status).toBe('running')
  })

  test.each([
    { status: 'running' },
    { acceptedSeq: 0 },
    { acceptedSeq: 0.5 },
    { threadId: '' },
    { turnId: '' },
    { clientRequestId: 'send_001' },
    { throughSeq: 12 },
  ])('拒绝当前状态或额外字段替代接纳凭据 %#', (changes) => {
    expect(
      TurnStartResultSchema.safeParse({
        ...fixtures.start.response.result,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 运行数据的时间与错误必须符合状态，历史迁移本身由控制服务保证。 */
describe('执行数据与快照', () => {
  const base = fixtures.read.response.result.turn
  const error = fixtures.failedTurn.error

  test.each([
    { status: 'created', startedAt: null, completedAt: null, error: null },
    {
      status: 'running',
      startedAt: base.startedAt,
      completedAt: null,
      error: null,
    },
    {
      status: 'waiting_approval',
      startedAt: base.startedAt,
      completedAt: null,
      error: null,
    },
    {
      status: 'waiting_remote',
      startedAt: base.startedAt,
      completedAt: null,
      error: null,
    },
    { status: 'cancelling', startedAt: null, completedAt: null, error: null },
    {
      status: 'completed',
      startedAt: base.startedAt,
      completedAt: base.startedAt + 1,
      error: null,
    },
    { status: 'failed', startedAt: null, completedAt: base.createdAt, error },
    {
      status: 'cancelled',
      startedAt: null,
      completedAt: base.createdAt,
      error: null,
    },
    {
      status: 'interrupted',
      startedAt: null,
      completedAt: base.createdAt,
      error,
    },
  ])('允许 $status 的有效时间和错误字段', (changes) => {
    const turn = TurnSchema.parse({ ...base, ...changes })
    expect(turn.status).toBe(changes.status)
  })

  test('驱动启动前失败、异常中断无诊断以及取消中已开始都可表达', () => {
    expect<unknown>(TurnSchema.parse(fixtures.failedTurn)).toEqual(
      fixtures.failedTurn,
    )
    expect(
      TurnSchema.parse({
        ...base,
        status: 'interrupted',
        completedAt: base.startedAt,
        error: null,
      }).error,
    ).toBeNull()
    expect(TurnSchema.parse({ ...base, status: 'cancelling' }).startedAt).toBe(
      base.startedAt,
    )
  })

  test.each(['native-loop', 'acp', 'tool-task'])(
    '复用唯一驱动种类 %s',
    (driver) => {
      expect(TurnSchema.parse({ ...base, driver }).driver).toBe(driver)
    },
  )

  test('公共数据的每个字段都必须显式提供', () => {
    for (const key of Object.keys(base)) {
      const input: Record<string, unknown> = { ...base }
      delete input[key]
      expect(TurnSchema.safeParse(input).success).toBe(false)
    }
  })

  const invalidChanges: Record<string, unknown>[] = [
    { threadId: '' },
    { turnId: '' },
    { clientRequestId: '' },
    { driver: 'unknown' },
    { acceptedSeq: 0 },
    { createdAt: -1 },
    { startedAt: base.createdAt - 1 },
    { status: 'completed', completedAt: base.startedAt - 1 },
    { status: 'created' },
    { status: 'running', startedAt: null },
    { status: 'waiting_approval', startedAt: null },
    { status: 'waiting_remote', startedAt: null },
    { status: 'completed', startedAt: null, completedAt: base.createdAt },
    { status: 'failed', completedAt: base.startedAt, error: null },
    { status: 'running', error },
    { status: 'cancelled', completedAt: base.startedAt, error },
    { status: 'completed', completedAt: base.startedAt, error },
    { status: 'running', completedAt: base.startedAt },
    { completedAt: undefined },
    { profileId: 'other-profile' },
    { config: { token: 'private-token' } },
  ]

  test.each(invalidChanges)('拒绝错误身份、时间和状态组合 %#', (changes) => {
    expect(TurnSchema.safeParse({ ...base, ...changes }).success).toBe(false)
  })

  test.each(['completed', 'failed', 'cancelled', 'interrupted'])(
    '%s 终态必须有结束时间',
    (status) => {
      expect(
        TurnSchema.safeParse({
          ...base,
          status,
          error: status === 'failed' ? error : null,
        }).success,
      ).toBe(false)
    },
  )

  test.each([
    {},
    { code: '', message: 'failure' },
    { code: 'MODEL_FAILED', message: '' },
    { code: 'MODEL_FAILED', message: 'failure', stack: 'private-stack' },
    { code: 'MODEL_FAILED', message: 'failure', retryable: true },
  ])('执行错误要求非空摘要，不混入原始错误或重试授权 %#', (value) => {
    expect(TurnErrorSchema.safeParse(value).success).toBe(false)
  })

  test.each([0, 11, 12.5, '15', undefined])('拒绝快照序号 %s', (throughSeq) => {
    expect(
      TurnSnapshotSchema.safeParse({ turn: base, throughSeq }).success,
    ).toBe(false)
  })

  test('快照可停在接纳序号，并与线程快照使用同一 Thread 游标', () => {
    const snapshot = TurnSnapshotSchema.parse({
      turn: { ...base, status: 'created', startedAt: null },
      throughSeq: 12,
    })
    const thread = ThreadSnapshotSchema.parse({
      ...threadFixtures.read.response.result,
      activeTurnId: base.turnId,
      throughSeq: snapshot.throughSeq,
    })
    expect(thread.thread.threadId).toBe(snapshot.turn.threadId)
    expect(thread.activeTurnId).toBe(snapshot.turn.turnId)
    expect(thread.throughSeq).toBe(snapshot.throughSeq)
  })

  test('拒绝快照上的未知字段和未应用到接纳事实的游标', () => {
    expect(
      TurnReadResultSchema.safeParse({
        ...fixtures.read.response.result,
        items: [],
      }).success,
    ).toBe(false)
    expect(
      TurnReadResultSchema.safeParse({
        turn: base,
        throughSeq: base.acceptedSeq - 1,
      }).success,
    ).toBe(false)
  })
})

/** 中断目标必须明确，成功确认并不保证执行已经停止。 */
describe('查询与中断目标', () => {
  test.each([
    {},
    { threadId: 'thr_1' },
    { turnId: 'turn_1' },
    { threadId: '', turnId: 'turn_1' },
    { threadId: 'thr_1', turnId: '' },
    { threadId: 'thr_1', turnId: null },
    { threadId: 'thr_1', turnId: 'turn_1', profileId: 'other-profile' },
    { threadId: 'thr_1', turnId: 'turn_1', current: true },
    { threadId: 'thr_1', turnId: 'turn_1', input: [] },
  ])('拒绝模糊、非法或带额外字段的目标 %#', (params) => {
    expect(TurnReadParamsSchema.safeParse(params).success).toBe(false)
    expect(TurnInterruptParamsSchema.safeParse(params).success).toBe(false)
  })

  test.each(['cancelling', 'completed', 'failed', 'cancelled', 'interrupted'])(
    '中断确认允许 %s',
    (status) => {
      expect(
        TurnInterruptResultSchema.parse({
          ...fixtures.interrupt.response.result,
          status,
        }).status,
      ).toBe(status)
    },
  )

  test.each(['created', 'running', 'waiting_approval', 'waiting_remote'])(
    '中断确认不能停留在 %s',
    (status) => {
      expect(
        TurnInterruptResultSchema.safeParse({
          ...fixtures.interrupt.response.result,
          status,
        }).success,
      ).toBe(false)
    },
  )

  test('中断确认必须明确目标和已提交的事件边界', () => {
    const result = fixtures.interrupt.response.result
    for (const changes of [
      { threadId: '' },
      { turnId: '' },
      { throughSeq: 0 },
      { rolledBack: true },
    ]) {
      expect(
        TurnInterruptResultSchema.safeParse({ ...result, ...changes }).success,
      ).toBe(false)
    }
  })
})

/** JSON 守卫与类型推导在业务 Schema 中继续有效。 */
describe('执行协议的 JSON 和类型边界', () => {
  test('在读取嵌套输入 getter 前拒绝请求', () => {
    let reads = 0
    const item = { type: 'text' }
    Object.defineProperty(item, 'text', {
      enumerable: true,
      get() {
        reads += 1
        return 'unsafe'
      },
    })
    expect(
      TurnStartRequestSchema.safeParse({
        ...fixtures.start.request,
        params: { ...fixtures.start.request.params, input: [item] },
      }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })

  test('保留 Schema 推导、请求方法字面量与终态收窄类型', () => {
    expectTypeOf(
      TurnStartParamsSchema.parse(fixtures.start.request.params),
    ).toEqualTypeOf<TurnStartParams>()
    expectTypeOf(
      TurnSchema.parse(fixtures.read.response.result.turn),
    ).toEqualTypeOf<Turn>()
    expectTypeOf(
      TurnReadResultSchema.parse(fixtures.read.response.result),
    ).toEqualTypeOf<TurnSnapshot>()
    const request: TurnStartRequest = TurnStartRequestSchema.parse(
      fixtures.start.request,
    )
    expectTypeOf(request.method).toEqualTypeOf<typeof TURN_START_METHOD>()
    const status: TurnStatus = TurnStatusSchema.parse('cancelled')
    if (isTerminalTurnStatus(status)) {
      expectTypeOf(status).toEqualTypeOf<TurnTerminalStatus>()
    }
  })
})

describe('thread/turn/read 原根会话执行状态', () => {
  const target = ThreadTurnReadParamsSchema.parse(
    fixtures.threadTurn.request.params,
  )
  const view = ThreadTurnViewSchema.parse(fixtures.threadTurn.response.result)
  test('完整 Turn 仍保留现有库和事件的序列化字段顺序', () => {
    const record = fixtures.read.response.result.turn
    expect(JSON.stringify(TurnSchema.parse(record))).toBe(
      JSON.stringify(record),
    )
  })
  test('精确绑定原引用、接纳下界和当前水位', () => {
    expect(matchesThreadTurn(target, view)).toBe(true)
    for (const patch of [
      { threadId: 'foreign' },
      { turnId: 'next' },
      { throughSeq: 11 },
      { throughSeq: 19 },
    ])
      expect(matchesThreadTurn({ ...target, ...patch }, view)).toBe(false)
  })
  test('拒绝越权参数、私有字段及矛盾时间', () => {
    for (const patch of [
      { profileId: 'p' },
      { turnId: '' },
      { throughSeq: 0 },
      { throughSeq: undefined },
    ])
      expect(
        ThreadTurnReadParamsSchema.safeParse({ ...target, ...patch }).success,
      ).toBe(false)
    for (const patch of [
      { clientRequestId: 'secret' },
      { error: null },
      { driver: 'native-loop' },
      { throughSeq: 12 },
      { status: 'running' },
      { completedAt: 0 },
      { startedAt: null },
    ])
      expect(
        ThreadTurnViewSchema.safeParse({ ...view, ...patch }).success,
      ).toBe(false)
  })
})
