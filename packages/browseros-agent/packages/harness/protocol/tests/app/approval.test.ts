import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  type APPROVAL_RESPOND_METHOD,
  type ApprovalDecision,
  ApprovalDecisionSchema,
  type ApprovalRespondParams,
  ApprovalRespondParamsSchema,
  type ApprovalRespondRequest,
  ApprovalRespondRequestSchema,
  type ApprovalRespondResult,
  ApprovalRespondResultSchema,
  ApprovalRespondSuccessResponseSchema,
  type PendingApproval,
  PendingApprovalSchema,
} from '../../src/app/approval'
import { HARNESS_ERROR_CODES } from '../../src/rpc/errors'
import {
  JsonRpcErrorResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import fixtures from './fixtures/approval.json'
import threadFixtures from './fixtures/thread.json'
import turnFixtures from './fixtures/turn.json'

/** 审批决定使用独立 RPC 请求，响应只确认决定已经记录。 */
describe('approval/respond 消息', () => {
  test.each([
    { name: 'request', schema: ApprovalRespondRequestSchema },
    { name: 'response', schema: ApprovalRespondSuccessResponseSchema },
  ] as const)('$name 可以通过 JSON 往返及通用 RPC 解析', ({ name, schema }) => {
    const message = schema.parse(fixtures[name])
    expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
      success: true,
      data: fixtures[name],
    })
  })

  test.each([0, 'ui:approval:1'])('保留有效请求 ID %s', (id) => {
    expect(
      ApprovalRespondRequestSchema.parse({ ...fixtures.request, id }).id,
    ).toBe(id)
    expect(
      ApprovalRespondSuccessResponseSchema.parse({ ...fixtures.response, id })
        .id,
    ).toBe(id)
  })

  test('完整请求必须提供 ID 和参数对象', () => {
    const { id: _id, ...notification } = fixtures.request
    const { params: _params, ...withoutParams } = fixtures.request
    expect(ApprovalRespondRequestSchema.safeParse(notification).success).toBe(
      false,
    )
    expect(ApprovalRespondRequestSchema.safeParse(withoutParams).success).toBe(
      false,
    )
  })

  test.each([
    { jsonrpc: '1.0' },
    { id: null },
    { id: 0.5 },
    { method: 'approval/requested' },
    { params: undefined },
    { params: null },
    { result: { decision: 'approve_once' } },
    { profileId: 'other-profile' },
  ])('拒绝错版、通知名和混合请求 envelope %#', (changes) => {
    expect(
      ApprovalRespondRequestSchema.safeParse({
        ...fixtures.request,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each([
    { jsonrpc: '1.0' },
    { id: null },
    { result: undefined },
    { result: null },
    { method: 'approval/respond' },
    { params: {} },
    { error: { code: -32603, message: 'Failure' } },
  ])('拒绝无效或混合成功响应 envelope %#', (changes) => {
    expect(
      ApprovalRespondSuccessResponseSchema.safeParse({
        ...fixtures.response,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 审批不提供永久放行、会话放行或隐式取消 Turn 的决定。 */
describe('审批决定与提交参数', () => {
  test.each(['approve_once', 'reject'])('接受一次性决定 %s', (decision) => {
    expect(ApprovalDecisionSchema.parse(decision)).toBe(decision)
    expect(
      ApprovalRespondParamsSchema.parse({
        ...fixtures.request.params,
        decision,
      }).decision,
    ).toBe(decision)
  })

  test.each([
    'approve',
    'acceptForSession',
    'always',
    'cancel',
    'unavailable',
    '',
    true,
    null,
  ])('拒绝未定义的决定 %s', (decision) => {
    expect(ApprovalDecisionSchema.safeParse(decision).success).toBe(false)
  })

  test('所有目标与决定字段都必须提供', () => {
    for (const key of Object.keys(fixtures.request.params)) {
      const params: Record<string, unknown> = { ...fixtures.request.params }
      delete params[key]
      expect(ApprovalRespondParamsSchema.safeParse(params).success).toBe(false)
    }
  })

  test.each([
    { approvalId: '' },
    { threadId: '' },
    { turnId: '' },
    { invocationId: '' },
    { invocationId: null },
    { decision: undefined },
    { profileId: 'other-profile' },
    { subjectId: 'other-subject' },
    { delegationId: 'delegation_1' },
    { parentTurnId: 'turn_parent' },
    { arguments: { text: 'changed' } },
    { argumentsDigest: 'replacement-digest' },
    { resourceScopeSummary: 'all-pages' },
    { policyRevision: 'replacement-policy' },
    { expiresAt: Number.MAX_SAFE_INTEGER },
    { grants: ['browser.write'] },
    { clientRequestId: 'another-key' },
  ])('拒绝无效目标和覆盖审批绑定的字段 %#', (changes) => {
    expect(
      ApprovalRespondParamsSchema.safeParse({
        ...fixtures.request.params,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('拒绝数组形式的参数对象', () => {
    expect(ApprovalRespondParamsSchema.safeParse([]).success).toBe(false)
  })

  test('RPC id 改变时保留原审批身份与决定，不生成新的幂等键', () => {
    const first = ApprovalRespondRequestSchema.parse(fixtures.request)
    const retry = ApprovalRespondRequestSchema.parse({
      ...fixtures.request,
      id: 'ui:approval:retry',
    })
    expect(first.id).not.toBe(retry.id)
    expect(retry.params).toEqual(first.params)
  })
})

/** 待决数据由服务端发布，展示说明不作为机器授权规则。 */
describe('待决审批数据', () => {
  test.each([fixtures.pending, fixtures.delegatedPending])(
    '待决数据可以通过 JSON 往返 %#',
    (value) => {
      const pending = PendingApprovalSchema.parse(value)
      expect<unknown>(
        PendingApprovalSchema.parse(JSON.parse(JSON.stringify(pending))),
      ).toEqual(value)
    },
  )

  test('省略可选委派身份时不自动填充字段', () => {
    const pending = PendingApprovalSchema.parse(fixtures.pending)
    expect(Object.hasOwn(pending, 'delegationId')).toBe(false)
  })

  test('非委派数据的每个字段都必须显式提供', () => {
    for (const key of Object.keys(fixtures.pending)) {
      const pending: Record<string, unknown> = { ...fixtures.pending }
      delete pending[key]
      expect(PendingApprovalSchema.safeParse(pending).success).toBe(false)
    }
  })

  test('时间为 Unix 毫秒，Schema 不根据本机时钟判断是否仍待决', () => {
    const pending = PendingApprovalSchema.parse({
      ...fixtures.pending,
      argumentsSummary: '',
      requestedAt: 0,
      expiresAt: 1,
    })
    expect(pending.requestedAt).toBe(0)
    expect(pending.expiresAt).toBe(1)
    expect(pending.argumentsSummary).toBe('')
  })

  test('不透明摘要与策略版本原样保留，不猜测哈希算法或版本格式', () => {
    const fields = {
      argumentsDigest: ' digest/ABC+= ',
      policyRevision: 'policy:rev/2',
    }
    const pending = PendingApprovalSchema.parse({
      ...fixtures.pending,
      ...fields,
    })
    expect(pending.argumentsDigest).toBe(fields.argumentsDigest)
    expect(pending.policyRevision).toBe(fields.policyRevision)
  })

  test.each([
    { approvalId: '' },
    { profileId: '' },
    { threadId: '' },
    { turnId: '' },
    { invocationId: '' },
    { toolName: '' },
    { reason: '' },
    { argumentsDigest: '' },
    { argumentsSummary: null },
    { resourceScopeSummary: '' },
    { policyRevision: '' },
    { requestedAt: -1 },
    { requestedAt: 0.5 },
    { expiresAt: fixtures.pending.requestedAt },
    { expiresAt: fixtures.pending.requestedAt - 1 },
    { expiresAt: Infinity },
    { expiresAt: Number.MAX_SAFE_INTEGER + 1 },
    { expiresAt: '2026-11-01T00:03:00Z' },
    { delegationId: '' },
    { delegationId: undefined },
    { decision: 'approve_once' },
    { status: 'approved' },
    { credentials: { token: 'private-token' } },
    { grants: ['browser.write'] },
  ])('拒绝不完整绑定、错误时间和额外状态/授权字段 %#', (changes) => {
    expect(
      PendingApprovalSchema.safeParse({ ...fixtures.pending, ...changes })
        .success,
    ).toBe(false)
  })

  test('顶层审批复用实际 Turn，子审批保留子身份及委派来源', () => {
    const pending = PendingApprovalSchema.parse(fixtures.pending)
    const child = PendingApprovalSchema.parse(fixtures.delegatedPending)
    const delegatedThread = threadFixtures.list.response.result.items[0]
    expect(pending.turnId).toBe(turnFixtures.read.response.result.turn.turnId)
    expect(pending.threadId).toBe(
      turnFixtures.read.response.result.turn.threadId,
    )
    expect(child.threadId).toBe(delegatedThread.threadId)
    expect(child.delegationId).toBe(delegatedThread.origin.delegationId)
    expect(child.profileId).toBe(delegatedThread.profileId)
    expect(child.threadId).not.toBe(pending.threadId)
    expect(child.turnId).not.toBe(pending.turnId)
    const params = ApprovalRespondParamsSchema.parse({
      approvalId: child.approvalId,
      threadId: child.threadId,
      turnId: child.turnId,
      invocationId: child.invocationId,
      decision: 'reject',
    })
    expect(params.turnId).toBe(child.turnId)
  })
})

/** 决定提交成功与工具执行成功、授权当前有效性分别处理。 */
describe('审批决定提交凭据', () => {
  test.each(['approve_once', 'reject'])(
    '决定 %s 都能得到 recorded 提交凭据',
    (decision) => {
      const receipt = ApprovalRespondResultSchema.parse({
        ...fixtures.response.result,
        decision,
      })
      expect(receipt.status).toBe('recorded')
      expect(receipt.decision).toBe(decision)
    },
  )

  test('凭据保留审批目标和原决定时间/事件序号', () => {
    const pending = PendingApprovalSchema.parse(fixtures.pending)
    const result = ApprovalRespondResultSchema.parse(fixtures.response.result)
    expect(result.approvalId).toBe(pending.approvalId)
    expect(result.threadId).toBe(pending.threadId)
    expect(result.turnId).toBe(pending.turnId)
    expect(result.invocationId).toBe(pending.invocationId)
    expect(result.decidedAt).toBe(fixtures.response.result.decidedAt)
    expect(result.decidedSeq).toBe(fixtures.response.result.decidedSeq)
  })

  test('决定时间允许 Unix 毫秒 0，序号使用正安全整数', () => {
    const result = ApprovalRespondResultSchema.parse({
      ...fixtures.response.result,
      decidedAt: 0,
      decidedSeq: Number.MAX_SAFE_INTEGER,
    })
    expect(result.decidedAt).toBe(0)
    expect(result.decidedSeq).toBe(Number.MAX_SAFE_INTEGER)
  })

  test('所有凭据字段都必填', () => {
    for (const key of Object.keys(fixtures.response.result)) {
      const result: Record<string, unknown> = { ...fixtures.response.result }
      delete result[key]
      expect(ApprovalRespondResultSchema.safeParse(result).success).toBe(false)
    }
  })

  test.each([
    { approvalId: '' },
    { threadId: '' },
    { turnId: '' },
    { invocationId: '' },
    { decision: 'approve' },
    { status: 'approved' },
    { status: 'executed' },
    { decidedAt: -1 },
    { decidedAt: undefined },
    { decidedSeq: 0 },
    { decidedSeq: 1.5 },
    { decidedSeq: Number.MAX_SAFE_INTEGER + 1 },
    { throughSeq: 20 },
    { grants: ['browser.write'] },
    { output: 'tool-result' },
    { consumed: true },
  ])('拒绝错误凭据或混入的当前状态/执行结果 %#', (changes) => {
    expect(
      ApprovalRespondResultSchema.safeParse({
        ...fixtures.response.result,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('过期失败复用已有 RPC 业务错误，与成功提交凭据互斥', () => {
    const response = JsonRpcErrorResponseSchema.parse(
      fixtures.expiredErrorResponse,
    )
    expect(response.error.data).toMatchObject({
      code: HARNESS_ERROR_CODES.APPROVAL_EXPIRED,
      retryable: false,
      approvalId: fixtures.pending.approvalId,
    })
    expect<unknown>(parseJsonRpcMessage(JSON.stringify(response))).toEqual({
      success: true,
      data: fixtures.expiredErrorResponse,
    })
    expect(
      ApprovalRespondSuccessResponseSchema.safeParse(response).success,
    ).toBe(false)
  })
})

/** JSON 守卫先于业务字段读取，静态类型与运行时 Schema 保持一致。 */
describe('审批协议的 JSON 和类型边界', () => {
  test('拒绝待决数据与响应参数中的 getter，且不触发读取', () => {
    let reads = 0
    const pending = { ...fixtures.pending }
    const params = { ...fixtures.request.params }
    for (const value of [pending, params]) {
      Object.defineProperty(value, 'approvalId', {
        enumerable: true,
        get() {
          reads += 1
          return 'unsafe'
        },
      })
    }
    expect(PendingApprovalSchema.safeParse(pending).success).toBe(false)
    expect(
      ApprovalRespondRequestSchema.safeParse({ ...fixtures.request, params })
        .success,
    ).toBe(false)
    expect(reads).toBe(0)
  })

  test('Schema 单向推导保留字段与完整请求的固定方法类型', () => {
    expectTypeOf(
      ApprovalDecisionSchema.parse('approve_once'),
    ).toEqualTypeOf<ApprovalDecision>()
    expectTypeOf(
      PendingApprovalSchema.parse(fixtures.pending),
    ).toEqualTypeOf<PendingApproval>()
    expectTypeOf(
      ApprovalRespondParamsSchema.parse(fixtures.request.params),
    ).toEqualTypeOf<ApprovalRespondParams>()
    expectTypeOf(
      ApprovalRespondResultSchema.parse(fixtures.response.result),
    ).toEqualTypeOf<ApprovalRespondResult>()
    const request: ApprovalRespondRequest = ApprovalRespondRequestSchema.parse(
      fixtures.request,
    )
    expectTypeOf(request.method).toEqualTypeOf<typeof APPROVAL_RESPOND_METHOD>()
  })
})
