import { describe, expect, mock, test } from 'bun:test'
import { Buffer } from 'node:buffer'
import type {
  ToolExecutionLimits,
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolInvocationSnapshot,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  captureToolOutcome,
  prepareToolResultCommit,
  unconfirmedToolResult,
} from '../../src/tools/tool-result'
import { prepareToolSchema } from '../../src/tools/tool-schema'

const limits: ToolExecutionLimits = {
  maxArgumentsBytes: 1000,
  maxResultBytes: 100_000,
  maxModelContentBytes: 4000,
  maxArtifacts: 4,
  maxResourceEffects: 4,
}

/** 使用真实 Schema 校验器，伪造的派发证据只在当前单元测试构造。 */
function schema(
  shape: ToolInvocationIntent['descriptor']['outputSchema'] = {},
) {
  const result = prepareToolSchema(shape, 'output')
  if (!result.ok) throw new Error(result.issues.join('\n'))
  return result.schema
}

function output() {
  return {
    value: { count: 1 },
    modelContent: [
      { type: 'text' as const, text: '结果 😀\n\u0001' },
      { type: 'text' as const, text: '' },
    ],
    artifactIds: ['artifact-1'],
    delegation: {
      delegationId: 'delegate-1',
      targetAgentId: 'agent-1',
      childThreadId: 'child-thread',
      childTurnId: 'child-turn',
    },
    effects: {
      coverage: 'partial' as const,
      resources: [
        {
          operation: 'updated' as const,
          resource: { namespace: 'test', resourceId: 'original' },
        },
      ],
    },
  } satisfies ToolOutput
}

function success(value: unknown = output()) {
  return {
    status: 'succeeded',
    dispatch: 'dispatched',
    output: value as ToolOutput,
    error: null,
  } satisfies ToolInvocationOutcome
}

function rejection(result: ReturnType<typeof captureToolOutcome>) {
  if (result.ok) throw new Error('测试输入应被拒绝')
  return result
}

function observed(result: ReturnType<typeof captureToolOutcome>) {
  if (!result.ok) throw new Error(result.error.message)
  return result.outcome
}

function bytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

describe('工具输出与操作观察', () => {
  test('校验原值 Schema 与完整封装，成功返回独立冻结的正文和全部 effects', () => {
    const original = output()
    const validated = observed(
      captureToolOutcome(
        success(original),
        schema({
          type: 'object',
          properties: { count: { type: 'integer' } },
          required: ['count'],
        }),
        limits,
      ),
    )
    if (validated.status !== 'succeeded') throw new Error('应保留真实成功')

    expect(validated).toEqual(success(original))
    expect(validated.output).not.toBe(original)
    expect(Object.isFrozen(validated.output.value)).toBe(true)
    expect(Object.isFrozen(validated.output.modelContent[0])).toBe(true)
    expect(Object.isFrozen(validated.output.artifactIds)).toBe(true)
    expect(Object.isFrozen(validated.output.delegation)).toBe(true)
    expect(
      Object.isFrozen(validated.output.effects.resources[0]?.resource),
    ).toBe(true)
    original.value.count = 9
    original.modelContent[0] = { type: 'text', text: 'changed' }
    original.artifactIds.push('artifact-2')
    original.delegation.childTurnId = 'changed'
    if (original.effects.resources[0])
      original.effects.resources[0].resource.resourceId = 'changed'
    expect(validated).toEqual(success(output()))
  })

  test('合法 JSON null 和空模型反馈保留，空数组本身需要两个字节', () => {
    const candidate = { ...output(), value: null, modelContent: [] }
    expect(
      observed(
        captureToolOutcome(success(candidate), schema({ type: 'null' }), {
          ...limits,
          maxModelContentBytes: 2,
        }),
      ),
    ).toEqual(success(candidate))
    expect(
      rejection(
        captureToolOutcome(success(candidate), schema(), {
          ...limits,
          maxModelContentBytes: 1,
        }),
      ).error.code,
    ).toBe('model-content-too-large')
  })

  test('UTF-8 上限分别包含完整模型反馈数组和完整输出的全部元数据', () => {
    const candidate = { ...output(), value: { text: '雪\uD800\\"' } }
    const exact = {
      ...limits,
      maxResultBytes: bytes(candidate),
      maxModelContentBytes: bytes(candidate.modelContent),
    }
    expect(captureToolOutcome(success(candidate), schema(), exact).ok).toBe(
      true,
    )
    const modelOver = rejection(
      captureToolOutcome(success(candidate), schema(), {
        ...exact,
        maxModelContentBytes: exact.maxModelContentBytes - 1,
      }),
    )
    expect(modelOver.error.code).toBe('model-content-too-large')
    expect(modelOver.effects).toEqual(candidate.effects)
    const outputOver = rejection(
      captureToolOutcome(success(candidate), schema(), {
        ...exact,
        maxResultBytes: exact.maxResultBytes - 1,
      }),
    )
    expect(outputOver.error.code).toBe('result-too-large')
    expect(outputOver.effects).toEqual(candidate.effects)
  })

  test('超出 artifact 或资源效果数量时停止规范化，保留仍有界的效果块', () => {
    const candidate = output()
    const result = rejection(
      captureToolOutcome(success(candidate), schema(), {
        ...limits,
        maxArtifacts: 0,
      }),
    )
    expect(result.effects).toEqual(candidate.effects)
    expect(result.error.code).toBe('artifacts-too-many')
    const over = rejection(
      captureToolOutcome(success(candidate), schema(), {
        ...limits,
        maxResourceEffects: 0,
      }),
    )
    expect(over.error.code).toBe('resource-effects-too-many')
    expect(over.effects).toBeNull()
    const tiny = rejection(
      captureToolOutcome(success(candidate), schema(), {
        ...limits,
        maxResultBytes: 1,
      }),
    )
    expect(tiny.error.code).toBe('result-too-large')
    expect(tiny.effects).toBeNull()
  })

  test('实际成功的输出不匹配时保留观察状态、派发位置和已知变化', () => {
    const candidate = output()
    const failure = rejection(
      captureToolOutcome(
        success(candidate),
        schema({ type: 'string' }),
        limits,
      ),
    )
    expect(failure.observedStatus).toBe('succeeded')
    expect(failure.dispatch).toBe('dispatched')
    expect(failure.error.code).toBe('invalid-output-value')
    expect(failure.effects).toEqual(candidate.effects)
    expect(
      rejection(captureToolOutcome(success(candidate), null, limits)).error
        .code,
    ).toBe('invalid-output-value')
  })

  test('恶意访问器和非无损 JSON 输出被拒绝，保留独立有效的 effects', () => {
    const getter = mock(() => '不应调用')
    const candidate = {
      ...output(),
      get modelContent() {
        return getter()
      },
    }
    const failure = rejection(
      captureToolOutcome(success(candidate), schema(), limits),
    )
    expect(failure.error.code).toBe('invalid-output')
    expect(failure.effects).toEqual(candidate.effects)
    expect(getter).not.toHaveBeenCalled()
    expect(
      captureToolOutcome(
        success({ ...output(), value: { number: -0 } }),
        schema(),
        limits,
      ).ok,
    ).toBe(false)
    const revoked = Proxy.revocable({}, {})
    revoked.revoke()
    expect(
      captureToolOutcome(success(revoked.proxy), schema(), limits).ok,
    ).toBe(false)
  })

  test.each([
    {
      modelContent: [
        { type: 'tool-call', toolName: 'other', argumentsText: '{}' },
      ],
    },
    { artifactIds: [''] },
    { delegation: { ...output().delegation, resourceGrant: '不应进入结果' } },
    { effects: { coverage: 'full', resources: [] } },
    {
      effects: {
        coverage: 'partial',
        resources: [{ operation: 'invalid', resource: {} }],
      },
    },
    {
      effects: {
        coverage: 'partial',
        resources: [
          {
            operation: 'created',
            resource: { namespace: 'test', resourceId: 'id', token: 'private' },
          },
        ],
      },
    },
  ] as const)('拒绝伪造的模型文本、引用或效果字段 %#', (patch) => {
    expect(
      rejection(
        captureToolOutcome(
          success({ ...output(), ...patch }),
          schema(),
          limits,
        ),
      ).error.code,
    ).toBe('invalid-output')
  })

  test('派发前拒绝和派发后权威取消都保留自己的状态和实际效果', () => {
    const before = {
      status: 'failed',
      dispatch: 'not-dispatched',
      output: null,
      error: { code: 'DENIED', message: '拒绝' },
    } satisfies ToolInvocationOutcome
    expect(observed(captureToolOutcome(before, null, limits))).toEqual(before)
    const cancelled = {
      status: 'cancelled',
      dispatch: 'dispatched',
      output: output(),
      error: null,
    } satisfies ToolInvocationOutcome
    expect(observed(captureToolOutcome(cancelled, schema(), limits))).toEqual(
      cancelled,
    )
  })

  test.each(['unknown', 'dispatched'] as const)(
    '真实操作未知保留 %s 边界和原观察',
    (dispatch) => {
      const candidate = {
        status: 'indeterminate',
        dispatch,
        output: {
          ...output(),
          effects: { coverage: 'unknown', resources: [] },
        },
        error: { code: 'UNKNOWN', message: '待核对' },
      } satisfies ToolInvocationOutcome
      expect(observed(captureToolOutcome(candidate, schema(), limits))).toEqual(
        candidate,
      )
      const invalid = { ...candidate, error: new Error('原始适配器错误') }
      const result = rejection(
        captureToolOutcome(
          invalid as unknown as ToolInvocationOutcome,
          schema(),
          limits,
        ),
      )
      expect(result.observedStatus).toBe('indeterminate')
      expect(result.dispatch).toBe(dispatch)
      expect(result.effects).toEqual(candidate.output.effects)
      expect(result.error.code).toBe('invalid-observation')
    },
  )

  test('读取全部四项容量，缺项时拒绝而不回退无界', () => {
    const { maxModelContentBytes: _missing, ...malformed } = limits
    expect(() =>
      captureToolOutcome(success(), schema(), malformed as ToolExecutionLimits),
    ).toThrow()
  })

  test('禁止把发送窗口未知包装成已确认失败', () => {
    const invalid = {
      status: 'failed',
      dispatch: 'unknown',
      output: null,
      error: { code: 'FAIL', message: '未知' },
    }
    expect(() =>
      captureToolOutcome(
        invalid as unknown as ToolInvocationOutcome,
        null,
        limits,
      ),
    ).toThrow('派发位置不一致')
  })

  test('深度合法值采用迭代计量，不截断实际返回值', () => {
    let nested: ToolOutput['value'] = null
    for (let index = 0; index < 5000; index++) nested = [nested]
    expect(
      captureToolOutcome(
        success({ ...output(), value: nested }),
        schema(),
        limits,
      ).ok,
    ).toBe(true)
  })
})

/** 提供原 intent 和提交授权样例，不建立真实审批或事务。 */
function snapshot() {
  const origin = {
    source: 'external-mcp' as const,
    clientId: 'client',
    auditId: 'audit',
  }
  const tool = {
    toolName: 'read',
    revision: 'v1',
    registrationId: 'registration-1',
  }
  const invocationId = 'invocation-1'
  const intent: ToolInvocationIntent = {
    invocationId,
    revision: 'intent-1',
    origin,
    context: {
      hostEpoch: 'host',
      principal: { profileId: 'profile', subjectId: 'subject' },
      authorization: {
        scopeId: 'policy',
        policyRevision: 'policy-v1',
        readOnly: true,
      },
      budget: {
        accountId: 'budget',
        limits: {
          maxSteps: null,
          maxModelAttempts: null,
          maxToolCalls: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          timeoutMs: null,
          maxConcurrency: null,
          maxArtifactBytes: null,
        },
      },
      resources: { scopeId: 'resources', workspace: null, references: [] },
      deadlineAt: 300,
    },
    descriptor: {
      reference: tool,
      namespace: 'test',
      ownerId: 'owner',
      scopeId: 'scope',
      schemaVersion: 1,
      description: '测试工具',
      inputSchema: {},
      outputSchema: {},
      effects: ['read'],
      requiredCapabilities: [],
      timeoutMs: 100,
      concurrencyKey: null,
      idempotency: 'none',
    },
    arguments: { original: true },
    argumentsDigest: 'digest',
    effects: ['read'],
    resources: [],
    deadlineAt: 250,
    limits,
  }
  return {
    ...success(),
    invocationId,
    origin,
    tool,
    intent,
    authorization: {
      authorizationId: 'authorization-1',
      invocationId,
      intentRevision: intent.revision,
      policyRevision: 'policy-v1',
      scopeId: 'policy',
      authorizedAt: 121,
      approval: null,
    },
    revision: 'final-record',
    requestedAt: 120,
    updatedAt: 123,
  } satisfies ToolInvocationSnapshot
}

describe('工具结果写入确认', () => {
  test('事务前固定快照，只有与原写入一致的回执形成 recorded', () => {
    const original = snapshot()
    const prepared = prepareToolResultCommit(original)
    original.updatedAt = 999
    original.authorization.authorizationId = 'another-auth'
    const { output, ...rest } = structuredClone(prepared.snapshot)
    const separate = { output, ...rest }
    const confirmed = prepared.confirm({
      status: 'committed',
      value: separate,
      events: [],
    })
    expect(confirmed).toEqual({
      status: 'recorded',
      snapshot: prepared.snapshot,
    })
    expect(Object.isFrozen(prepared.snapshot)).toBe(true)
    expect(Object.isFrozen(prepared.snapshot.authorization)).toBe(true)
    expect(
      prepared.confirm({ status: 'committed', value: original, events: [] })
        .status,
    ).toBe('unconfirmed')
  })

  test.each(['failed', 'indeterminate', 'rolled-back'] as const)(
    '写入 %s 保留同一已观察成功、完整输出和原授权',
    (status) => {
      const original = snapshot()
      const prepared = prepareToolResultCommit(original)
      const report =
        status === 'rolled-back'
          ? { status, value: original, events: [] }
          : { status, cause: new Error('database detail') }
      const result = prepared.confirm(report)
      if (result.status !== 'unconfirmed') throw new Error('不能发布已提交')
      expect(result.invocationId).toBe(original.invocationId)
      expect(result.dispatch).toBe('dispatched')
      expect(result.outcome).toEqual(success())
      expect(result.authorization).toEqual(original.authorization)
      expect(result.outcome?.output?.effects).toEqual(original.output.effects)
      expect(result.error.message).not.toContain('database detail')
    },
  )

  test('丢失、错误值、访问器和非法回执都不会被识别为提交', () => {
    const expected = snapshot()
    const prepared = prepareToolResultCommit(expected)
    const getter = mock(() => expected)
    const revoked = Proxy.revocable([], {})
    revoked.revoke()
    const reports = [
      undefined,
      { status: 'committed', value: expected },
      { status: 'committed', value: expected, events: {} },
      { status: 'committed', value: expected, events: revoked.proxy },
      {
        status: 'committed',
        get value() {
          return getter()
        },
        events: [],
      },
      {
        status: 'committed',
        value: { ...expected, output: { ...output(), artifactIds: [] } },
        events: [],
      },
    ]
    for (const report of reports)
      expect(prepared.confirm(report).status).toBe('unconfirmed')
    expect(getter).not.toHaveBeenCalled()
  })

  test('已确认写入也可以记录操作本身未知，保留派发位置和原错误', () => {
    const expected = {
      ...snapshot(),
      status: 'indeterminate' as const,
      dispatch: 'unknown' as const,
      output: null,
      error: { code: 'DISPATCH_UNKNOWN', message: '等待核对' },
    }
    const prepared = prepareToolResultCommit(expected)
    const result = prepared.confirm({
      status: 'committed',
      value: expected,
      events: [],
    })
    expect(result).toEqual({ status: 'recorded', snapshot: expected })
  })

  test('无规范输出保留原 intent 和派发授权，无法提供有效证据时拒绝', () => {
    const { invocationId, origin, tool, authorization, intent } = snapshot()
    const evidence = {
      invocationId,
      origin,
      tool,
      authorization,
      intent,
      dispatch: 'unknown' as const,
      outcome: null,
    }
    expect(unconfirmedToolResult(evidence, 'invalid-output')).toMatchObject({
      status: 'unconfirmed',
      ...evidence,
    })
    expect(() =>
      unconfirmedToolResult(
        {
          ...evidence,
          authorization: { ...authorization, intentRevision: 'other' },
        },
        'invalid-output',
      ),
    ).toThrow('不一致')
    expect(() =>
      unconfirmedToolResult(
        { ...evidence, tool: { ...tool, registrationId: 'other' } },
        'invalid-output',
      ),
    ).toThrow('不一致')
    expect(() =>
      prepareToolResultCommit({ ...snapshot(), invocationId: 'other' }),
    ).toThrow('不一致')
  })

  test('已确认未派发时可记录取消，未确认时保留空 intent 与授权', () => {
    const expected = {
      ...snapshot(),
      status: 'cancelled' as const,
      dispatch: 'not-dispatched' as const,
      output: null,
      error: null,
      intent: null,
      authorization: null,
    }
    const prepared = prepareToolResultCommit(expected)
    expect(
      prepared.confirm({ status: 'committed', value: expected, events: [] })
        .status,
    ).toBe('recorded')
    expect(prepared.confirm(undefined)).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'not-dispatched',
      intent: null,
      authorization: null,
      outcome: {
        status: 'cancelled',
        dispatch: 'not-dispatched',
        output: null,
        error: null,
      },
    })
  })

  test('未确认结果保留原一次审批消费，拒绝来自其他 Turn 或 intent 的消费', () => {
    const base = snapshot()
    const origin = {
      source: 'tool-task' as const,
      turn: {
        threadId: 'original-thread',
        turnId: 'original-turn',
        agentInstanceId: 'agent',
      },
      lineage: { type: 'root' as const },
      itemId: 'item',
    }
    const approval = {
      consumptionId: 'consumption-1',
      intentRevision: base.intent.revision,
      consumedAt: 121,
      decision: {
        approvalId: 'approval',
        threadId: origin.turn.threadId,
        turnId: origin.turn.turnId,
        invocationId: base.invocationId,
        status: 'recorded' as const,
        decision: 'approve_once' as const,
        decidedAt: 120,
        decidedSeq: 2,
      },
    }
    const expected = {
      ...base,
      origin,
      intent: { ...base.intent, origin },
      authorization: { ...base.authorization, approval },
    }
    const result = prepareToolResultCommit(expected).confirm(undefined)
    if (result.status !== 'unconfirmed') throw new Error('预期仍待账本确认')
    expect(result.authorization?.approval).toEqual(approval)
    expect(() =>
      prepareToolResultCommit({
        ...expected,
        authorization: {
          ...expected.authorization,
          approval: { ...approval, intentRevision: 'other' },
        },
      }),
    ).toThrow('审批消费不一致')
    expect(() =>
      prepareToolResultCommit({
        ...expected,
        authorization: {
          ...expected.authorization,
          approval: {
            ...approval,
            decision: { ...approval.decision, turnId: 'different' },
          },
        },
      }),
    ).toThrow('审批消费不一致')
  })
})
