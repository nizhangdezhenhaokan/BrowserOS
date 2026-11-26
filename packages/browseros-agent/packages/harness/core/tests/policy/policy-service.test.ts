/** 复用真实注册与 intent，权威规则和只读事务由用例控制。 */
import { expect, mock, test } from 'bun:test'
import type {
  HarnessPersistence,
  PersistedToolApproval,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolPolicyDecision,
  ToolPolicyDispatchRequest,
  ToolPolicyEvaluationRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolEffect,
  ToolExecutionRequest,
  ToolInvocationSnapshot,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type CurrentToolPolicy,
  createPolicyService,
  type PolicyServiceDependencies,
} from '../../src/policy/policy-service'
import { prepareToolIntent } from '../../src/tools/tool-intent'
import { createToolRegistry } from '../../src/tools/tool-registry'

const principal = { profileId: 'profile', subjectId: 'subject' }
const turn = { threadId: 'thread', turnId: 'turn', agentInstanceId: 'instance' }
const resource = { namespace: 'document', resourceId: 'record' }
const limits = {
  maxArgumentsBytes: 256,
  maxResultBytes: 1024,
  maxModelContentBytes: 128,
  maxArtifacts: 0,
  maxResourceEffects: 4,
}
const approvalRule = {
  reason: '确认文档操作',
  argumentsSummary: '记录更新',
  resourceScopeSummary: '当前文档',
  expiresAt: 250,
}

async function unused(): Promise<never> {
  throw new Error('该测试未预期访问其他仓储')
}

type Authorized = Extract<ToolInvocationSnapshot, { status: 'authorized' }>
type Allowed = Exclude<ToolPolicyDecision, { decision: 'deny' }>
type Resolve = PolicyServiceDependencies['resolvePolicy']

function fixture({
  readOnly = false,
  delegated = false,
  effect = 'read',
}: {
  readOnly?: boolean
  delegated?: boolean
  effect?: ToolEffect
} = {}) {
  let at = 100
  const call = new AbortController()
  const owner = new AbortController()
  const registry = createToolRegistry()
  const registered = registry.register(
    {
      namespace: 'document',
      ownerId: 'tool-owner',
      scopeId: 'registry-scope',
      toolName: 'record',
      revision: 'tool-1',
      schemaVersion: 1,
      description: '记录操作',
      inputSchema: { type: 'string' },
      outputSchema: { type: 'string' },
      effects: ['read', 'write', 'external', 'process'],
      requiredCapabilities: ['document.access'],
      timeoutMs: 110,
      concurrencyKey: null,
      idempotency: 'none',
    },
    { execute: unused },
  )
  const lineage = delegated
    ? ({
        type: 'delegation',
        delegationId: 'delegation',
        parentThreadId: 'parent-thread',
        parentTurnId: 'parent-turn',
        parentItemId: 'parent-item',
        parentInvocationId: 'parent-call',
      } as const)
    : ({ type: 'root' } as const)
  const commonContext = {
    hostEpoch: 'host',
    principal,
    authorization: {
      scopeId: 'policy-scope',
      policyRevision: 'accepted-revision',
      readOnly,
    },
    resources: {
      scopeId: 'resource-owner',
      workspace: null,
      references: [resource],
    },
    budget: {
      accountId: 'budget',
      limits: {
        maxSteps: null,
        maxModelAttempts: null,
        maxToolCalls: 3,
        maxInputTokens: null,
        maxOutputTokens: null,
        timeoutMs: null,
        maxConcurrency: 1,
        maxArtifactBytes: null,
      },
    },
    deadlineAt: 200,
    signal: owner.signal,
  }
  const base = {
    invocationId: 'invocation',
    tool: registered.descriptor.reference,
    arguments: '最初参数',
    deadlineAt: 190,
    limits,
    signal: call.signal,
  }
  const input: ToolExecutionRequest<'tool-task'> = {
    ...base,
    source: 'tool-task',
    context: { ...commonContext, execution: turn, lineage },
    turn,
    lineage,
    itemId: 'tool-item',
  }
  const external: ToolExecutionRequest<'external-mcp'> = {
    ...base,
    source: 'external-mcp',
    clientId: 'client',
    auditId: 'audit',
    context: commonContext,
  }

  function prepare(
    request: ToolExecutionRequest<'tool-task'>,
  ): ToolPolicyEvaluationRequest<'tool-task'>
  function prepare(
    request: ToolExecutionRequest<'external-mcp'>,
  ): ToolPolicyEvaluationRequest<'external-mcp'>
  function prepare(request: ToolExecutionRequest) {
    const prepared = prepareToolIntent({
      registry,
      request,
      scopeId: registered.descriptor.scopeId,
      startedAt: 90,
      now: () => at,
      finalArguments: '转换后参数',
      resolveAction: () => ({ effects: [effect], resources: [resource] }),
    })
    if (!prepared.ok)
      throw new Error('测试无法准备 intent', { cause: prepared.error })
    return {
      source: request.source,
      intent: prepared.intent,
      context: request.context,
      signal: request.signal,
    }
  }
  const request = prepare(input)
  const state: {
    current: Omit<CurrentToolPolicy, 'binding'>
    snapshot: ToolInvocationSnapshot | null
    approval: PersistedToolApproval | null
    evidence: Awaited<
      ReturnType<PersistenceReadView['toolInvocations']['evidence']>
    >
  } = {
    current: {
      policyRevision: 'current-revision',
      limits: {
        readOnly: false,
        effects: ['read', 'write', 'external', 'process'],
        capabilities: ['document.access'],
        resources: [resource],
      },
      ancestors: [],
      approval: null,
    },
    snapshot: null,
    approval: null,
    evidence: { claimed: true, observation: null },
  }
  const resolvePolicy = mock<Resolve>(async ({ binding }) => ({
    ...state.current,
    binding,
  }))
  const snapshotRead = mock<PersistenceReadView['toolInvocations']['read']>(
    async () => state.snapshot,
  )
  const readEvidence = mock<PersistenceReadView['toolInvocations']['evidence']>(
    async () => state.evidence,
  )
  const approvalRead = mock<PersistenceReadView['toolApprovals']['read']>(
    async () => state.approval,
  )
  const read: HarnessPersistence['read'] = async (scope, work, options) => {
    expect(scope).toEqual({
      access: 'read',
      hostEpoch: 'host',
      principal,
      authorization: {
        scopeId: 'policy-scope',
        policyRevision: 'current-revision',
      },
    })
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    return work({
      projectorVersion: 1,
      events: { read: unused },
      threads: { read: unused, list: unused },
      turns: { read: unused },
      items: { read: unused, history: unused },
      admissions: { find: unused },
      checkpoints: { latest: unused },
      // 本用例不访问私有模型记录。
      modelAttempts: { read: unused, history: unused, remainingBudget: unused },
      contextCompactions: { read: unused, list: unused },
      toolInvocations: { read: snapshotRead, evidence: readEvidence },
      toolApprovals: { read: approvalRead },
    })
  }
  const policy = createPolicyService({
    registry,
    clock: { now: () => at },
    persistence: { read },
    resolvePolicy,
  })

  /** 模拟已提交记录，使派发复核读取原授权、占用和一次性消费。 */
  function authorize(
    evaluation: Allowed,
  ): ToolPolicyDispatchRequest<'tool-task'> {
    const { intent } = request
    at += 3
    const authorization = {
      authorizationId: 'authorization',
      invocationId: intent.invocationId,
      intentRevision: intent.revision,
      scopeId: evaluation.scopeId,
      policyRevision: evaluation.policyRevision,
      authorizedAt: at,
    }
    const observation = {
      status: 'authorized',
      invocationId: intent.invocationId,
      revision: 'snapshot-revision',
      requestedAt: 90,
      updatedAt: at,
      intent,
      origin: intent.origin,
      tool: intent.descriptor.reference,
    } satisfies Omit<Authorized, 'authorization'>
    if (evaluation.decision === 'allow') {
      const bound = { ...authorization, approval: null }
      state.snapshot = { ...observation, authorization: bound }
      return { ...request, authorization: bound, evaluation }
    }
    const decision = {
      approvalId: 'approval',
      invocationId: intent.invocationId,
      threadId: turn.threadId,
      turnId: turn.turnId,
      decision: 'approve_once',
      status: 'recorded',
      decidedAt: at - 1,
      decidedSeq: 8,
    } as const
    const consumption = {
      consumptionId: 'consumption',
      decision,
      consumedAt: at,
      intentRevision: intent.revision,
    }
    state.approval = {
      request: {
        ...evaluation.approval,
        approvalId: decision.approvalId,
        invocationId: intent.invocationId,
        threadId: turn.threadId,
        turnId: turn.turnId,
        profileId: principal.profileId,
        toolName: intent.descriptor.reference.toolName,
        argumentsDigest: intent.argumentsDigest,
        requestedAt: at - 2,
        policyRevision: evaluation.policyRevision,
      },
      decision,
      consumption,
      itemId: 'approval-item',
      requestedSeq: 7,
      closed: null,
      intentRevision: intent.revision,
    }
    const bound = { ...authorization, approval: consumption }
    state.snapshot = { ...observation, authorization: bound }
    return { ...request, authorization: bound, evaluation }
  }

  async function dispatch() {
    const evaluation = await policy.evaluate(request)
    if (evaluation.decision === 'deny')
      throw new Error('派发夹具未取得准备许可', { cause: evaluation })
    return authorize(evaluation)
  }
  return {
    request,
    prepareExternal: () => prepare(external),
    registered,
    policy,
    state,
    resolvePolicy,
    snapshotRead,
    readEvidence,
    approvalRead,
    dispatch,
    call,
    owner,
    setTime(value: number) {
      at = value
    },
  }
}

test('使用变换后的实际动作，只读范围仍可读取带其他效果的注册工具', async () => {
  const f = fixture({ readOnly: true })
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    phase: 'preparation',
    decision: 'allow',
    policyRevision: 'current-revision',
    approval: null,
  })
  expect(f.resolvePolicy).toHaveBeenCalledTimes(1)
  expect(f.resolvePolicy.mock.calls[0]?.[0].intent.arguments).toBe('转换后参数')
  expect(f.snapshotRead).not.toHaveBeenCalled()
})

test.each(['write', 'external', 'process'] as const)(
  '只读范围拒绝 %s，审批无法覆盖硬性限制',
  async (effect) => {
    const f = fixture({ effect, readOnly: true })
    f.state.current = { ...f.state.current, approval: approvalRule }
    expect(await f.policy.evaluate(f.request)).toMatchObject({
      decision: 'deny',
      approval: null,
      error: { code: 'read-only' },
    })
  },
)

test('能力、实际效果和精确资源都必须在显式范围内', async () => {
  const f = fixture()
  const original = f.state.current
  for (const limits of [
    { ...original.limits, capabilities: [] },
    { ...original.limits, effects: [] },
  ]) {
    f.state.current = { ...original, limits }
    expect(await f.policy.evaluate(f.request)).toMatchObject({
      decision: 'deny',
      error: { code: 'capability-denied' },
    })
  }
  f.state.current = {
    ...original,
    limits: {
      ...original.limits,
      resources: [{ ...resource, namespace: 'foreign' }],
    },
  }
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'resource-denied' },
  })
})

test('真实委派要求完整祖先链，并继承祖先只读及资源限制', async () => {
  const f = fixture({ delegated: true, effect: 'write' })
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'scope-unavailable' },
  })
  const current = f.state.current
  f.state.current = {
    ...current,
    ancestors: [{ ...current.limits, readOnly: true }],
  }
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'read-only' },
  })
  f.state.current = {
    ...current,
    ancestors: [{ ...current.limits, resources: [] }],
  }
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'resource-denied' },
  })
  f.state.current = { ...current, ancestors: [current.limits] }
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'allow',
  })
})

test('审批期限收紧至原 intent，独立 MCP 无法借用人工审批', async () => {
  const f = fixture()
  f.state.current = { ...f.state.current, approval: approvalRule }
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'approval-required',
    approval: { ...approvalRule, expiresAt: 190 },
  })
  const external = f.prepareExternal()
  expect(await f.policy.evaluate(external)).toMatchObject({
    decision: 'deny',
    error: { code: 'approval-invalid' },
  })
  f.state.current = { ...f.state.current, approval: null }
  expect(await f.policy.evaluate(external)).toMatchObject({ decision: 'allow' })
})

test('错配执行实例和排除授权主体均拒绝且不泄露外部策略版本', async () => {
  const f = fixture()
  expect(
    await f.policy.evaluate({
      ...f.request,
      context: {
        ...f.request.context,
        execution: { ...turn, agentInstanceId: 'wrong' },
      },
    }),
  ).toMatchObject({ decision: 'deny', error: { code: 'invalid-context' } })
  expect(f.resolvePolicy).not.toHaveBeenCalled()

  f.resolvePolicy.mockImplementation(async ({ binding }) => ({
    ...f.state.current,
    binding: {
      ...binding,
      principal: { ...principal, subjectId: 'someone-else' },
    },
  }))
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    policyRevision: null,
    error: { code: 'scope-unavailable' },
  })
})

test('权威缺失、异常或畸形响应均阻断并返回脱敏错误', async () => {
  const f = fixture()
  f.resolvePolicy
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('私有后端错误'))
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'scope-unavailable' },
  })
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'policy-unavailable', message: '无法取得有效工具策略' },
  })
  f.resolvePolicy.mockImplementation(async ({ binding }) => ({
    ...f.state.current,
    binding,
    policyRevision: '',
  }))
  expect(await f.policy.evaluate(f.request)).toMatchObject({
    decision: 'deny',
    error: { code: 'policy-unavailable' },
  })
})

test.each(['cancelled', 'deadline-exceeded', 'tool-unavailable'] as const)(
  '等待权威策略时处理 %s',
  async (code) => {
    const f = fixture()
    const began = Promise.withResolvers<Parameters<Resolve>[0]>()
    const answer = Promise.withResolvers<CurrentToolPolicy>()
    f.resolvePolicy.mockImplementation(async (input) => {
      began.resolve(input)
      return answer.promise
    })
    const check = f.policy.evaluate(f.request)
    const { binding, signal } = await began.promise
    if (code === 'cancelled') {
      f.owner.abort(new Error('私有取消原因'))
      expect(signal.aborted).toBe(true)
    } else if (code === 'deadline-exceeded') {
      f.setTime(190)
    } else {
      f.registered.dispose()
    }
    answer.resolve({ binding, ...f.state.current })
    expect(await check).toMatchObject({ decision: 'deny', error: { code } })
  },
)

test('派发读取已提交原授权和占用后才复核当前版本，产生新的评估身份', async () => {
  const f = fixture()
  const request = await f.dispatch()
  f.resolvePolicy.mockImplementation(async ({ binding, phase }) => {
    expect(f.readEvidence).toHaveBeenCalledWith(
      'invocation',
      'snapshot-revision',
    )
    expect(f.approvalRead).toHaveBeenCalledWith('invocation')
    expect(phase).toBe('dispatch')
    return { ...f.state.current, binding }
  })
  const result = await f.policy.revalidateDispatch(request)
  expect(result).toMatchObject({
    phase: 'dispatch',
    decision: 'allow',
    policyRevision: request.authorization.policyRevision,
    invocationId: request.intent.invocationId,
    intentRevision: request.intent.revision,
  })
  expect(result.evaluationId).not.toBe(request.evaluation.evaluationId)
})

test('派发复核拒绝策略换版、权限收窄和撤权', async () => {
  const f = fixture()
  const request = await f.dispatch()
  const current = f.state.current
  f.state.current = { ...current, policyRevision: 'new-revision' }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    policyRevision: 'new-revision',
    error: { code: 'policy-changed' },
  })
  f.state.current = { ...current, limits: { ...current.limits, resources: [] } }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'resource-denied' },
  })
  f.resolvePolicy.mockResolvedValueOnce(null)
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'scope-unavailable' },
  })
})

test('缺失占用、实际动作被替换或已经存在操作证据时拒绝派发', async () => {
  const f = fixture()
  const request = await f.dispatch()
  f.state.evidence = { claimed: false, observation: null }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'invalid-intent' },
  })
  f.state.evidence = { claimed: true, observation: null }
  expect(
    await f.policy.revalidateDispatch({
      ...request,
      intent: { ...request.intent, arguments: '其他参数' },
    }),
  ).toMatchObject({ decision: 'deny', error: { code: 'invalid-intent' } })
  f.state.evidence = {
    claimed: true,
    observation: {
      ok: false,
      dispatch: 'unknown',
      observedStatus: 'indeterminate',
      error: { code: 'unknown', message: '原调用已有观察' },
      effects: null,
    },
  }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'invalid-intent' },
  })
  expect(f.resolvePolicy).toHaveBeenCalledTimes(1)
})

test('同版本突然出现审批要求时拒绝原免审批授权', async () => {
  const f = fixture()
  const request = await f.dispatch()
  f.state.current = { ...f.state.current, approval: approvalRule }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'policy-changed' },
  })
})

test('一次性批准须与权威记录匹配，并仍处于原有效期', async () => {
  const f = fixture()
  f.state.current = {
    ...f.state.current,
    approval: { ...approvalRule, expiresAt: 150 },
  }
  const request = await f.dispatch()
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'allow',
  })
  const original = f.state.approval
  if (!original) throw new Error('测试审批未生成')
  f.state.approval = { ...original, consumption: null }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'approval-invalid' },
  })
  f.state.approval = {
    ...original,
    request: { ...original.request, argumentsDigest: 'other' },
  }
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'approval-invalid' },
  })
  f.state.approval = original
  f.setTime(150)
  expect(await f.policy.revalidateDispatch(request)).toMatchObject({
    decision: 'deny',
    error: { code: 'deadline-exceeded' },
  })
})
