import { describe, expect, expectTypeOf, test } from 'bun:test'
import { createPaginationResultSchema } from '../../src/app/common'
import {
  ApprovalItemPayloadSchema,
  ApprovalItemStatusSchema,
  ArtifactReferenceItemPayloadSchema,
  AssistantMessageItemPayloadSchema,
  AssistantMessageStatusSchema,
  ContextCompactionItemPayloadSchema,
  DelegationReferenceSchema,
  ExpertTaskReferenceItemPayloadSchema,
  ItemErrorSchema,
  type ItemPayload,
  ItemPayloadSchema,
  type ThreadItem,
  ThreadItemSchema,
  type ToolCallItemPayload,
  ToolCallItemPayloadSchema,
  ToolInvocationStatusSchema,
  UserMessageItemPayloadSchema,
} from '../../src/app/item'
import { TurnErrorSchema, TurnInputSchema } from '../../src/app/turn'
import approvalFixtures from './fixtures/approval.json'
import fixtures from './fixtures/item.json'
import threadFixtures from './fixtures/thread.json'
import turnFixtures from './fixtures/turn.json'

/** 每种公开载荷既能独立校验，也能放入同一 ThreadItem 投影。 */
const variants = [
  { name: 'userMessage', schema: UserMessageItemPayloadSchema },
  { name: 'assistantMessage', schema: AssistantMessageItemPayloadSchema },
  { name: 'toolCall', schema: ToolCallItemPayloadSchema },
  { name: 'approval', schema: ApprovalItemPayloadSchema },
  { name: 'compaction', schema: ContextCompactionItemPayloadSchema },
  { name: 'expertTask', schema: ExpertTaskReferenceItemPayloadSchema },
  { name: 'artifact', schema: ArtifactReferenceItemPayloadSchema },
] as const

for (const { name, schema } of variants) {
  describe(`${name} 公共载荷`, () => {
    const payload = fixtures.payloads[name]

    test('独立 Schema 和联合 Schema 保留完整 JSON 内容', () => {
      expect<unknown>(schema.parse(payload)).toEqual(payload)
      expect<unknown>(ItemPayloadSchema.parse(payload)).toEqual(payload)
    })

    test('完整 Item 可以 JSON 往返，不修改原输入', () => {
      const input = { ...fixtures.base, itemId: `item_${name}`, payload }
      const before = structuredClone(input)
      const item = ThreadItemSchema.parse(input)
      expect<unknown>(
        ThreadItemSchema.parse(JSON.parse(JSON.stringify(item))),
      ).toEqual(before)
      expect(input).toEqual(before)
    })

    test('载荷字段必须完整，不能静默删除额外字段', () => {
      for (const key of Object.keys(payload)) {
        const input: Record<string, unknown> = { ...payload }
        delete input[key]
        expect(schema.safeParse(input).success).toBe(false)
      }
      expect(schema.safeParse({ ...payload, privateData: true }).success).toBe(
        false,
      )
    })
  })
}

/** 公共元数据的时间、序号和归属在投影中必须自洽。 */
describe('ThreadItem 公共边界', () => {
  const base = { ...fixtures.base, payload: fixtures.payloads.userMessage }

  test('公共字段都必须显式提供', () => {
    for (const key of Object.keys(base)) {
      const input: Record<string, unknown> = { ...base }
      delete input[key]
      expect(ThreadItemSchema.safeParse(input).success).toBe(false)
    }
  })

  test('允许 Unix 毫秒 0 和首个已提交序号', () => {
    const item = ThreadItemSchema.parse({
      ...base,
      createdAt: 0,
      updatedAt: 0,
      createdSeq: 1,
      lastSeq: 1,
    })
    expect(item.createdAt).toBe(0)
    expect(item.lastSeq).toBe(1)
  })

  test.each([
    { profileId: '' },
    { threadId: '' },
    { turnId: '' },
    { turnId: undefined },
    { itemId: '' },
    { createdAt: -1 },
    { updatedAt: fixtures.base.createdAt - 1 },
    { updatedAt: 0.5 },
    { createdSeq: 0 },
    { lastSeq: fixtures.base.createdSeq - 1 },
    { lastSeq: Number.MAX_SAFE_INTEGER + 1 },
    { lastSeq: Infinity },
    { cursor: 'page-2' },
    { role: 'system' },
  ])('拒绝错误身份、时间、序号或额外字段 %#', (changes) => {
    expect(ThreadItemSchema.safeParse({ ...base, ...changes }).success).toBe(
      false,
    )
  })

  test.each(
    variants.map(({ name }) => ({ name, payload: fixtures.payloads[name] })),
  )('$name 的空 Turn 关联只允许消息和线程级附件', ({ payload }) => {
    const allowed = [
      'user_message',
      'assistant_message',
      'artifact_reference',
    ].includes(payload.type)
    expect(
      ThreadItemSchema.safeParse({ ...fixtures.base, turnId: null, payload })
        .success,
    ).toBe(allowed)
  })

  test.each([
    { value: {} },
    { value: [] },
    { value: { type: 'unknown', text: 'text' } },
    { value: { type: 'user_message', text: 'wrong-field' } },
  ])('未知载荷不能作为任意 JSON 绕过校验 %#', ({ value }) => {
    expect(ItemPayloadSchema.safeParse(value).success).toBe(false)
  })
})

/** 用户消息复用已接纳输入，助手消息只持有用户可见文本。 */
describe('消息内容', () => {
  test('用户内容与 Turn 输入采用同一格式，原样保留顺序和空白', () => {
    const content = TurnInputSchema.parse([
      { type: 'text', text: ' first\n' },
      { type: 'text', text: 'second' },
    ])
    const payload = UserMessageItemPayloadSchema.parse({
      type: 'user_message',
      content,
    })
    expect(payload.content).toEqual(content)
    expect<unknown>(
      UserMessageItemPayloadSchema.parse(fixtures.payloads.userMessage).content,
    ).toEqual(turnFixtures.start.request.params.input)
  })

  test.each([
    { content: [] },
    { content: [{ type: 'text', text: '' }] },
    { content: [{ type: 'text', text: 'text', role: 'system' }] },
  ])('拒绝空输入或角色注入 %#', (changes) => {
    expect(
      UserMessageItemPayloadSchema.safeParse({
        ...fixtures.payloads.userMessage,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each(['in_progress', 'completed', 'interrupted'])(
    '助手文本状态 %s 可承载空文本',
    (status) => {
      expect(AssistantMessageStatusSchema.parse(status)).toBe(status)
      expect(
        AssistantMessageItemPayloadSchema.parse({
          type: 'assistant_message',
          text: '',
          status,
        }).text,
      ).toBe('')
    },
  )

  test.each([
    { status: 'running' },
    { text: null },
    { reasoning: 'private-reasoning' },
    { modelRequest: {} },
  ])('拒绝错误文本或混入内部模型字段 %#', (changes) => {
    expect(
      AssistantMessageItemPayloadSchema.safeParse({
        ...fixtures.payloads.assistantMessage,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 一次调用的结果状态必须如实表达，不能用 Turn 状态替代。 */
describe('工具调用展示', () => {
  const base = fixtures.payloads.toolCall
  const error = { code: 'TOOL_FAILED', message: '调用失败或结果无法确认' }

  test.each([
    { status: 'prepared', resultSummary: null, error: null, artifactIds: [] },
    { status: 'authorized', resultSummary: null, error: null, artifactIds: [] },
    { status: 'dispatched', resultSummary: null, error: null, artifactIds: [] },
    {
      status: 'succeeded',
      resultSummary: '',
      error: null,
      artifactIds: ['artifact_1'],
    },
    { status: 'failed', resultSummary: '部分输出', error, artifactIds: [] },
    { status: 'cancelled', resultSummary: null, error: null, artifactIds: [] },
    {
      status: 'indeterminate',
      resultSummary: null,
      error,
      artifactIds: ['artifact_1'],
    },
  ])('工具事实状态 $status 与结果/错误一致', (changes) => {
    expect(ToolInvocationStatusSchema.parse(changes.status)).toBe(
      changes.status,
    )
    expect(
      ToolCallItemPayloadSchema.parse({ ...base, ...changes }).status,
    ).toBe(changes.status)
  })

  test.each([
    { invocationId: '' },
    { toolName: '' },
    { argumentsDigest: '' },
    { status: 'running' },
    { status: 'succeeded', resultSummary: null },
    { status: 'succeeded', resultSummary: 'ok', error },
    { status: 'failed', error: null },
    { status: 'indeterminate', error: null },
    { status: 'cancelled', error },
    { resultSummary: 'not-settled' },
    { artifactIds: ['artifact_1'] },
    { artifactIds: [''] },
    { arguments: { text: 'private-input' } },
    { grants: ['browser.write'] },
    { delegation: undefined },
  ])('拒绝伪造结果、非法调用数据或执行参数 %#', (changes) => {
    expect(
      ToolCallItemPayloadSchema.safeParse({ ...base, ...changes }).success,
    ).toBe(false)
  })

  test('错误复用 code/message 格式，不夹带原始堆栈', () => {
    expect(ItemErrorSchema.parse(error)).toEqual(TurnErrorSchema.parse(error))
    expect(
      ItemErrorSchema.safeParse({ ...error, stack: 'private-stack' }).success,
    ).toBe(false)
  })

  test('委派保留在父工具 Item，引用实际独立的子执行', () => {
    const item = ThreadItemSchema.parse({
      ...fixtures.base,
      payload: {
        ...base,
        toolName: 'delegate_agent',
        delegation: fixtures.delegation,
      },
    })
    if (item.payload.type !== 'tool_call') throw new Error('Expected tool item')
    expect(item.payload.delegation?.childThreadId).toBe(
      threadFixtures.list.response.result.items[0].threadId,
    )
    expect(item.payload.invocationId).toBe(base.invocationId)
    expect(Object.hasOwn(item.payload, 'transcript')).toBe(false)
  })

  test.each([
    { delegationId: '' },
    { targetAgentId: '' },
    { childThreadId: '' },
    { childTurnId: '' },
    { grants: [] },
  ])('委派引用拒绝空身份和额外授权字段 %#', (changes) => {
    expect(
      DelegationReferenceSchema.safeParse({
        ...fixtures.delegation,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each([
    { childThreadId: fixtures.base.threadId },
    { childTurnId: fixtures.base.turnId },
  ])('拒绝复用父 Thread 或 Turn %#', (changes) => {
    expect(
      ThreadItemSchema.safeParse({
        ...fixtures.base,
        payload: {
          ...base,
          delegation: { ...fixtures.delegation, ...changes },
        },
      }).success,
    ).toBe(false)
  })
})

/** 审批卡复用既有 DTO，并核对请求、决定与外层执行身份。 */
describe('审批展示关联', () => {
  const base = fixtures.payloads.approval
  const decided = {
    ...base,
    status: 'decided',
    resolution: approvalFixtures.response.result,
  }

  test.each(['pending', 'expired', 'cancelled'])(
    '状态 %s 不附带批准凭据',
    (status) => {
      expect(ApprovalItemStatusSchema.parse(status)).toBe(status)
      expect(
        ApprovalItemPayloadSchema.parse({ ...base, status }).resolution,
      ).toBeNull()
    },
  )

  test.each(['approve_once', 'reject'])(
    '决定 %s 保留原审批与凭据',
    (decision) => {
      const item = ThreadItemSchema.parse({
        ...fixtures.base,
        payload: {
          ...decided,
          resolution: { ...decided.resolution, decision },
        },
      })
      if (item.payload.type !== 'approval')
        throw new Error('Expected approval item')
      expect(item.payload.request).toEqual(approvalFixtures.pending)
      expect(item.payload.resolution?.decision).toBe(decision)
    },
  )

  test.each([
    { status: 'decided', resolution: null },
    { status: 'pending', resolution: decided.resolution },
    { status: 'expired', resolution: decided.resolution },
    { status: 'cancelled', resolution: decided.resolution },
  ])('卡片状态与决定凭据不能混用 %#', (changes) => {
    expect(
      ApprovalItemPayloadSchema.safeParse({ ...base, ...changes }).success,
    ).toBe(false)
  })

  test.each(['approvalId', 'threadId', 'turnId', 'invocationId'])(
    '拒绝凭据串用其他 %s',
    (field) => {
      const result = ApprovalItemPayloadSchema.safeParse({
        ...decided,
        resolution: { ...decided.resolution, [field]: 'other-target' },
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path.join('.') === `resolution.${field}`,
          ),
        ).toBe(true)
      }
    },
  )

  test.each([
    approvalFixtures.pending.requestedAt - 1,
    approvalFixtures.pending.expiresAt,
    approvalFixtures.pending.expiresAt + 1,
  ])('拒绝原决定时间超出有效区间 %s', (decidedAt) => {
    expect(
      ApprovalItemPayloadSchema.safeParse({
        ...decided,
        resolution: { ...decided.resolution, decidedAt },
      }).success,
    ).toBe(false)
  })

  test.each(['profileId', 'threadId', 'turnId'])(
    '审批请求必须匹配外层 %s',
    (field) => {
      expect(
        ThreadItemSchema.safeParse({
          ...fixtures.base,
          [field]: 'other-target',
          payload: base,
        }).success,
      ).toBe(false)
    },
  )

  test('投影序号和更新时间不能落后于所展示的审批决定', () => {
    expect(
      ThreadItemSchema.safeParse({
        ...fixtures.base,
        lastSeq: 19,
        payload: decided,
      }).success,
    ).toBe(false)
    expect(
      ThreadItemSchema.safeParse({
        ...fixtures.base,
        updatedAt: approvalFixtures.response.result.decidedAt - 1,
        payload: decided,
      }).success,
    ).toBe(false)
  })
})

/** 压缩只引用既有事件，专家与附件仅暴露受控引用。 */
describe('压缩与领域引用', () => {
  test.each([
    { fromSeq: 0 },
    { throughSeq: 0 },
    { fromSeq: 13, throughSeq: 12 },
    { projectorVersion: 0 },
    { projectorVersion: 1.5 },
  ])('拒绝错误压缩区间或版本 %#', (changes) => {
    expect(
      ContextCompactionItemPayloadSchema.safeParse({
        ...fixtures.payloads.compaction,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('压缩不能覆盖自身创建或未来事件', () => {
    for (const throughSeq of [
      fixtures.base.createdSeq,
      fixtures.base.createdSeq + 1,
    ]) {
      expect(
        ThreadItemSchema.safeParse({
          ...fixtures.base,
          payload: { ...fixtures.payloads.compaction, throughSeq },
        }).success,
      ).toBe(false)
    }
  })

  test.each([
    { remoteTaskBindingId: '' },
    { expertId: '' },
    { expertRevision: '' },
    { label: '' },
    { status: 'completed' },
    { token: 'private-token' },
  ])('专家引用不伪造远端状态或透传凭据 %#', (changes) => {
    expect(
      ExpertTaskReferenceItemPayloadSchema.safeParse({
        ...fixtures.payloads.expertTask,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each([
    { artifactId: '' },
    { label: '' },
    { path: 'D:/private/file' },
    { url: 'https://example.test/download' },
    { base64: 'large-content' },
    { available: true },
  ])('artifact 引用不扩展为路径、内容或可用性声明 %#', (changes) => {
    expect(
      ArtifactReferenceItemPayloadSchema.safeParse({
        ...fixtures.payloads.artifact,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 展示 DTO 可用于分页和事件载荷，同时保持 JSON 与静态类型边界。 */
describe('Item 的组合与类型边界', () => {
  test('历史分页工厂保留 ThreadItem 项目类型', () => {
    const schema = createPaginationResultSchema(ThreadItemSchema)
    const page = schema.parse({
      items: [{ ...fixtures.base, payload: fixtures.payloads.userMessage }],
      nextCursor: null,
    })
    expect(page.items[0].itemId).toBe(fixtures.base.itemId)
    expectTypeOf(page.items).toEqualTypeOf<ThreadItem[]>()
  })

  test('JSON 守卫在读取嵌套文本 getter 前拒绝数据', () => {
    let reads = 0
    const payload = { ...fixtures.payloads.assistantMessage }
    Object.defineProperty(payload, 'text', {
      enumerable: true,
      get() {
        reads += 1
        return 'unsafe'
      },
    })
    expect(ItemPayloadSchema.safeParse(payload).success).toBe(false)
    expect(
      ThreadItemSchema.safeParse({ ...fixtures.base, payload }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })

  test('联合类型可按 type 收窄，Schema 推导不产生自引用', () => {
    const payload: ItemPayload = ItemPayloadSchema.parse(
      fixtures.payloads.toolCall,
    )
    if (payload.type === 'tool_call') {
      expectTypeOf(payload).toEqualTypeOf<ToolCallItemPayload>()
      expect(payload.invocationId).toBe('call_1')
    }
    expectTypeOf(
      ThreadItemSchema.parse({ ...fixtures.base, payload }),
    ).toEqualTypeOf<ThreadItem>()
  })
})
