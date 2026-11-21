import { describe, expect, mock, test } from 'bun:test'
import type {
  ToolPolicyDispatchDecision,
  ToolPolicyDispatchRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolInvocationOutcome,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  dispatchTool,
  type ToolDispatchDependencies,
  type ToolDispatchInput,
  type ToolDispatchReport,
  toolBoundaryRejection,
} from '../../src/tools/tool-dispatch'
import { prepareToolIntent } from '../../src/tools/tool-intent'
import {
  createToolRegistry,
  type ToolImplementation,
  type ToolRegistrationDefinition,
} from '../../src/tools/tool-registry'

const output: ToolOutput = {
  value: { count: 1 },
  modelContent: [{ type: 'text', text: '一个结果' }],
  artifactIds: [],
  delegation: null,
  effects: {
    coverage: 'partial',
    resources: [
      {
        operation: 'updated',
        resource: { namespace: 'demo', resourceId: 'resource' },
      },
    ],
  },
}

function approvalDecision(
  request: ToolPolicyDispatchRequest,
): Extract<ToolPolicyDispatchDecision, { decision: 'allow' }> {
  return {
    phase: 'dispatch',
    decision: 'allow',
    evaluationId: 'fresh-evaluation',
    invocationId: request.intent.invocationId,
    intentRevision: request.intent.revision,
    scopeId: request.authorization.scopeId,
    policyRevision: request.authorization.policyRevision,
    evaluatedAt: 108,
    error: null,
  }
}

/** 静态工具及真实 intent 准备，权威占用与 Policy 均为可控替身。 */
function fixture(
  outputSchema: ToolRegistrationDefinition['outputSchema'] = {},
) {
  const registry = createToolRegistry()
  const calls: string[] = []
  const execute = mock<ToolImplementation['execute']>(async () => {
    calls.push('execute')
    return output
  })
  const definition: ToolRegistrationDefinition = {
    toolName: 'counter',
    revision: 'v1',
    namespace: 'demo',
    ownerId: 'owner',
    scopeId: 'tools',
    schemaVersion: 1,
    description: '计数',
    inputSchema: {},
    outputSchema,
    effects: ['write'],
    requiredCapabilities: [],
    timeoutMs: 200,
    concurrencyKey: null,
    idempotency: 'none',
  }
  const registration = registry.register(definition, { execute })
  const invocation = new AbortController()
  const execution = new AbortController()
  const deadline = new AbortController()
  const time = { now: 110 }
  const clock = { now: () => time.now }
  const context = {
    hostEpoch: 'host',
    principal: { profileId: 'profile', subjectId: 'subject' },
    authorization: {
      scopeId: 'policy-scope',
      policyRevision: 'version-at-admission',
      readOnly: false,
    },
    budget: {
      accountId: 'budget',
      limits: {
        maxSteps: null,
        maxModelAttempts: null,
        maxToolCalls: 8,
        maxInputTokens: null,
        maxOutputTokens: null,
        timeoutMs: null,
        maxConcurrency: 1,
        maxArtifactBytes: null,
      },
    },
    resources: { scopeId: 'resources', workspace: null, references: [] },
    deadlineAt: 250,
    signal: execution.signal,
  }
  const origin = {
    source: 'external-mcp' as const,
    clientId: 'client',
    auditId: 'audit',
  }
  const prepared = prepareToolIntent({
    registry,
    scopeId: definition.scopeId,
    startedAt: 100,
    now: clock.now,
    finalArguments: { count: 1 },
    resolveAction: () => ({ effects: ['write'], resources: [] }),
    request: {
      ...origin,
      invocationId: 'invocation',
      context,
      tool: registration.descriptor.reference,
      arguments: { count: 0 },
      signal: invocation.signal,
      deadlineAt: 210,
      limits: {
        maxArgumentsBytes: 256,
        maxResultBytes: 2048,
        maxModelContentBytes: 256,
        maxArtifacts: 0,
        maxResourceEffects: 4,
      },
    },
  })
  if (!prepared.ok) throw new Error(prepared.error.message)
  const intent = { ...prepared.intent, origin }
  const authorization = {
    authorizationId: 'authorization-1',
    invocationId: intent.invocationId,
    intentRevision: intent.revision,
    scopeId: context.authorization.scopeId,
    policyRevision: 'version-at-review',
    authorizedAt: 107,
    approval: null,
  } as const
  const request = {
    source: 'external-mcp',
    context,
    signal: invocation.signal,
    intent,
    authorization,
    evaluation: {
      phase: 'preparation',
      decision: 'allow',
      evaluationId: 'preparation-1',
      invocationId: intent.invocationId,
      intentRevision: intent.revision,
      scopeId: authorization.scopeId,
      policyRevision: authorization.policyRevision,
      evaluatedAt: 106,
      approval: null,
      error: null,
    },
  } satisfies ToolPolicyDispatchRequest<'external-mcp'>
  const authorized = {
    status: 'authorized',
    invocationId: intent.invocationId,
    origin,
    tool: registration.descriptor.reference,
    revision: 'row-revision',
    requestedAt: 100,
    updatedAt: 107,
    intent,
    authorization,
  } satisfies ToolDispatchInput['authorized']
  const input = { authorized, request, deadlineSignal: deadline.signal }
  let occupied = false
  const claimDispatch = mock<ToolDispatchDependencies['claimDispatch']>(
    async (original) => {
      calls.push('claim')
      if (occupied)
        return { status: 'rolled-back', value: original, events: [] }
      occupied = true
      return { status: 'committed', value: original, events: [] }
    },
  )
  const revalidateDispatch = mock<
    ToolDispatchDependencies['policy']['revalidateDispatch']
  >(async (original) => {
    calls.push('policy')
    return approvalDecision(original)
  })
  const dependencies = {
    registry,
    policy: { revalidateDispatch },
    claimDispatch,
    clock,
  }
  return {
    calls,
    execute,
    input,
    request,
    authorized,
    dependencies,
    registration,
    registry,
    definition,
    claimDispatch,
    revalidateDispatch,
    invocation,
    execution,
    deadline,
    time,
  }
}

function observation(report: ToolDispatchReport) {
  if (report.status !== 'observed' || !report.observation.ok)
    throw new Error('应有合法操作观察')
  return report.observation.outcome
}

/** 构造具备真实 Turn 关联形状的原消费，权限判断仍由替身 Policy 完成。 */
function withApproval(f: ReturnType<typeof fixture>) {
  const turn = { threadId: 'thread', turnId: 'turn', agentInstanceId: 'agent' }
  const lineage = { type: 'root' as const }
  const origin = { source: 'tool-task' as const, turn, lineage, itemId: 'item' }
  const intent = { ...f.request.intent, origin }
  const approval = {
    consumptionId: 'consumption',
    intentRevision: intent.revision,
    consumedAt: 107,
    decision: {
      approvalId: 'approval',
      threadId: turn.threadId,
      turnId: turn.turnId,
      invocationId: intent.invocationId,
      decision: 'approve_once' as const,
      status: 'recorded' as const,
      decidedAt: 106,
      decidedSeq: 2,
    },
  }
  const authorization = { ...f.request.authorization, approval }
  const request = {
    ...f.request,
    source: 'tool-task',
    intent,
    authorization,
    context: { ...f.request.context, execution: turn, lineage },
    evaluation: {
      ...f.request.evaluation,
      decision: 'approval-required',
      approval: {
        reason: '需要一次审批',
        argumentsSummary: '',
        resourceScopeSummary: '',
        expiresAt: 150,
      },
    },
  } satisfies ToolPolicyDispatchRequest<'tool-task'>
  return {
    ...f.input,
    request,
    authorized: { ...f.authorized, origin, intent, authorization },
  } satisfies ToolDispatchInput
}

describe('持久占用及最终派发门禁', () => {
  test('权威占用后使用同一冻结 intent 复核策略并执行一次，收尾解除合成信号', async () => {
    const f = fixture()
    expect(observation(await dispatchTool(f.input, f.dependencies))).toEqual({
      status: 'succeeded',
      dispatch: 'dispatched',
      output,
      error: null,
    })
    expect(f.calls).toEqual(['claim', 'policy', 'execute'])
    const checked = f.revalidateDispatch.mock.calls[0]?.[0]
    const executed = f.execute.mock.calls[0]
    const reserved = f.claimDispatch.mock.calls[0]
    if (!checked || !executed || !reserved) throw new Error('应记录所有边界')
    expect(executed[0]).toBe(checked.intent)
    expect(executed[0]).toBe(reserved[0].intent)
    expect(executed[1]).toBe(checked.signal)
    expect(executed[1]).toBe(reserved[1])
    expect(Object.isFrozen(executed[0].arguments)).toBe(true)
    f.invocation.abort()
    f.execution.abort()
    f.deadline.abort()
    expect(executed[1].aborted).toBe(false)
  })

  test.each([
    'failed',
    'indeterminate',
    'rolled-back',
    'wrong-row',
    'throw',
  ] as const)('占用 %s 时跳过策略和工具', async (kind) => {
    const f = fixture()
    f.claimDispatch.mockImplementation(async (value) => {
      if (kind === 'throw') throw new Error('原始数据库错误')
      if (kind === 'wrong-row')
        return {
          status: 'committed',
          value: { ...value, revision: 'other' },
          events: [],
        }
      if (kind === 'rolled-back') return { status: kind, value, events: [] }
      const cause = new Error('原始数据库错误')
      return kind === 'failed'
        ? { status: 'failed', cause }
        : { status: 'indeterminate', cause }
    })
    expect(await dispatchTool(f.input, f.dependencies)).toMatchObject({
      status: 'blocked',
      error: { code: 'dispatch-claim-unconfirmed' },
    })
    expect(f.revalidateDispatch).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('并发针对同一调用时只有权威占用获胜者执行', async () => {
    const f = fixture()
    const reports = await Promise.all([
      dispatchTool(f.input, f.dependencies),
      dispatchTool(f.input, f.dependencies),
    ])
    expect(reports.map((report) => report.status).sort()).toEqual([
      'blocked',
      'observed',
    ])
    expect(f.claimDispatch).toHaveBeenCalledTimes(2)
    expect(f.revalidateDispatch).toHaveBeenCalledTimes(1)
    expect(f.execute).toHaveBeenCalledTimes(1)
  })

  test.each([
    'deny',
    'reject',
    'changed-version',
    'wrong-scope',
    'wrong-intent',
    'stale-evaluation',
    'wrong-phase',
  ] as const)('策略结果 %s 时工具调用为零', async (kind) => {
    const f = fixture()
    f.revalidateDispatch.mockImplementation(async (request) => {
      const response = approvalDecision(request)
      if (kind === 'reject') throw new Error('内部策略详情')
      if (kind === 'deny')
        return {
          ...response,
          decision: 'deny',
          error: { code: 'resource-denied', message: '内部策略详情' },
        }
      if (kind === 'changed-version')
        return { ...response, policyRevision: 'other' }
      if (kind === 'wrong-scope') return { ...response, scopeId: 'other' }
      if (kind === 'wrong-intent')
        return { ...response, intentRevision: 'other' }
      if (kind === 'stale-evaluation')
        return { ...response, evaluationId: request.evaluation.evaluationId }
      return {
        ...response,
        phase: 'preparation',
      } as unknown as ToolPolicyDispatchDecision
    })
    const result = observation(await dispatchTool(f.input, f.dependencies))
    expect(result).toMatchObject({
      status: 'failed',
      dispatch: 'not-dispatched',
    })
    expect(JSON.stringify(result)).not.toContain('内部策略详情')
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('最后复核期间撤销注册后，旧引用不会转交同名新实现', async () => {
    const f = fixture()
    const replacement = mock<ToolImplementation['execute']>(async () => output)
    f.revalidateDispatch.mockImplementation(async (request) => {
      f.registration.dispose()
      f.registry.register(f.definition, { execute: replacement })
      return approvalDecision(request)
    })
    expect(
      observation(await dispatchTool(f.input, f.dependencies)),
    ).toMatchObject({
      status: 'failed',
      dispatch: 'not-dispatched',
      error: { code: 'tool-unavailable' },
    })
    expect(f.execute).not.toHaveBeenCalled()
    expect(replacement).not.toHaveBeenCalled()
  })

  test('变换后参数、实时身份或账本阶段与原授权不匹配都会停止占用', async () => {
    const f = fixture()
    const cases: ToolDispatchInput[] = [
      {
        ...f.input,
        request: {
          ...f.request,
          intent: { ...f.request.intent, arguments: { count: 2 } },
        },
      },
      {
        ...f.input,
        request: {
          ...f.request,
          context: {
            ...f.request.context,
            principal: { ...f.request.context.principal, subjectId: 'other' },
          },
        },
      },
      {
        ...f.input,
        authorized: {
          ...f.authorized,
          status: 'dispatched',
        } as unknown as ToolDispatchInput['authorized'],
      },
    ]
    for (const candidate of cases)
      expect(await dispatchTool(candidate, f.dependencies)).toMatchObject({
        status: 'blocked',
        error: { code: 'invalid-dispatch-binding' },
      })
    expect(f.claimDispatch).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('无效输出 Schema 在占用前阻断执行', async () => {
    const f = fixture({ $ref: '#/unknown' })
    expect(await dispatchTool(f.input, f.dependencies)).toMatchObject({
      status: 'blocked',
      error: { code: 'invalid-output-schema' },
    })
    expect(f.claimDispatch).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('占用前已取消时不发布原调用终态，也不试图取得占用', async () => {
    const f = fixture()
    f.invocation.abort()
    expect(await dispatchTool(f.input, f.dependencies)).toMatchObject({
      status: 'blocked',
      error: { code: 'cancelled' },
    })
    expect(f.claimDispatch).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  test.each(['invocation', 'execution', 'deadline'] as const)(
    '复核期间触发 %s 停止在实际调用之前',
    async (source) => {
      const f = fixture()
      f.revalidateDispatch.mockImplementation(async (request) => {
        f[source].abort('内部原因')
        expect(request.signal.aborted).toBe(true)
        return approvalDecision(request)
      })
      expect(
        observation(await dispatchTool(f.input, f.dependencies)),
      ).toMatchObject({
        status: source === 'deadline' ? 'failed' : 'cancelled',
        dispatch: 'not-dispatched',
      })
      expect(f.execute).not.toHaveBeenCalled()
    },
  )

  test('占用等待中的取消阻断策略，最后复核后的时钟到期阻断执行', async () => {
    const cancelled = fixture()
    cancelled.claimDispatch.mockImplementation(async (value) => {
      cancelled.invocation.abort()
      return { status: 'committed', value, events: [] }
    })
    expect(
      observation(await dispatchTool(cancelled.input, cancelled.dependencies)),
    ).toMatchObject({ status: 'cancelled', dispatch: 'not-dispatched' })
    expect(cancelled.revalidateDispatch).not.toHaveBeenCalled()
    const expired = fixture()
    expired.revalidateDispatch.mockImplementation(async (request) => {
      expired.time.now = request.intent.deadlineAt
      return approvalDecision(request)
    })
    expect(
      observation(await dispatchTool(expired.input, expired.dependencies)),
    ).toMatchObject({
      dispatch: 'not-dispatched',
      error: { code: 'deadline-exceeded' },
    })
    expect(expired.execute).not.toHaveBeenCalled()
  })

  test('最后复核使用原审批消费，过期时不占用也不执行', async () => {
    const f = fixture()
    const input = withApproval(f)
    expect(observation(await dispatchTool(input, f.dependencies)).status).toBe(
      'succeeded',
    )
    expect(
      f.revalidateDispatch.mock.calls[0]?.[0].authorization.approval,
    ).toEqual(input.request.authorization.approval)
    const expired = fixture()
    expired.time.now = 150
    expect(
      await dispatchTool(withApproval(expired), expired.dependencies),
    ).toMatchObject({
      status: 'blocked',
      error: { code: 'deadline-exceeded' },
    })
    expect(expired.claimDispatch).not.toHaveBeenCalled()
    expect(expired.execute).not.toHaveBeenCalled()
  })

  test('审批被移到另一 Turn 或独立 MCP 时阻断占用', async () => {
    const f = fixture()
    const input = withApproval(f)
    const badApproval = {
      ...input.request.authorization.approval,
      decision: {
        ...input.request.authorization.approval.decision,
        turnId: 'other',
      },
    }
    const invalid = { ...input.request.authorization, approval: badApproval }
    const withWrongTurn = {
      ...input,
      authorized: { ...input.authorized, authorization: invalid },
      request: { ...input.request, authorization: invalid },
    }
    const externalApproval = {
      ...f.request.authorization,
      approval: input.request.authorization.approval,
    }
    const withIndependent = {
      ...f.input,
      authorized: { ...f.authorized, authorization: externalApproval },
      request: {
        ...f.request,
        authorization: externalApproval,
        evaluation: input.request.evaluation,
      },
    }
    for (const candidate of [withWrongTurn, withIndependent])
      expect(await dispatchTool(candidate, f.dependencies)).toMatchObject({
        status: 'blocked',
        error: { code: 'invalid-dispatch-binding' },
      })
    expect(f.claimDispatch).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('辅助压缩不能派发工具，较短的执行上下文期限仍然生效', async () => {
    const f = fixture()
    const approved = withApproval(f)
    const origin = {
      ...approved.authorized.intent.origin,
      source: 'model',
      call: {
        modelRequestId: 'model',
        attempt: 1,
        purpose: { type: 'compaction' },
      },
      modelCallId: 'model-call',
    }
    const modelIntent = { ...approved.authorized.intent, origin }
    const compaction = {
      ...approved,
      authorized: { ...approved.authorized, origin, intent: modelIntent },
      request: { ...approved.request, source: 'model', intent: modelIntent },
    } as unknown as ToolDispatchInput
    expect(await dispatchTool(compaction, f.dependencies)).toMatchObject({
      status: 'blocked',
      error: { code: 'invalid-dispatch-binding' },
    })

    const context = { ...f.request.context, deadlineAt: f.time.now }
    const intent = {
      ...f.request.intent,
      context: { ...f.request.intent.context, deadlineAt: context.deadlineAt },
    }
    expect(
      await dispatchTool(
        {
          ...f.input,
          authorized: { ...f.authorized, intent },
          request: { ...f.request, context, intent },
        },
        f.dependencies,
      ),
    ).toMatchObject({ status: 'blocked', error: { code: 'deadline-exceeded' } })
    expect(f.claimDispatch).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })
})

describe('跨过边界后的操作观察', () => {
  test('超时信号继承给工具并等待实际收尾，丢失确认保持发送未知', async () => {
    const f = fixture()
    const started = Promise.withResolvers<AbortSignal>()
    const deferred = Promise.withResolvers<ToolOutput>()
    f.execute.mockImplementation((_, signal) => {
      started.resolve(signal)
      return deferred.promise
    })
    const running = dispatchTool(f.input, f.dependencies)
    let finished = false
    void running.then(() => {
      finished = true
    })
    const signal = await started.promise
    f.deadline.abort('超时详情')
    expect(signal.aborted).toBe(true)
    await Promise.resolve()
    expect(finished).toBe(false)
    deferred.reject(new Error('连接丢失'))
    expect(observation(await running)).toMatchObject({
      status: 'indeterminate',
      dispatch: 'unknown',
      error: { code: 'dispatch-unknown' },
    })
    expect(f.execute).toHaveBeenCalledTimes(1)
  })

  test('晚到取消保留适配器确认的成功及已观察 effects', async () => {
    const f = fixture()
    f.execute.mockImplementation(async (_, signal) => {
      f.execution.abort()
      expect(signal.aborted).toBe(true)
      return output
    })
    expect(observation(await dispatchTool(f.input, f.dependencies))).toEqual({
      status: 'succeeded',
      dispatch: 'dispatched',
      output,
      error: null,
    })
  })

  test.each([
    {
      status: 'failed',
      dispatch: 'not-dispatched',
      output: null,
      error: { code: 'NATIVE_DENIED', message: '操作点拒绝' },
    },
    {
      status: 'indeterminate',
      dispatch: 'dispatched',
      output,
      error: { code: 'NO_RESULT', message: '操作待核对' },
    },
    { status: 'cancelled', dispatch: 'dispatched', output, error: null },
  ] satisfies Exclude<ToolInvocationOutcome, { status: 'succeeded' }>[])(
    '保留可信适配器报告的实际位置和效果 %#',
    async (reported) => {
      const f = fixture()
      f.execute.mockImplementation(async (intent) => {
        throw toolBoundaryRejection(intent, reported)
      })
      expect(observation(await dispatchTool(f.input, f.dependencies))).toEqual(
        reported,
      )
      expect(f.execute).toHaveBeenCalledTimes(1)
    },
  )

  test('属于另一份 intent 的适配器证据只能保留未知', async () => {
    const f = fixture()
    const prior = toolBoundaryRejection(f.request.intent, {
      status: 'cancelled',
      dispatch: 'not-dispatched',
      output: null,
      error: null,
    })
    f.execute.mockRejectedValue(prior)
    expect(
      observation(await dispatchTool(f.input, f.dependencies)),
    ).toMatchObject({ status: 'indeterminate', dispatch: 'unknown' })
  })

  test('工具已报告成功但输出无效，按结果模块保留原成功观察和效果', async () => {
    const f = fixture({ type: 'number' })
    expect(await dispatchTool(f.input, f.dependencies)).toMatchObject({
      status: 'observed',
      observation: {
        ok: false,
        observedStatus: 'succeeded',
        dispatch: 'dispatched',
        effects: output.effects,
        error: { code: 'invalid-output-value' },
      },
    })
    expect(f.execute).toHaveBeenCalledTimes(1)
  })
})
