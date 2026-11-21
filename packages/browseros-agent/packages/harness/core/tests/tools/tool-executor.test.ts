import { describe, expect, mock, test } from 'bun:test'
import type { PersistenceWriteResult } from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolPolicyDecision,
  ToolPolicyDispatchDecision,
  ToolPolicyDispatchRequest,
  ToolPolicyEvaluationRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolExecutionEvent,
  ToolExecutionRequest,
  ToolInvocationSnapshot,
  ToolOutput,
  ToolRun,
} from '@browseros/harness-core-api/ports/tool-executor'
import type {
  ApprovalRespondResult,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import {
  createToolExecutor,
  type ToolExecutionLedger,
  type ToolExecutorDependencies,
  ToolObservationHandoffError,
} from '../../src/tools/tool-executor'
import { prepareToolIntent } from '../../src/tools/tool-intent'
import { sameToolData } from '../../src/tools/tool-json'
import {
  createToolRegistry,
  type ToolImplementation,
  type ToolRegistrationDefinition,
} from '../../src/tools/tool-registry'

const principal = { profileId: 'profile', subjectId: 'subject' }
const turn = { threadId: 'thread', turnId: 'turn', agentInstanceId: 'agent' }
const resource = { namespace: 'fake', resourceId: 'counter' }
const output: ToolOutput = {
  value: 1,
  modelContent: [{ type: 'text', text: '1' }],
  artifactIds: [],
  delegation: null,
  effects: {
    coverage: 'partial',
    resources: [{ resource, operation: 'updated' }],
  },
}
const template = {
  reason: '确认计数变更',
  argumentsSummary: '新计数',
  resourceScopeSummary: '计数器',
  expiresAt: 140,
}

function committed<T>(value: T): PersistenceWriteResult<T> {
  return { status: 'committed', value, events: [] }
}

function conflict<T>(value: T): PersistenceWriteResult<T> {
  return { status: 'rolled-back', value, events: [] }
}

function allow(request: ToolPolicyEvaluationRequest) {
  return {
    phase: 'preparation',
    evaluationId: 'evaluation',
    decision: 'allow',
    invocationId: request.intent.invocationId,
    intentRevision: request.intent.revision,
    scopeId: request.intent.context.authorization.scopeId,
    policyRevision: 'current-policy',
    evaluatedAt: 100,
    approval: null,
    error: null,
  } as const satisfies ToolPolicyDecision
}

function ask(request: ToolPolicyEvaluationRequest) {
  return {
    ...allow(request),
    decision: 'approval-required',
    approval: template,
  } as const satisfies ToolPolicyDecision
}

function fresh(request: ToolPolicyDispatchRequest) {
  return {
    phase: 'dispatch',
    evaluationId: 'fresh-evaluation',
    decision: 'allow',
    invocationId: request.intent.invocationId,
    intentRevision: request.intent.revision,
    scopeId: request.authorization.scopeId,
    policyRevision: request.authorization.policyRevision,
    evaluatedAt: 100,
    error: null,
  } as const satisfies ToolPolicyDispatchDecision
}

/** 使用真实 registry、intent、dispatch 和结算模块，隔离私有账本及领域服务。 */
function fixture(
  outputSchema: ToolRegistrationDefinition['outputSchema'] = {
    type: 'integer',
  },
) {
  const trace: string[] = []
  const rows = new Map<string, ToolInvocationSnapshot>()
  const principals = new Map<string, typeof principal>()
  const pending = new Map<string, Readonly<PendingApproval>>()
  const decisions = new Map<string, ApprovalRespondResult>()
  const consumed = new Set<string>()
  const claimed = new Set<string>()
  const retained = new Map<
    string,
    Parameters<ToolExecutionLedger['retainObservation']>[0]
  >()
  const registry = createToolRegistry()
  const adapter = mock<ToolImplementation['execute']>(async () => {
    trace.push('tool')
    return output
  })
  const registration = registry.register(
    {
      toolName: 'counter',
      revision: 'v1',
      namespace: 'test',
      ownerId: 'owner',
      scopeId: 'visible-tools',
      schemaVersion: 1,
      description: '计数',
      inputSchema: {
        type: 'object',
        properties: { count: { type: 'integer' } },
        required: ['count'],
        additionalProperties: false,
      },
      outputSchema,
      effects: ['read', 'write'],
      requiredCapabilities: [],
      timeoutMs: 65,
      concurrencyKey: null,
      idempotency: 'none',
    },
    { execute: adapter },
  )
  const invocation = new AbortController()
  const execution = new AbortController()
  const args = { count: 1 }
  const generalContext = {
    hostEpoch: 'host',
    principal,
    authorization: {
      scopeId: 'policy-scope',
      policyRevision: 'old-policy',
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
    deadlineAt: 220,
    signal: execution.signal,
  }
  const base = {
    invocationId: 'invocation',
    tool: registration.descriptor.reference,
    arguments: args,
    signal: invocation.signal,
    deadlineAt: 180,
    limits: {
      maxArgumentsBytes: 256,
      maxResultBytes: 2048,
      maxModelContentBytes: 256,
      maxArtifacts: 0,
      maxResourceEffects: 4,
    },
  }
  const lineage = { type: 'root' } as const
  const request = {
    ...base,
    source: 'tool-task',
    turn,
    lineage,
    itemId: 'item',
    context: { ...generalContext, execution: turn, lineage },
  } satisfies ToolExecutionRequest<'tool-task'>
  const external = {
    ...base,
    source: 'external-mcp',
    clientId: 'client',
    auditId: 'audit',
    context: generalContext,
  } satisfies ToolExecutionRequest<'external-mcp'>
  let now = 100
  const scheduled = new Set<{ at: number; onDue: () => void }>()
  const scheduleDeadline = mock<ToolExecutorDependencies['scheduleDeadline']>(
    (at, onDue) => {
      const registration = { at, onDue }
      scheduled.add(registration)
      return () => {
        scheduled.delete(registration)
      }
    },
  )
  const advance = (at: number) => {
    now = at
    for (const timer of scheduled) if (timer.at <= at) timer.onDue()
  }
  const respond = (
    approval: Readonly<PendingApproval>,
    decision: ApprovalRespondResult['decision'],
  ) => {
    const receipt: ApprovalRespondResult = {
      approvalId: approval.approvalId,
      threadId: approval.threadId,
      turnId: approval.turnId,
      invocationId: approval.invocationId,
      decidedAt: now,
      decidedSeq: 2,
      status: 'recorded',
      decision,
    }
    decisions.set(receipt.approvalId, receipt)
    return receipt
  }
  const ledger = {
    admit: mock<ToolExecutionLedger['admit']>(async (initial, context) => {
      trace.push('admit')
      if (rows.has(initial.invocationId)) return conflict(initial)
      rows.set(initial.invocationId, initial)
      principals.set(initial.invocationId, context.principal)
      return committed(initial)
    }),
    requestApproval: mock<ToolExecutionLedger['requestApproval']>(
      async (previous, next) => {
        trace.push('request-approval')
        if (rows.get(previous.invocationId)?.revision !== previous.revision)
          return conflict(next)
        pending.set(next.approval.approvalId, next.approval)
        rows.set(previous.invocationId, next.snapshot)
        return committed(next)
      },
    ),
    authorize: mock<ToolExecutionLedger['authorize']>(
      async (previous, next, evaluation, original) => {
        trace.push('authorize')
        if (rows.get(previous.invocationId)?.revision !== previous.revision)
          return conflict(next)
        const consumption = next.authorization.approval
        if (evaluation.decision === 'approval-required') {
          if (
            !original ||
            !consumption ||
            now >= original.expiresAt ||
            !sameToolData(original, pending.get(original.approvalId)) ||
            !sameToolData(
              consumption.decision,
              decisions.get(original.approvalId),
            ) ||
            consumed.has(original.approvalId)
          )
            return conflict(next)
          consumed.add(original.approvalId)
          pending.delete(original.approvalId)
        }
        rows.set(next.invocationId, next)
        return committed(next)
      },
    ),
    claimDispatch: mock<ToolExecutionLedger['claimDispatch']>(
      async (original) => {
        trace.push('claim')
        if (
          rows.get(original.invocationId)?.revision !== original.revision ||
          claimed.has(original.invocationId)
        )
          return conflict(original)
        claimed.add(original.invocationId)
        return committed(original)
      },
    ),
    recordDispatch: mock<ToolExecutionLedger['recordDispatch']>(
      async (previous, next) => {
        trace.push('record-dispatch')
        if (
          rows.get(previous.invocationId)?.revision !== previous.revision ||
          !claimed.has(previous.invocationId)
        )
          return conflict(next)
        rows.set(next.invocationId, next)
        return committed(next)
      },
    ),
    settle: mock<ToolExecutionLedger['settle']>(async (previous, next) => {
      trace.push('settle')
      if (rows.get(previous.invocationId)?.revision !== previous.revision)
        return conflict(next)
      rows.set(next.invocationId, next)
      for (const approval of pending.values())
        if (approval.invocationId === next.invocationId)
          pending.delete(approval.approvalId)
      return committed(next)
    }),
    retainObservation: mock<ToolExecutionLedger['retainObservation']>(
      async (entry) => {
        trace.push('retain-observation')
        if (
          rows.get(entry.snapshot.invocationId)?.revision !==
          entry.snapshot.revision
        )
          return conflict(entry)
        retained.set(entry.snapshot.invocationId, entry)
        return committed(entry)
      },
    ),
    read: mock<ToolExecutionLedger['read']>(async (query) => {
      const caller =
        query.caller.type === 'internal'
          ? query.caller.principal
          : query.caller.session
      const owner = principals.get(query.invocationId)
      if (
        owner &&
        (owner.profileId !== caller.profileId ||
          owner.subjectId !== caller.subjectId)
      )
        throw new Error('当前调用者没有读取权限')
      return structuredClone(rows.get(query.invocationId) ?? null)
    }),
  }
  const policy = {
    evaluate: mock<ToolExecutorDependencies['policy']['evaluate']>(
      async (input) => {
        trace.push('evaluate')
        return allow(input)
      },
    ),
    revalidateDispatch: mock<
      ToolExecutorDependencies['policy']['revalidateDispatch']
    >(async (input) => {
      trace.push('revalidate')
      return fresh(input)
    }),
  }
  const waitForApproval = mock<ToolExecutorDependencies['waitForApproval']>(
    async (approval) => {
      trace.push('wait')
      return respond(approval, 'approve_once')
    },
  )
  const resolveAction = mock<ToolExecutorDependencies['resolveAction']>(
    (_, finalArgs) => ({
      effects: [sameToolData(finalArgs, { count: 1 }) ? 'read' : 'write'],
      resources: [resource],
    }),
  )
  const deps = {
    ledger,
    registry,
    policy,
    clock: { now: () => now },
    scheduleDeadline,
    waitForApproval,
    resolveAction,
    resolveScope: () => registration.descriptor.scopeId,
  } satisfies ToolExecutorDependencies
  const create = (
    optional?: Pick<
      ToolExecutorDependencies,
      'transformArguments' | 'onSettled'
    >,
  ) => createToolExecutor({ ...deps, ...optional })
  const query = {
    caller: { type: 'internal', hostEpoch: 'reader', principal },
    invocationId: request.invocationId,
    signal: new AbortController().signal,
  } as const
  return {
    trace,
    rows,
    retained,
    pending,
    consumed,
    registry,
    adapter,
    registration,
    invocation,
    execution,
    args,
    request,
    external,
    advance,
    scheduled,
    scheduleDeadline,
    respond,
    ledger,
    policy,
    waitForApproval,
    resolveAction,
    create,
    query,
  }
}

async function collect(run: ToolRun) {
  const events: ToolExecutionEvent[] = []
  for await (const event of run.events) events.push(event)
  const last = events.at(-1)
  if (last?.type !== 'settled') throw new Error('应有流尾结算')
  expect(events.filter((event) => event.type === 'settled')).toHaveLength(1)
  return { events, result: last.result }
}

describe('统一 ToolExecutor', () => {
  test('按提交顺序发布快照和唯一结算，无消费者也能收尾', async () => {
    const f = fixture()
    const executor = f.create()
    const run = executor.execute(f.request)
    await run.finished
    const { events, result } = await collect(run)
    expect(events.map((event) => event.type)).toEqual([
      'snapshot',
      'snapshot',
      'snapshot',
      'settled',
    ])
    expect(f.trace).toEqual([
      'admit',
      'evaluate',
      'authorize',
      'claim',
      'revalidate',
      'tool',
      'record-dispatch',
      'settle',
    ])
    expect(f.adapter).toHaveBeenCalledTimes(1)
    expect(f.scheduleDeadline.mock.calls[0]?.[0]).toBe(165)
    expect(f.scheduled.size).toBe(0)
    expect(result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'succeeded',
        dispatch: 'dispatched',
        output,
        authorization: { policyRevision: 'current-policy', approval: null },
      },
    })
    const read = await executor.read(f.query)
    if (result.status !== 'recorded') throw new Error('应有已提交结算')
    expect(read).toEqual(result.snapshot)
    expect(Object.isFrozen(read?.intent?.arguments)).toBe(true)
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('模型入口保留原模型 step 和真实 Turn', async () => {
    const f = fixture()
    const request = {
      ...f.request,
      source: 'model',
      call: {
        modelRequestId: 'model-request',
        attempt: 1,
        purpose: { type: 'step', step: 2 },
      },
      modelCallId: 'model-call',
    } as const
    const run = f.create().execute(request)
    const { result } = await collect(run)
    await run.finished
    expect(result).toMatchObject({
      status: 'recorded',
      snapshot: {
        origin: {
          source: 'model',
          turn,
          call: request.call,
          modelCallId: 'model-call',
        },
      },
    })
  })

  test('参数 Hook 后重新校验、分类和评估，批准事务绑定最终摘要', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    const original = prepareToolIntent({
      request: f.request,
      registry: f.registry,
      scopeId: 'visible-tools',
      startedAt: 100,
      now: () => 100,
      finalArguments: f.args,
      resolveAction: () => ({ effects: ['read'], resources: [resource] }),
    })
    if (!original.ok) throw new Error('原始参数应可验证')
    const entering = Promise.withResolvers<Readonly<PendingApproval>>()
    const answer = Promise.withResolvers<ApprovalRespondResult>()
    f.waitForApproval.mockImplementation(async (approval) => {
      entering.resolve(approval)
      return answer.promise
    })
    const transformArguments = mock<
      NonNullable<ToolExecutorDependencies['transformArguments']>
    >(async (_, args) => {
      expect(args).toEqual({ count: 1 })
      expect(Object.isFrozen(args)).toBe(true)
      return { count: 2 }
    })
    const run = f.create({ transformArguments }).execute(f.request)
    f.args.count = 9
    const iterator = run.events[Symbol.asyncIterator]()
    expect((await iterator.next()).value).toMatchObject({
      type: 'snapshot',
      snapshot: { status: 'prepared' },
    })
    const pending = await entering.promise
    const notice = await iterator.next()
    expect(notice.value).toEqual({
      type: 'approval-required',
      approval: pending,
    })
    expect(f.pending.get(pending.approvalId)).toEqual(pending)
    expect(pending).toMatchObject({
      profileId: 'profile',
      threadId: 'thread',
      turnId: 'turn',
      policyRevision: 'current-policy',
    })
    const reviewed = f.policy.evaluate.mock.calls[0]?.[0]?.intent
    expect(reviewed).toMatchObject({
      arguments: { count: 2 },
      effects: ['write'],
      resources: [resource],
      argumentsDigest: pending.argumentsDigest,
    })
    expect(pending.argumentsDigest).not.toBe(original.intent.argumentsDigest)
    expect(f.adapter).not.toHaveBeenCalled()
    const decision = f.respond(pending, 'approve_once')
    answer.resolve(decision)
    expect((await iterator.next()).value).toMatchObject({
      type: 'snapshot',
      snapshot: {
        status: 'authorized',
        authorization: {
          approval: { decision, intentRevision: reviewed?.revision },
        },
      },
    })
    expect((await iterator.next()).value).toMatchObject({
      type: 'snapshot',
      snapshot: { status: 'dispatched' },
    })
    expect((await iterator.next()).value).toMatchObject({
      type: 'settled',
      result: { status: 'recorded' },
    })
    expect((await iterator.next()).done).toBe(true)
    await run.finished
    expect(f.consumed).toEqual(new Set([pending.approvalId]))
    expect(f.policy.revalidateDispatch.mock.calls[0]?.[0]?.intent).toEqual(
      reviewed,
    )
    expect(f.adapter.mock.calls[0]?.[0]).toEqual(reviewed)
    expect(f.ledger.authorize).toHaveBeenCalledTimes(1)
  })

  test('独立 MCP 可走明确免审批路径，要求人审时零派发', async () => {
    const f = fixture()
    const successful = f.create().execute(f.external)
    expect((await collect(successful)).result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'succeeded',
        origin: {
          source: 'external-mcp',
          clientId: 'client',
          auditId: 'audit',
        },
      },
    })
    await successful.finished
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    const blocked = f
      .create()
      .execute({ ...f.external, invocationId: 'second' })
    expect((await collect(blocked)).result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'failed',
        dispatch: 'not-dispatched',
        error: { code: 'approval-unavailable' },
      },
    })
    await blocked.finished
    expect(f.ledger.requestApproval).not.toHaveBeenCalled()
    expect(f.waitForApproval).not.toHaveBeenCalled()
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('变换后的无效参数在策略、审批和派发前拦截', async () => {
    const f = fixture()
    const run = f
      .create({ transformArguments: () => ({ count: '无效' }) })
      .execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'failed',
        intent: null,
        error: { code: 'invalid-arguments' },
      },
    })
    await run.finished
    expect(f.policy.evaluate).not.toHaveBeenCalled()
    expect(f.ledger.authorize).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('准备阶段 Policy 拒绝时真实工具及审批次数为零', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ({
      ...allow(request),
      decision: 'deny',
      error: { code: 'read-only', message: '只读约束' },
    }))
    const run = f.create().execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'failed',
        dispatch: 'not-dispatched',
        error: { code: 'policy-denied' },
      },
    })
    await run.finished
    expect(f.ledger.authorize).not.toHaveBeenCalled()
    expect(f.waitForApproval).not.toHaveBeenCalled()
    expect(f.ledger.claimDispatch).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('准备评估返回其他 intent 的允许时仍阻断派发', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ({
      ...allow(request),
      intentRevision: 'older-intent',
    }))
    const run = f.create().execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'failed',
        dispatch: 'not-dispatched',
        error: { code: 'policy-unavailable' },
      },
    })
    await run.finished
    expect(f.ledger.authorize).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('批准后派发复核发现撤权，记录原消费且真实工具次数为零', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    f.policy.revalidateDispatch.mockImplementation(async (request) => ({
      ...fresh(request),
      decision: 'deny',
      error: { code: 'resource-denied', message: '当前已撤权' },
    }))
    const run = f.create().execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'failed',
        dispatch: 'not-dispatched',
        error: { code: 'policy-denied' },
        authorization: { approval: { decision: { decision: 'approve_once' } } },
      },
    })
    await run.finished
    expect(f.consumed.size).toBe(1)
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test.each(['reject', 'wrong-id'] as const)(
    '审批 %s 时不消费且不调用工具',
    async (scenario) => {
      const f = fixture()
      f.policy.evaluate.mockImplementation(async (request) => ask(request))
      f.waitForApproval.mockImplementation(async (pending) => {
        if (scenario === 'reject') return f.respond(pending, 'reject')
        return {
          ...f.respond(pending, 'approve_once'),
          approvalId: 'other-approval',
        }
      })
      const run = f.create().execute(f.request)
      expect((await collect(run)).result).toMatchObject({
        status: 'recorded',
        snapshot: {
          status: 'failed',
          dispatch: 'not-dispatched',
          authorization: null,
          error: {
            code:
              scenario === 'reject'
                ? 'approval-rejected'
                : 'approval-unavailable',
          },
        },
      })
      await run.finished
      expect(f.ledger.authorize).not.toHaveBeenCalled()
      expect(f.pending.size).toBe(0)
      expect(f.consumed.size).toBe(0)
      expect(f.adapter).not.toHaveBeenCalled()
    },
  )

  test('审批到期通知原等待并等待其退出，已过期答复不可消费', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    const started = Promise.withResolvers<{
      pending: Readonly<PendingApproval>
      signal: AbortSignal
    }>()
    const leave = Promise.withResolvers<ApprovalRespondResult>()
    f.waitForApproval.mockImplementation(async (pending, signal) => {
      started.resolve({ pending, signal })
      return leave.promise
    })
    const run = f.create().execute(f.request)
    const { pending, signal } = await started.promise
    f.advance(pending.expiresAt)
    expect(signal.aborted).toBe(true)
    expect(f.scheduled.size).toBe(2)
    leave.resolve(f.respond(pending, 'approve_once'))
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'failed', error: { code: 'deadline-exceeded' } },
    })
    await run.finished
    expect(f.consumed.size).toBe(0)
    expect(f.scheduled.size).toBe(0)
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('批准有效期过后，已开始的工具仍由原执行期限监督', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    const started = Promise.withResolvers<AbortSignal>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async (_, signal) => {
      started.resolve(signal)
      return leave.promise
    })
    const run = f.create().execute(f.request)
    const signal = await started.promise
    f.advance(template.expiresAt)
    expect(signal.aborted).toBe(false)
    leave.resolve(output)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'succeeded' },
    })
    await run.finished
  })

  test('同一身份在本地和跨 Executor 只取得一次接纳及执行', async () => {
    const f = fixture()
    const started = Promise.withResolvers<void>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async () => {
      started.resolve()
      return leave.promise
    })
    const executor = f.create()
    const first = executor.execute(f.request)
    expect(() => executor.execute(f.request)).toThrow('工具调用身份已存在')
    await started.promise
    const observer = mock(() => {})
    const other = f.create({ onSettled: observer })
    const second = other.execute(f.request)
    await expect(second.events[Symbol.asyncIterator]().next()).rejects.toThrow(
      '工具调用身份已存在',
    )
    await second.finished
    expect(await other.read(f.query)).toMatchObject({ status: 'dispatched' })
    expect(observer).not.toHaveBeenCalled()
    leave.resolve(output)
    await first.finished
    const replay = executor.execute(f.request)
    await expect(replay.events[Symbol.asyncIterator]().next()).rejects.toThrow(
      '工具调用身份已存在',
    )
    await replay.finished
    expect(await executor.read(f.query)).toMatchObject({
      status: 'succeeded',
      dispatch: 'dispatched',
    })
    expect(f.adapter).toHaveBeenCalledTimes(1)
    expect(f.ledger.settle).toHaveBeenCalledTimes(1)
  })

  test('固定输出 Schema 无效时在 Policy 和一次性审批之前失败', async () => {
    const f = fixture({ type: 'integer', minimum: 1 })
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    const run = f.create().execute(f.request)
    const { events, result } = await collect(run)
    await run.finished
    expect(events.map((event) => event.type)).toEqual(['snapshot', 'settled'])
    expect(result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'failed',
        dispatch: 'not-dispatched',
        error: { code: 'invalid-output-schema' },
      },
    })
    expect(f.policy.evaluate).not.toHaveBeenCalled()
    expect(f.ledger.requestApproval).not.toHaveBeenCalled()
    expect(f.waitForApproval).not.toHaveBeenCalled()
    expect(f.consumed.size).toBe(0)
    expect(f.ledger.authorize).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test.each(['initial', 'hook'] as const)(
    '%s 参数中的共享子树超限时不访问后续节点',
    async (phase) => {
      const f = fixture()
      const inspectTail = mock(() => [])
      type SharedValue = string | { left: SharedValue; right: SharedValue }
      let shared: SharedValue = '\n计数'
      for (let index = 0; index < 18; index++)
        shared = { left: shared, right: shared }
      const oversized = {
        first: shared,
        tail: new Proxy({}, { ownKeys: inspectTail }),
      }
      const transformArguments = mock(() => oversized)
      const run = f.create({ transformArguments }).execute({
        ...f.request,
        arguments: phase === 'initial' ? oversized : f.request.arguments,
        limits: { ...f.request.limits, maxArgumentsBytes: 64 },
      })
      expect((await collect(run)).result).toMatchObject({
        status: 'recorded',
        snapshot: { status: 'failed', error: { code: 'arguments-too-large' } },
      })
      await run.finished
      expect(inspectTail).not.toHaveBeenCalled()
      expect(transformArguments).toHaveBeenCalledTimes(phase === 'hook' ? 1 : 0)
      expect(f.policy.evaluate).not.toHaveBeenCalled()
      expect(f.adapter).not.toHaveBeenCalled()
    },
  )

  test('提前唤醒或墙钟倒退时重排同一绝对期限并忽略旧回调', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => {
      const first = [...f.scheduled][0]
      if (!first) throw new Error('缺少调用计时器')
      f.advance(95)
      first.onDue()
      first.onDue()
      expect(f.scheduled.size).toBe(1)
      expect([...f.scheduled][0]).not.toBe(first)
      expect(request.signal.aborted).toBe(false)
      return allow(request)
    })
    const run = f.create().execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'succeeded' },
    })
    await run.finished
    expect(f.scheduleDeadline.mock.calls.map(([at]) => at)).toEqual([165, 165])
    expect(f.adapter).toHaveBeenCalledTimes(1)
    expect(f.scheduled.size).toBe(0)
  })

  test('审批计时器也须等到实际期限才取消等待', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    const started = Promise.withResolvers<AbortSignal>()
    const leave = Promise.withResolvers<ApprovalRespondResult | null>()
    f.waitForApproval.mockImplementation(async (_, signal) => {
      started.resolve(signal)
      return leave.promise
    })
    const run = f.create().execute(f.request)
    const signal = await started.promise
    const early = [...f.scheduled].find(({ at }) => at === template.expiresAt)
    if (!early) throw new Error('缺少审批计时器')
    early.onDue()
    expect(signal.aborted).toBe(false)
    expect(f.scheduleDeadline.mock.calls.map(([at]) => at)).toEqual([
      165,
      template.expiresAt,
      template.expiresAt,
    ])
    f.advance(template.expiresAt)
    expect(signal.aborted).toBe(true)
    leave.resolve(null)
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'failed', error: { code: 'deadline-exceeded' } },
    })
    await run.finished
    expect(f.adapter).not.toHaveBeenCalled()
    expect(f.scheduled.size).toBe(0)
  })

  test('read 按阶段拒绝缺失、错配或违反历史 Schema 的账本快照', async () => {
    const f = fixture()
    const executor = f.create()
    const run = executor.execute(f.request)
    await run.finished
    const original = await executor.read(f.query)
    if (original?.status !== 'succeeded') throw new Error('缺少已提交工具结果')
    const { output: capturedOutput, ...withoutOutput } = original
    const bad: unknown[] = [
      withoutOutput,
      { ...original, intent: null, authorization: null },
      { ...original, intent: null },
      { ...original, authorization: null },
      { ...original, output: null },
      { ...original, output: { ...capturedOutput, value: '错误类型' } },
      {
        ...original,
        authorization: { ...original.authorization, scopeId: 'other' },
      },
      {
        ...withoutOutput,
        status: 'prepared',
        authorization: original.authorization,
      },
      { ...original, revision: '' },
      { ...original, error: { code: 'FAIL', message: '错误' } },
    ]
    for (const row of bad) {
      f.ledger.read.mockResolvedValue(row as ToolInvocationSnapshot)
      await expect(executor.read(f.query)).rejects.toThrow()
    }
    f.registration.dispose()
    f.ledger.read.mockResolvedValue(original)
    expect(await executor.read(f.query)).toEqual(original)
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('接纳回执访问器不执行，未确认接纳只产生流尾结算', async () => {
    const f = fixture()
    const readStatus = mock(() => {
      throw new Error('不应读取回执访问器')
    })
    const receipt = Object.defineProperty({}, 'status', {
      get: readStatus,
      enumerable: true,
    })
    f.ledger.admit.mockResolvedValue(
      receipt as Awaited<ReturnType<ToolExecutionLedger['admit']>>,
    )
    const run = f.create().execute(f.request)
    const { events, result } = await collect(run)
    await run.finished
    expect(events.map((event) => event.type)).toEqual(['settled'])
    expect(result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'not-dispatched',
      error: { code: 'admission-unconfirmed' },
    })
    expect(readStatus).not.toHaveBeenCalled()
    expect(f.policy.evaluate).not.toHaveBeenCalled()
    expect(f.ledger.settle).not.toHaveBeenCalled()
  })

  test('审批提交未确认时不发布待决审批也不进入等待', async () => {
    const f = fixture()
    f.policy.evaluate.mockImplementation(async (request) => ask(request))
    f.ledger.requestApproval.mockResolvedValue({
      status: 'indeterminate',
      cause: null,
    })
    const run = f.create().execute(f.request)
    const { events, result } = await collect(run)
    await run.finished
    expect(events.map((event) => event.type)).toEqual(['snapshot', 'settled'])
    expect(result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'not-dispatched',
      error: { code: 'approval-commit-unconfirmed' },
    })
    expect(f.waitForApproval).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('授权提交回执丢失时保留原 intent，真实工具次数为零', async () => {
    const f = fixture()
    const persist = f.ledger.authorize.getMockImplementation()
    f.ledger.authorize.mockImplementation(async (...args) => {
      await persist?.(...args)
      return { status: 'indeterminate', cause: '内部故障' }
    })
    const executor = f.create()
    const run = executor.execute(f.request)
    const { events, result } = await collect(run)
    await run.finished
    expect(events.map((event) => event.type)).toEqual(['snapshot', 'settled'])
    expect(result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'not-dispatched',
      authorization: null,
      intent: { invocationId: f.request.invocationId },
      error: { code: 'authorization-commit-unconfirmed' },
    })
    expect(await executor.read(f.query)).toMatchObject({ status: 'authorized' })
    expect(f.ledger.claimDispatch).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('授权提交后收到迟到确认，已取消的上下文不能取得占用', async () => {
    const f = fixture()
    const persist = f.ledger.authorize.getMockImplementation()
    const accepted = Promise.withResolvers<void>()
    const acknowledge = Promise.withResolvers<void>()
    f.ledger.authorize.mockImplementation(async (...args) => {
      if (!persist) throw new Error('缺少账本替身')
      const receipt = await persist(...args)
      accepted.resolve()
      await acknowledge.promise
      return receipt
    })
    const run = f.create().execute(f.request)
    await accepted.promise
    f.execution.abort()
    acknowledge.resolve()
    expect((await collect(run)).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'cancelled', dispatch: 'not-dispatched' },
    })
    await run.finished
    expect(f.ledger.claimDispatch).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test.each(['invocation', 'execution'] as const)(
    '%s 信号的其他监听器停止事件传播也不能绕过取消',
    async (source) => {
      const f = fixture()
      const controller = f[source]
      controller.signal.addEventListener('abort', (event) =>
        event.stopImmediatePropagation(),
      )
      if (source === 'invocation') {
        f.policy.evaluate.mockImplementation(async (request) => {
          controller.abort()
          return allow(request)
        })
      } else {
        f.policy.revalidateDispatch.mockImplementation(async (request) => {
          controller.abort()
          return fresh(request)
        })
      }
      const run = f.create().execute(f.request)
      expect((await collect(run)).result).toMatchObject({
        status: 'recorded',
        snapshot: { status: 'cancelled', dispatch: 'not-dispatched' },
      })
      await run.finished
      expect(controller.signal.aborted).toBe(true)
      expect(f.adapter).not.toHaveBeenCalled()
      expect(f.ledger.recordDispatch).not.toHaveBeenCalled()
    },
  )

  test('排他占用未确认时保持原授权的未知位置，不覆盖账本', async () => {
    const f = fixture()
    f.ledger.claimDispatch.mockResolvedValue({
      status: 'indeterminate',
      cause: null,
    })
    const run = f.create().execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'unknown',
      outcome: null,
      authorization: { invocationId: f.request.invocationId },
      error: { code: 'dispatch-claim-unconfirmed' },
    })
    await run.finished
    expect(f.ledger.settle).not.toHaveBeenCalled()
    expect(f.policy.revalidateDispatch).not.toHaveBeenCalled()
    expect(f.adapter).not.toHaveBeenCalled()
  })

  test('发送后超时且边界未确认时保留未知，并等待本地适配器退出', async () => {
    const f = fixture()
    const started = Promise.withResolvers<AbortSignal>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async (_, signal) => {
      started.resolve(signal)
      return leave.promise
    })
    const executor = f.create()
    const run = executor.execute(f.request)
    const observed = collect(run)
    const signal = await started.promise
    f.advance(165)
    expect(signal.aborted).toBe(true)
    const { events, result } = await observed
    expect(events.at(-2)).toMatchObject({
      type: 'snapshot',
      snapshot: { status: 'dispatched' },
    })
    expect(result).toMatchObject({
      status: 'recorded',
      snapshot: {
        status: 'indeterminate',
        dispatch: 'unknown',
        error: { code: 'dispatch-deadline-exceeded' },
      },
    })
    expect(await executor.read(f.query)).toMatchObject({
      status: 'indeterminate',
    })
    expect(() => executor.execute(f.request)).toThrow('工具调用身份已存在')
    expect(f.scheduled.size).toBe(1)
    leave.reject(new Error('确认丢失'))
    await run.finished
    expect(f.scheduled.size).toBe(0)
    expect(f.adapter).toHaveBeenCalledTimes(1)
    expect(f.ledger.settle).toHaveBeenCalledTimes(1)
  })

  test('未退出时可读取已提交派发，晚到成功只核对原调用并保留效果', async () => {
    const f = fixture()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockReturnValue(leave.promise)
    const observer = mock(() => {})
    const executor = f.create({ onSettled: observer })
    const run = executor.execute(f.request)
    const iterator = run.events[Symbol.asyncIterator]()
    await iterator.next()
    await iterator.next()
    const dispatched = (await iterator.next()).value
    expect(dispatched).toMatchObject({
      type: 'snapshot',
      snapshot: { status: 'dispatched' },
    })
    expect(await executor.read(f.query)).toEqual(dispatched.snapshot)
    f.advance(165)
    const settled = (await iterator.next()).value
    expect(settled).toMatchObject({
      type: 'settled',
      result: { status: 'recorded', snapshot: { status: 'indeterminate' } },
    })
    expect((await iterator.next()).done).toBe(true)
    leave.resolve(output)
    await run.finished
    expect(await executor.read(f.query)).toMatchObject({
      status: 'succeeded',
      output,
    })
    expect(f.ledger.settle.mock.calls[1]?.[0]).toEqual(settled.result.snapshot)
    expect(f.ledger.claimDispatch).toHaveBeenCalledTimes(1)
    expect(f.adapter).toHaveBeenCalledTimes(1)
    expect(observer).toHaveBeenCalledTimes(1)
  })

  test('超时写入无确认时，事件保留未知观察和原授权', async () => {
    const f = fixture()
    const entered = Promise.withResolvers<void>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async () => {
      entered.resolve()
      return leave.promise
    })
    f.ledger.settle.mockResolvedValue({ status: 'indeterminate', cause: null })
    const executor = f.create()
    const run = executor.execute(f.request)
    const observed = collect(run)
    await entered.promise
    f.advance(165)
    expect((await observed).result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'unknown',
      authorization: { invocationId: f.request.invocationId },
      outcome: {
        status: 'indeterminate',
        error: { code: 'dispatch-deadline-exceeded' },
      },
    })
    expect(await executor.read(f.query)).toMatchObject({ status: 'dispatched' })
    leave.reject(new Error('确认丢失'))
    await run.finished
    expect(f.ledger.settle).toHaveBeenCalledTimes(1)
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('超时后晚到成功的核对写入无确认时，退出句柄保留观察', async () => {
    const f = fixture()
    const entered = Promise.withResolvers<void>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async () => {
      entered.resolve()
      return leave.promise
    })
    const write = f.ledger.settle.getMockImplementation()
    if (!write) throw new Error('缺少测试账本')
    f.ledger.settle.mockImplementation(async (previous, next, context) =>
      next.status === 'succeeded'
        ? { status: 'indeterminate', cause: null }
        : write(previous, next, context),
    )
    const executor = f.create()
    const run = executor.execute(f.request)
    const observed = collect(run)
    await entered.promise
    f.advance(165)
    expect((await observed).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'indeterminate' },
    })
    leave.resolve(output)
    const handoff = await run.finished.catch((error: unknown) => error)
    expect(handoff).toBeInstanceOf(ToolObservationHandoffError)
    expect(handoff).toMatchObject({
      result: {
        status: 'unconfirmed',
        dispatch: 'dispatched',
        outcome: { status: 'succeeded', output },
      },
    })
    expect(await executor.read(f.query)).toMatchObject({
      status: 'indeterminate',
    })
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('派发记录回执丢失时，超时流不发布未经确认的快照', async () => {
    const f = fixture()
    const entered = Promise.withResolvers<void>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async () => {
      entered.resolve()
      return leave.promise
    })
    const record = f.ledger.recordDispatch.getMockImplementation()
    if (!record) throw new Error('缺少测试账本')
    f.ledger.recordDispatch.mockImplementation(async (previous, next) => {
      await record(previous, next)
      return { status: 'indeterminate', cause: null }
    })
    const executor = f.create()
    const run = executor.execute(f.request)
    const observed = collect(run)
    await entered.promise
    f.advance(165)
    const { events, result } = await observed
    expect(events.map((event) => event.type)).toEqual([
      'snapshot',
      'snapshot',
      'settled',
    ])
    expect(result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'unknown',
      outcome: { status: 'indeterminate' },
    })
    expect(await executor.read(f.query)).toMatchObject({ status: 'dispatched' })
    leave.reject(new Error('仍无确认'))
    await run.finished
    expect(f.ledger.recordDispatch).toHaveBeenCalledTimes(1)
    expect(f.ledger.claimDispatch).toHaveBeenCalledTimes(1)
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('操作成功但结果提交回执丢失，原成功效果仍可供核对', async () => {
    const f = fixture()
    const persist = f.ledger.settle.getMockImplementation()
    f.ledger.settle.mockImplementation(async (...args) => {
      await persist?.(...args)
      return { status: 'indeterminate', cause: null }
    })
    const executor = f.create()
    const run = executor.execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'dispatched',
      outcome: { status: 'succeeded', output },
      error: { code: 'result-commit-unconfirmed' },
    })
    await run.finished
    expect(await executor.read(f.query)).toMatchObject({
      status: 'succeeded',
      output,
    })
    expect(f.adapter).toHaveBeenCalledTimes(1)
    expect(f.ledger.settle).toHaveBeenCalledTimes(1)
  })

  test('输出 Schema 失败保留原派发和效果证据', async () => {
    const f = fixture()
    f.adapter.mockResolvedValue({ ...output, value: '错误类型' })
    const run = f.create().execute(f.request)
    expect((await collect(run)).result).toMatchObject({
      status: 'unconfirmed',
      dispatch: 'dispatched',
      outcome: null,
      error: { code: 'invalid-output-value' },
      partialObservation: {
        observedStatus: 'succeeded',
        effects: output.effects,
      },
    })
    await run.finished
    expect(f.ledger.retainObservation.mock.calls[0]?.[0]).toMatchObject({
      snapshot: { status: 'dispatched', invocationId: f.request.invocationId },
      observation: {
        observedStatus: 'succeeded',
        dispatch: 'dispatched',
        effects: output.effects,
      },
    })
    expect(f.retained.get(f.request.invocationId)?.observation.effects).toEqual(
      output.effects,
    )
    expect(f.ledger.settle).not.toHaveBeenCalled()
  })

  test.each(['rejected', 'indeterminate', 'different'] as const)(
    '效果证据写入回执 %s 时，事件和退出句柄均保留原证据',
    async (kind) => {
      const f = fixture()
      f.adapter.mockResolvedValue({ ...output, value: '错误类型' })
      f.ledger.retainObservation.mockImplementation(async (entry) => {
        if (kind === 'rejected') throw new Error('证据提交失败')
        if (kind === 'indeterminate')
          return { status: 'indeterminate', cause: null }
        return committed({
          ...entry,
          observation: { ...entry.observation, effects: null },
        })
      })
      const executor = f.create()
      const run = executor.execute(f.request)
      const { result } = await collect(run)
      expect(result).toMatchObject({
        status: 'unconfirmed',
        dispatch: 'dispatched',
        outcome: null,
        error: { code: 'observation-commit-unconfirmed' },
        partialObservation: {
          observedStatus: 'succeeded',
          effects: output.effects,
          error: { code: 'invalid-output-value' },
        },
      })
      if (result.status !== 'unconfirmed') throw new Error('应携带未决观察')
      expect(
        Object.isFrozen(result.partialObservation?.effects?.resources),
      ).toBe(true)
      const handoff = await run.finished.catch((error: unknown) => error)
      if (!(handoff instanceof ToolObservationHandoffError))
        throw new Error('应移交本次证据')
      expect(handoff.result).toBe(result)
      expect(await executor.read(f.query)).toMatchObject({
        status: 'dispatched',
      })
      expect(f.ledger.retainObservation).toHaveBeenCalledTimes(1)
      expect(f.adapter).toHaveBeenCalledTimes(1)
    },
  )

  test('消费者提前 return 后，未提交的效果仍随原退出句柄交付', async () => {
    const f = fixture()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockReturnValue(leave.promise)
    f.ledger.retainObservation.mockRejectedValue(new Error('存储不可用'))
    const run = f.create().execute(f.request)
    const iterator = run.events[Symbol.asyncIterator]()
    await iterator.next()
    await iterator.next()
    expect((await iterator.next()).value).toMatchObject({
      type: 'snapshot',
      snapshot: { status: 'dispatched' },
    })
    await iterator.return?.()
    leave.resolve({ ...output, value: '错误类型' })
    const handoff = await run.finished.catch((error: unknown) => error)
    expect(handoff).toBeInstanceOf(ToolObservationHandoffError)
    expect(handoff).toMatchObject({
      result: {
        invocationId: f.request.invocationId,
        partialObservation: { effects: output.effects },
      },
    })
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('超时流关闭后，晚到的部分效果按原未知版本保存', async () => {
    const f = fixture()
    const entered = Promise.withResolvers<void>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async () => {
      entered.resolve()
      return leave.promise
    })
    const observer = mock(() => {})
    const run = f.create({ onSettled: observer }).execute(f.request)
    const result = collect(run)
    await entered.promise
    f.advance(165)
    expect((await result).result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'indeterminate' },
    })
    leave.resolve({ ...output, value: '错误类型' })
    await run.finished
    expect(f.retained.get(f.request.invocationId)).toMatchObject({
      snapshot: {
        status: 'indeterminate',
        invocationId: f.request.invocationId,
      },
      observation: { observedStatus: 'succeeded', effects: output.effects },
    })
    expect(observer).toHaveBeenCalledTimes(1)
    expect(f.ledger.settle).toHaveBeenCalledTimes(1)
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test.each(['throw', 'reject'] as const)(
    '观察者 %s 不会改写结果或重做副作用',
    async (kind) => {
      const f = fixture()
      const observer = mock(() => {
        if (kind === 'throw') throw new Error('观察失败')
        return Promise.reject(new Error('观察失败'))
      })
      const run = f.create({ onSettled: observer }).execute(f.request)
      const { result } = await collect(run)
      await run.finished
      expect(result).toMatchObject({
        status: 'recorded',
        snapshot: { status: 'succeeded', output },
      })
      expect(observer).toHaveBeenCalledTimes(1)
      expect(observer).toHaveBeenCalledWith(result)
      expect(f.adapter).toHaveBeenCalledTimes(1)
      expect(f.ledger.settle).toHaveBeenCalledTimes(1)
    },
  )

  test('提前 return 取消原调用和待读取，原适配器未退出时保留本地占用', async () => {
    const f = fixture()
    const started = Promise.withResolvers<AbortSignal>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async (_, signal) => {
      started.resolve(signal)
      return leave.promise
    })
    const executor = f.create()
    const run = executor.execute(f.request)
    const iterator = run.events[Symbol.asyncIterator]()
    expect(() => run.events[Symbol.asyncIterator]()).toThrow('只允许一个消费者')
    await iterator.next()
    await iterator.next()
    await iterator.next()
    const read = iterator.next()
    const signal = await started.promise
    expect((await iterator.return?.())?.done).toBe(true)
    expect((await read).done).toBe(true)
    expect(signal.aborted).toBe(true)
    expect(f.invocation.signal.aborted).toBe(false)
    expect(f.execution.signal.aborted).toBe(false)
    expect(() => executor.execute(f.request)).toThrow('工具调用身份已存在')
    expect(f.ledger.settle).not.toHaveBeenCalled()
    leave.resolve(output)
    await run.finished
    expect(await executor.read(f.query)).toMatchObject({
      status: 'succeeded',
      output,
    })
    expect(f.scheduled.size).toBe(0)
  })

  test('清理违约只拒绝 finished，已提交的结算仍可消费', async () => {
    const f = fixture()
    f.scheduleDeadline.mockImplementation(() => async () => {
      throw new Error('释放失败')
    })
    const run = f.create().execute(f.request)
    const { result } = await collect(run)
    expect(result).toMatchObject({
      status: 'recorded',
      snapshot: { status: 'succeeded' },
    })
    await expect(run.finished).rejects.toThrow('释放未确认')
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })

  test('独立只读入口检查原访问权限，取消查询不取消真实工具', async () => {
    const f = fixture()
    const started = Promise.withResolvers<AbortSignal>()
    const leave = Promise.withResolvers<ToolOutput>()
    f.adapter.mockImplementation(async (_, signal) => {
      started.resolve(signal)
      return leave.promise
    })
    const read = f.ledger.read.getMockImplementation()
    const waiting = Promise.withResolvers<void>()
    const queried = Promise.withResolvers<void>()
    const cancelled = new AbortController()
    f.ledger.read.mockImplementation(async (input) => {
      if (input.signal === cancelled.signal) {
        queried.resolve()
        await waiting.promise
      }
      return (await read?.(input)) ?? null
    })
    const executor = f.create()
    const run = executor.execute(f.request)
    const signal = await started.promise
    await expect(
      executor.read({
        ...f.query,
        caller: {
          ...f.query.caller,
          principal: { ...principal, subjectId: 'other' },
        },
      }),
    ).rejects.toThrow('没有读取权限')
    const pending = executor.read({ ...f.query, signal: cancelled.signal })
    await queried.promise
    cancelled.abort()
    waiting.resolve()
    await expect(pending).rejects.toThrow('读取已取消')
    expect(signal.aborted).toBe(false)
    expect(
      await executor.read({ ...f.query, invocationId: 'missing' }),
    ).toBeNull()
    leave.resolve(output)
    await run.finished
    expect(f.adapter).toHaveBeenCalledTimes(1)
  })
})
