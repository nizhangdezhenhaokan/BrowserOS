import { describe, expect, mock, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistedTurnAdmission,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnStartParams } from '@browseros/harness-protocol/app/turn'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  type AdmissionPlan,
  type AdmissionPlanResolver,
  type AdmissionResolver,
  createAdmissionResolver,
} from '../../src/access/admission-resolver'
import { createCallerAccess } from '../../src/access/caller-access'
import { createDriverRegistry } from '../../src/drivers/driver-registry'
import { TOOL_TASK_CAPABILITIES } from '../../src/drivers/tool-task-driver'
import { projectEvent } from '../../src/events/project-event'
import {
  captureToolTask,
  type ToolTaskStart,
} from '../../src/runtime/tool-task'
import {
  createTurnAdmission,
  findRootBrowserTurnAdmission,
  findRootToolTaskAdmission,
  type TurnAdmissionDependencies,
} from '../../src/runtime/turn-admission'

/** 仅为本地替身物化泛型只读事件，不放宽生产端口。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T
type Mutable<T> = T extends readonly (infer I)[]
  ? Mutable<I>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T

/** 可信身份及原请求独立创建，连接只作来源，不提供取消控制器。 */
function caller(): CallerContext {
  return {
    type: 'connection',
    hostEpoch: 'host-1',
    session: {
      profileId: 'profile-1',
      subjectId: 'subject-1',
      connectionId: 'connection-1',
    },
  }
}
function params(): TurnStartParams {
  return {
    threadId: 'thread-1',
    clientRequestId: 'request-1',
    input: [{ type: 'text', text: ' 输入 😀 ' }],
  }
}
function thread(): ThreadSnapshot {
  return {
    thread: {
      profileId: 'profile-1',
      threadId: 'thread-1',
      agentDefinitionId: 'agent-1',
      driver: 'native-loop',
      title: '',
      archived: false,
      origin: { type: 'root' },
      createdAt: 100,
      updatedAt: 100,
    },
    activeTurnId: null,
    throughSeq: 1,
  }
}

/** 只提供固定引用，不构造模型 SDK、预算账本或资源租约。 */
function plan(): Mutable<AdmissionPlan> {
  return {
    configuration: {
      revision: 'config-v1',
      profileId: 'profile-1',
      agent: { agentDefinitionId: 'agent-1', revision: 'agent-v1' },
      driver: {
        kind: 'native-loop',
        capabilities: {
          interrupt: true,
          resume: false,
          steer: false,
          approvalBridge: false,
          contextInspection: 'full',
        },
        model: {
          providerId: 'provider-1',
          providerRevision: 'provider-v1',
          modelId: 'model-1',
        },
      },
    },
    authorization: {
      scopeId: 'execution-scope',
      policyRevision: 'execution-policy',
      readOnly: true,
    },
    budget: {
      accountId: 'account-1',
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
    resources: { scopeId: 'resource-scope', workspace: null, references: [] },
    deadlineAt: null,
    parent: null,
  }
}

/** 未消费的端口立即失败，不让测试替身掩盖越界行为。 */
async function unused(): Promise<never> {
  throw new Error('不应消费此端口')
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

type Mode =
  | 'committed'
  | 'failed'
  | 'indeterminate'
  | 'reject-before'
  | 'reject-after'
  | 'wrong-confirmation'
type Step = 'append' | 'turn' | 'item' | 'admission' | 'save' | 'checkpoint'

/**
 * 串行写事务替身只验证 Core 的控制流程；唯一键/CAS/失败毒化是模拟，不证明真实 SQLite。
 * 全部变更先暂存，回调或任一写入失败均丢弃；只有明确模拟提交才更新权威状态。
 */
function storage() {
  const first = HarnessLifecycleEventSchema.parse({
    schemaVersion: 1,
    eventId: 'event-1',
    profileId: 'profile-1',
    threadId: 'thread-1',
    seq: 1,
    occurredAt: '2026-11-14T00:00:00.000Z',
    type: 'thread/created',
    payload: { thread: thread().thread },
  })
  const initial = projectEvent(null, first)
  const state: {
    snapshot: ReadonlyData<ThreadSnapshot> | null
    events: HarnessLifecycleEvent[]
    checkpoint: ThreadProjectionCheckpoint | null
    admissions: PersistedTurnAdmission[]
    turns: ThreadProjectionCheckpoint['turns'][number][]
    items: ThreadProjectionCheckpoint['items'][number][]
  } = {
    snapshot: initial.snapshot,
    events: [first],
    checkpoint: initial,
    admissions: [],
    turns: [],
    items: [],
  }
  const control = {
    mode: 'committed' as Mode,
    commitUnknown: false,
    version: 1,
    faultAt: null as Step | null,
    fault: new Error('测试存储失败'),
    pageSize: 1,
    repeatWork: false,
    repeatFactory: false,
    beforeWrite: undefined as (() => void) | undefined,
    beforeCommit: undefined as (() => void) | undefined,
    mutatePosition: undefined as
      | ((data: Record<string, unknown>) => void)
      | undefined,
    mutateEvent: undefined as
      | ((event: HarnessLifecycleEvent) => unknown)
      | undefined,
    mutatePage: undefined as
      | ((page: Record<string, unknown>) => void)
      | undefined,
  }
  const calls = {
    read: 0,
    write: 0,
    work: 0,
    pages: [] as unknown[],
    steps: [] as Step[],
    scopes: [] as PersistenceScope[],
    options: [] as (PersistenceOperationOptions | undefined)[],
  }
  function view(data: typeof state): PersistenceReadView {
    return {
      projectorVersion: control.version,
      threads: { read: async () => data.snapshot, list: unused },
      turns: { read: unused },
      items: { read: unused, history: unused },
      admissions: {
        find: async (threadId, requestId) =>
          data.admissions.find(
            (a) =>
              a.request.threadId === threadId &&
              a.request.clientRequestId === requestId,
          ) ?? null,
      },
      // 本用例不访问私有模型记录。
      modelAttempts: { read: unused, history: unused, remainingBudget: unused },
      contextCompactions: { read: unused, list: unused },
      toolInvocations: { read: unused, evidence: unused },
      toolApprovals: { read: unused },
      checkpoints: { latest: async () => data.checkpoint },
      events: {
        read: async (request) => {
          calls.pages.push(structuredClone(request))
          const throughSeq = request.throughSeq ?? data.events.length
          const events = data.events
            .filter((e) => e.seq > request.afterSeq && e.seq <= throughSeq)
            .slice(0, control.pageSize)
          const last = events.at(-1)?.seq ?? request.afterSeq
          const page = {
            profileId: 'profile-1',
            threadId: 'thread-1',
            afterSeq: request.afterSeq,
            throughSeq,
            events,
            nextAfterSeq: last < throughSeq ? last : null,
          }
          control.mutatePage?.(page)
          return page
        },
      },
    }
  }
  function step(value: Step) {
    calls.steps.push(value)
    if (control.faultAt === value) throw control.fault
  }
  // 锁只属于测试替身，生产互斥须由真实事务/唯一约束承担。
  let tail = Promise.resolve()
  const port: HarnessPersistence = {
    read: async (scope, work, options) => {
      calls.read++
      calls.scopes.push(scope)
      calls.options.push(options)
      return work(view(structuredClone(state)))
    },
    write: async (scope, work, options) => {
      calls.write++
      calls.scopes.push(scope)
      calls.options.push(options)
      const previous = tail
      const release = deferred()
      tail = release.promise
      await previous
      try {
        if (control.mode === 'reject-before') throw control.fault
        control.beforeWrite?.()
        const staged = structuredClone(state)
        const base = view(staged)
        const transaction: PersistenceTransaction = {
          ...base,
          events: {
            ...base.events,
            append: async (threadId, expected, create) => {
              step('append')
              if (expected !== staged.events.at(-1)?.seq)
                throw new Error('日志 CAS 冲突')
              const position = {
                schemaVersion: 1 as const,
                eventId: `event-${expected + 1}`,
                profileId: scope.principal.profileId,
                threadId,
                seq: expected + 1,
                occurredAt: '2026-11-14T00:00:00.000Z',
              }
              control.mutatePosition?.(position)
              const event = create(position)
              if (control.repeatFactory) create(position)
              staged.events.push(HarnessLifecycleEventSchema.parse(event))
              return structuredClone(
                control.mutateEvent?.(event as HarnessLifecycleEvent) ?? event,
              ) as ReadonlyData<typeof event>
            },
          },
          threads: {
            ...base.threads,
            insert: unused,
            save: async (snapshot, expected) => {
              step('save')
              if (staged.snapshot?.throughSeq !== expected)
                throw new Error('投影 CAS 冲突')
              staged.snapshot = structuredClone(snapshot)
            },
          },
          turns: {
            ...base.turns,
            save: unused,
            insert: async (turn) => {
              step('turn')
              if (staged.turns.some((t) => t.turnId === turn.turnId))
                throw new Error('Turn 唯一键冲突')
              staged.turns.push(structuredClone(turn))
            },
          },
          items: {
            ...base.items,
            save: unused,
            insert: async (item) => {
              step('item')
              staged.items.push(structuredClone(item))
            },
          },
          admissions: {
            ...base.admissions,
            insert: async (admission) => {
              step('admission')
              if (
                staged.admissions.some(
                  (a) =>
                    a.request.clientRequestId ===
                    admission.request.clientRequestId,
                )
              )
                throw new Error('接纳唯一键冲突')
              staged.admissions.push(structuredClone(admission))
            },
          },
          // 本用例不访问私有模型记录。
          modelAttempts: {
            read: unused,
            history: unused,
            remainingBudget: unused,
            admit: unused,
            settle: unused,
          },
          contextCompactions: { read: unused, list: unused, insert: unused },
          toolInvocations: {
            read: unused,
            evidence: unused,
            admit: unused,
            advance: unused,
            claim: unused,
            withinDispatchBudget: unused,
            retain: unused,
          },
          toolApprovals: {
            read: unused,
            insert: unused,
            decide: unused,
            close: unused,
          },
          checkpoints: {
            ...base.checkpoints,
            insert: async (value) => {
              step('checkpoint')
              staged.checkpoint = structuredClone(value)
            },
          },
        }
        let decision: Awaited<ReturnType<typeof work>>
        try {
          calls.work++
          decision = await work(transaction)
          if (control.repeatWork) {
            calls.work++
            await work(transaction)
          }
        } catch (cause) {
          return { status: 'failed', cause }
        }
        if (decision.action === 'rollback')
          return { status: 'rolled-back', value: decision.value, events: [] }
        control.beforeCommit?.()
        if (control.mode === 'failed')
          return { status: 'failed', cause: control.fault }
        if (control.mode === 'wrong-confirmation')
          return { status: 'rolled-back', value: decision.value, events: [] }
        if (control.mode === 'committed' || control.commitUnknown)
          Object.assign(state, staged)
        if (control.mode === 'reject-after') throw control.fault
        if (control.mode === 'indeterminate')
          return { status: 'indeterminate', cause: control.fault }
        return {
          status: 'committed',
          value: decision.value,
          events: staged.events.slice(1),
        }
      } finally {
        release.resolve()
      }
    },
  }
  return { state, control, calls, port }
}

/** 实际 AdmissionResolver + 显式测试授权，只对故障注入替换窄端口。 */
function harness() {
  const db = storage()
  const selected = plan()
  const denied = { value: false }
  const authorize = mock(async () =>
    denied.value
      ? { allowed: false as const }
      : {
          allowed: true as const,
          authorization: {
            scopeId: 'storage-scope',
            policyRevision: 'storage-policy',
          },
        },
  )
  const access = createCallerAccess('host-1', authorize)
  const resolvePlan = mock<AdmissionPlanResolver>(async () => ({
    ok: true,
    value: selected,
  }))
  const now = mock(() => 1000)
  const resolver = createAdmissionResolver(access, now, resolvePlan)
  let id = 0
  const nextTurnId = mock(() => `turn-${++id}`)
  const nextInstanceId = mock(() => `instance-${id}`)
  const nextItemId = mock(() => `item-${id}`)
  const execute = mock((): never => {
    throw new Error('接纳不能启动 Driver')
  })
  const interrupt = mock(unused)
  const driverRegistry = createDriverRegistry([
    {
      kind: 'native-loop',
      capabilities: selected.configuration.driver.capabilities,
      execute,
      interrupt,
    },
  ])
  const dependencies: TurnAdmissionDependencies = {
    hostEpoch: 'host-1',
    callerAccess: access,
    admissionResolver: resolver,
    persistence: db.port,
    clock: { now },
    ids: { nextTurnId, nextAgentInstanceId: nextInstanceId, nextItemId },
    driverRegistry,
  }
  const owner = new AbortController()
  return {
    ...db,
    dependencies,
    selected,
    denied,
    authorize,
    resolvePlan,
    now,
    nextTurnId,
    nextInstanceId,
    nextItemId,
    execute,
    interrupt,
    owner,
    service: () => createTurnAdmission(dependencies),
    admit: (input = params()) =>
      createTurnAdmission(dependencies).admit(caller(), input, owner.signal),
  }
}

/** 用合法事实构造已结束或 cancelling 的前态，不绕过公共 projector。 */
function advance(h: ReturnType<typeof harness>, terminal = true) {
  let checkpoint = h.state.checkpoint
  const turn = checkpoint?.turns.at(-1)
  if (checkpoint === null || turn === undefined) throw new Error('缺少测试前态')
  const states = terminal
    ? (['running', 'completed'] as const)
    : (['cancelling'] as const)
  for (const status of states) {
    const seq = (checkpoint?.snapshot.throughSeq ?? 0) + 1
    const event = HarnessLifecycleEventSchema.parse({
      schemaVersion: 1,
      eventId: `event-${seq}`,
      profileId: 'profile-1',
      threadId: 'thread-1',
      turnId: turn.turnId,
      seq,
      occurredAt: '2026-11-14T00:00:00.000Z',
      type:
        status === 'running'
          ? 'turn/started'
          : status === 'completed'
            ? 'turn/settled'
            : 'turn/status_changed',
      payload: {
        turn: {
          ...turn,
          status,
          startedAt: status === 'cancelling' ? null : 1001,
          completedAt: status === 'completed' ? 1002 : null,
        },
      },
    })
    checkpoint = projectEvent(checkpoint, event)
    h.state.events.push(event)
  }
  h.state.checkpoint = checkpoint
  h.state.snapshot = checkpoint.snapshot
  h.state.turns = [...checkpoint.turns]
}

describe('root Turn 同事务接纳', () => {
  test('原请求、created 事实、用户 Item、活跃槽位与完整检查点一起提交', async () => {
    const h = harness()
    const result = await h.admit({ ...params(), budget: { maxSteps: 0 } })
    expect(result.status).toBe('accepted')
    if (result.status !== 'accepted') throw new Error('应接纳')
    expect(result.admission.receipt).toEqual({
      threadId: 'thread-1',
      turnId: 'turn-1',
      status: 'created',
      acceptedSeq: 2,
    })
    expect(h.state.snapshot).toMatchObject({
      throughSeq: 3,
      activeTurnId: 'turn-1',
    })
    expect(h.state.turns[0]).toMatchObject({
      acceptedSeq: 2,
      status: 'created',
    })
    expect(h.state.items[0]).toMatchObject({
      createdSeq: 3,
      lastSeq: 3,
      payload: { type: 'user_message', content: params().input },
    })
    expect(h.state.admissions[0]).toEqual(result.admission)
    expect(result.context.budget.limits.maxSteps).toBe(0)
    expect(result.context.authorization.readOnly).toBe(true)
    expect(h.calls.scopes.every((s) => s.access === 'write')).toBe(true)
    expect(result.context.signal).toBe(h.owner.signal)
    expect(Object.keys(result.admission.context).sort()).toEqual([
      'authorization',
      'budget',
      'deadlineAt',
      'execution',
      'hostEpoch',
      'lineage',
      'principal',
    ])
    expect(h.calls.steps).toEqual([
      'append',
      'append',
      'turn',
      'item',
      'admission',
      'save',
      'checkpoint',
    ])
    expect(h.calls.write).toBe(1)
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.interrupt).not.toHaveBeenCalled()
  })
  test('确认前不向调用方返回上下文，提交后取消仍返回已接纳事实', async () => {
    const h = harness()
    h.control.beforeCommit = () => {
      expect(h.state.admissions).toHaveLength(0)
      h.owner.abort('晚到取消')
    }
    const result = await h.admit()
    expect(result.status).toBe('accepted')
    expect(h.state.admissions).toHaveLength(1)
    if (result.status === 'accepted')
      expect(result.context.signal.aborted).toBe(true)
    expect(h.execute).not.toHaveBeenCalled()
  })
  test('ACP 使用独立配置，不嵌套本地模型', async () => {
    const h = harness()
    const capabilities = h.selected.configuration.driver.capabilities
    h.selected.configuration.driver = {
      kind: 'acp',
      capabilities,
      acp: { agentId: 'external-agent', revision: 'acp-v1' },
    }
    const snapshot = thread()
    snapshot.thread.driver = 'acp'
    h.state.snapshot = snapshot
    h.state.checkpoint = { projectorVersion: 1, snapshot, turns: [], items: [] }
    const service = createTurnAdmission({
      ...h.dependencies,
      driverRegistry: createDriverRegistry([
        {
          kind: 'acp',
          capabilities,
          execute: h.execute,
          interrupt: h.interrupt,
        },
      ]),
    })
    const result = await service.admit(caller(), params(), h.owner.signal)
    expect(result.status).toBe('accepted')
    if (result.status === 'accepted')
      expect(result.admission.configuration.driver).toHaveProperty('acp')
  })
  test('捕获请求和配置副本，冻结结果但不冻结 signal 或原请求', async () => {
    const h = harness()
    const input = params()
    const gate = deferred()
    const entered = deferred()
    h.resolvePlan.mockImplementation(async () => {
      entered.resolve()
      await gate.promise
      return { ok: true, value: h.selected }
    })
    const run = h.admit(input)
    await entered.promise
    const firstInput = input.input[0]
    if (firstInput === undefined) throw new Error('缺少测试输入')
    firstInput.text = '改写外部对象'
    gate.resolve()
    const result = await run
    h.selected.configuration.revision = 'changed'
    expect(result.status).toBe('accepted')
    if (result.status !== 'accepted') throw new Error('应接纳')
    expect(result.admission.request.input).toEqual(params().input)
    expect(result.admission.configuration.revision).toBe('config-v1')
    expect(Object.isFrozen(result.admission.context.budget.limits)).toBe(true)
    expect(Object.isFrozen(input)).toBe(false)
    expect(Object.isFrozen(h.owner.signal)).toBe(false)
  })
})

describe('原幂等键先于最新状态和配置', () => {
  test.each([false, true])(
    '活跃/终态重试原 created 凭据，terminal=%s',
    async (terminal) => {
      const h = harness()
      const first = await h.admit()
      if (first.status !== 'accepted') throw new Error('缺少原接纳')
      if (terminal) advance(h)
      h.resolvePlan.mockImplementation(unused)
      const result = await h.admit()
      expect(result).toEqual({
        status: 'replayed',
        receipt: first.admission.receipt,
      })
      expect(result).not.toHaveProperty('context')
      expect(h.calls.write).toBe(1)
      expect(h.nextTurnId).toHaveBeenCalledTimes(1)
      expect(h.resolvePlan).toHaveBeenCalledTimes(1)
    },
  )
  test.each([
    { input: [{ type: 'text', text: '输入 😀' }] },
    { budget: {} },
    { budget: { maxSteps: 1 } },
    {
      input: [
        { type: 'text', text: ' 输入 😀 ' },
        { type: 'text', text: '第二段' },
      ],
    },
  ])('完整输入或预算差异返回 REQUEST_ID_CONFLICT：%j', async (change) => {
    const h = harness()
    await h.admit()
    const result = await h.admit({ ...params(), ...change } as TurnStartParams)
    expect(result).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'REQUEST_ID_CONFLICT' } },
    })
    expect(h.calls.write).toBe(1)
  })
  test('属性顺序不影响已解析请求；输入顺序与原始空格保留', async () => {
    const h = harness()
    await h.admit({ ...params(), budget: { maxSteps: 2, maxToolCalls: 1 } })
    expect(
      (await h.admit({ ...params(), budget: { maxToolCalls: 1, maxSteps: 2 } }))
        .status,
    ).toBe('replayed')
  })
  test('重连、同 Profile 另一获准主体及旧 Host 记录可重放，不恢复旧 owner', async () => {
    const h = harness()
    await h.admit()
    const historical = h.state.admissions[0] as Mutable<PersistedTurnAdmission>
    historical.context.hostEpoch = 'old-host'
    historical.context.principal.subjectId = 'old-subject'
    const input: CallerContext = {
      type: 'connection',
      hostEpoch: 'host-1',
      session: {
        profileId: 'profile-1',
        subjectId: 'new-subject',
        connectionId: 'reconnected',
      },
    }
    const result = await h.service().admit(input, params(), h.owner.signal)
    expect(result.status).toBe('replayed')
    expect(result).not.toHaveProperty('context')
  })
  test('重放仍须当前方法授权', async () => {
    const h = harness()
    await h.admit()
    h.denied.value = true
    expect(await h.admit()).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
    expect(h.calls.read).toBe(1)
  })
  test('缺少当前 Driver 不影响原凭据重放', async () => {
    const h = harness()
    await h.admit()
    const result = await createTurnAdmission({
      ...h.dependencies,
      driverRegistry: createDriverRegistry([]),
    }).admit(caller(), params(), h.owner.signal)
    expect(result.status).toBe('replayed')
  })
  test.each(['profile', 'turn', 'request', 'sequence'] as const)(
    '拒绝损坏的原接纳关联：%s',
    async (kind) => {
      const h = harness()
      await h.admit()
      const data = h.state.admissions[0] as Mutable<PersistedTurnAdmission>
      if (kind === 'profile') data.context.principal.profileId = 'other'
      if (kind === 'turn') data.context.execution.turnId = 'other'
      if (kind === 'request') data.request.clientRequestId = 'other'
      if (kind === 'sequence') data.receipt.acceptedSeq = 1
      if (kind === 'request') {
        // 让替身模拟错误键命中，不能仅靠正常 find 过滤掩盖消费处校验。
        h.dependencies = {
          ...h.dependencies,
          persistence: {
            ...h.port,
            read: async (_scope, work) =>
              work({
                projectorVersion: 1,
                admissions: { find: async () => data },
                threads: { read: unused, list: unused },
                turns: { read: unused },
                items: { read: unused, history: unused },
                events: { read: unused },
                // 本用例不访问私有模型记录。
                modelAttempts: {
                  read: unused,
                  history: unused,
                  remainingBudget: unused,
                },
                contextCompactions: { read: unused, list: unused },
                toolInvocations: { read: unused, evidence: unused },
                toolApprovals: { read: unused },
                checkpoints: { latest: unused },
              }),
          },
        }
      }
      await expect(
        createTurnAdmission(h.dependencies).admit(
          caller(),
          params(),
          h.owner.signal,
        ),
      ).rejects.toThrow()
    },
  )
})

describe('事务内重新核对，不重用准备前的空槽判断', () => {
  test('同幂等键并发仅一轮新接纳，另一轮重放', async () => {
    const h = harness()
    const gate = deferred()
    const entered = deferred()
    let prepared = 0
    h.resolvePlan.mockImplementation(async () => {
      if (++prepared === 2) entered.resolve()
      await gate.promise
      return { ok: true, value: h.selected }
    })
    const first = h.admit()
    const second = h.admit()
    await entered.promise
    gate.resolve()
    const results = await Promise.all([first, second])
    expect(results.map((r) => r.status).sort()).toEqual([
      'accepted',
      'replayed',
    ])
    expect(h.state.admissions).toHaveLength(1)
    expect(h.state.turns).toHaveLength(1)
    expect(h.state.events).toHaveLength(3)
  })
  test('不同幂等键并发只能有一个占槽，不取消/替换现有 Turn', async () => {
    const h = harness()
    const gate = deferred()
    const entered = deferred()
    let prepared = 0
    h.resolvePlan.mockImplementation(async () => {
      if (++prepared === 2) entered.resolve()
      await gate.promise
      return { ok: true, value: h.selected }
    })
    const first = h.admit()
    const second = h.admit({ ...params(), clientRequestId: 'request-2' })
    await entered.promise
    gate.resolve()
    const results = await Promise.all([first, second])
    expect(results.map((r) => r.status).sort()).toEqual([
      'accepted',
      'rejected',
    ])
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      error: { data: { code: 'TURN_ALREADY_ACTIVE' } },
    })
    expect(h.state.admissions).toHaveLength(1)
    expect(h.interrupt).not.toHaveBeenCalled()
  })
  test.each([false, true])(
    'cancelling 继续占槽，write 内变化=%s',
    async (duringWrite) => {
      const h = harness()
      await h.admit()
      if (duringWrite) {
        advance(h)
        h.control.beforeWrite = () => {
          h.state.snapshot = {
            ...thread(),
            activeTurnId: 'other-cancelling',
          }
        }
      } else advance(h, false)
      const result = await h.admit({
        ...params(),
        clientRequestId: 'request-2',
      })
      expect(result).toMatchObject({
        status: 'rejected',
        error: { data: { code: 'TURN_ALREADY_ACTIVE' } },
      })
      expect(h.state.admissions).toHaveLength(1)
    },
  )
  test('准备后 Thread 即使仍为空槽，水位/元数据改变也显式拒绝旧准备', async () => {
    const h = harness()
    h.control.beforeWrite = () => {
      h.state.snapshot = {
        ...thread(),
        thread: { ...thread().thread, title: 'changed' },
      }
    }
    expect(await h.admit()).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'STALE_RESOURCE' } },
    })
    expect(h.calls.steps).toEqual([])
    expect(h.calls.write).toBe(1)
  })
  test.each([false, true])(
    'Thread 缺失不会创建或修复，事务内=%s',
    async (duringWrite) => {
      const h = harness()
      if (duringWrite)
        h.control.beforeWrite = () => {
          h.state.snapshot = null
        }
      else h.state.snapshot = null
      expect(await h.admit()).toMatchObject({
        status: 'rejected',
        error: { data: { code: 'STALE_RESOURCE' } },
      })
      expect(h.calls.steps).toEqual([])
    },
  )
})

describe('固定检查点后缀与全流水位', () => {
  test.each(['none', 'old', 'head'] as const)(
    '检查点 %s：回放固定窗口再接纳新一轮',
    async (kind) => {
      const h = harness()
      const old = h.state.checkpoint
      await h.admit()
      advance(h)
      const through = h.state.snapshot?.throughSeq
      if (through === undefined) throw new Error('缺少测试快照')
      if (kind === 'none') h.state.checkpoint = null
      if (kind === 'old') h.state.checkpoint = old
      const result = await h.admit({
        ...params(),
        clientRequestId: 'request-2',
      })
      expect(result.status).toBe('accepted')
      expect(h.state.snapshot?.throughSeq).toBe(through + 2)
      expect(h.state.items).toHaveLength(2)
      expect(h.state.turns).toHaveLength(2)
      expect(
        h.calls.pages.every(
          (p) => (p as { throughSeq: number }).throughSeq === through,
        ),
      ).toBe(true)
    },
  )
  test.each([
    'gap',
    'upper',
    'profile',
    'empty',
    'cursor',
    'duplicate-id',
    'missing-tail',
  ] as const)('坏后缀 %s 导致确认回滚', async (kind) => {
    const h = harness()
    await h.admit()
    advance(h)
    h.state.checkpoint = null
    h.control.pageSize = 2
    h.control.mutatePage = (page) => {
      const events = page.events as HarnessLifecycleEvent[]
      if (kind === 'gap') events.shift()
      if (kind === 'upper') page.throughSeq = 99
      if (kind === 'profile') page.profileId = 'other'
      if (kind === 'empty') {
        page.events = []
        page.nextAfterSeq = null
      }
      if (kind === 'cursor') page.nextAfterSeq = 0
      if (kind === 'duplicate-id')
        for (const event of events) event.eventId = 'same'
      if (kind === 'missing-tail') page.nextAfterSeq = null
    }
    await expect(
      h.admit({ ...params(), clientRequestId: 'request-2' }),
    ).rejects.toThrow()
    expect(h.state.admissions).toHaveLength(1)
    expect(h.state.events).toHaveLength(5)
  })
  test.each(['version', 'scope', 'boundary', 'turns'] as const)(
    '坏检查点 %s 不被静默使用',
    async (kind) => {
      const h = harness()
      if (h.state.checkpoint === null) throw new Error('缺少测试检查点')
      const checkpoint = structuredClone(
        h.state.checkpoint,
      ) as Mutable<ThreadProjectionCheckpoint>
      if (kind === 'version') checkpoint.projectorVersion = 2
      if (kind === 'scope') checkpoint.snapshot.thread.profileId = 'other'
      if (kind === 'boundary') checkpoint.snapshot.throughSeq = 2
      if (kind === 'turns') checkpoint.snapshot.activeTurnId = 'missing'
      h.state.checkpoint = checkpoint
      await expect(h.admit()).rejects.toThrow()
      expect(h.state.admissions).toHaveLength(0)
    },
  )
})

describe('失败、取消与提交未知', () => {
  test.each([
    'append',
    'turn',
    'item',
    'admission',
    'save',
    'checkpoint',
  ] as const)('写入点 %s 失败不提交部分接纳', async (step) => {
    const h = harness()
    h.control.faultAt = step
    await expect(h.admit()).rejects.toBe(h.control.fault)
    expect(h.state.events).toHaveLength(1)
    expect(h.state.admissions).toHaveLength(0)
    expect(h.calls.write).toBe(1)
    expect(h.execute).not.toHaveBeenCalled()
  })
  test('第二条事实写入失败也回滚此前暂存的 turn/created', async () => {
    const h = harness()
    h.control.mutatePosition = (position) => {
      if (position.seq === 3) throw h.control.fault
    }
    await expect(h.admit()).rejects.toBe(h.control.fault)
    expect(h.state.events).toHaveLength(1)
    expect(h.state.admissions).toHaveLength(0)
  })
  test('回放中取消在页边界停止，确认回滚前不追加新事实', async () => {
    const h = harness()
    await h.admit()
    advance(h)
    h.state.checkpoint = null
    h.control.mutatePage = () => h.owner.abort(new Error('回放取消'))
    await expect(
      h.admit({ ...params(), clientRequestId: 'request-2' }),
    ).rejects.toThrow('回放取消')
    expect(h.calls.pages).toHaveLength(1)
    expect(h.state.admissions).toHaveLength(1)
    expect(h.state.events).toHaveLength(5)
  })
  test('confirmed failed 直接抛出原 cause，不当成提交未知', async () => {
    const h = harness()
    h.control.mode = 'failed'
    await expect(h.admit()).rejects.toBe(h.control.fault)
    expect(h.state.events).toHaveLength(1)
  })
  test.each(['indeterminate', 'reject-before', 'reject-after'] as const)(
    '提交 %s 保留核对键和拟分配身份，禁止重新执行',
    async (mode) => {
      const h = harness()
      h.control.mode = mode
      h.control.commitUnknown = mode !== 'reject-before'
      const result = await h.admit()
      expect(result).toMatchObject({
        status: 'unconfirmed',
        pending: {
          hostEpoch: 'host-1',
          principal: { profileId: 'profile-1', subjectId: 'subject-1' },
          request: params(),
          proposedExecution: {
            threadId: 'thread-1',
            turnId: 'turn-1',
            agentInstanceId: 'instance-1',
          },
        },
        error: { data: { code: 'RESULT_INDETERMINATE', retryable: false } },
      })
      expect(result).not.toHaveProperty('context')
      expect(result).not.toHaveProperty('admission')
      expect(h.calls.write).toBe(1)
      expect(h.execute).not.toHaveBeenCalled()
      if (mode !== 'reject-before') {
        h.control.mode = 'committed'
        expect((await h.admit()).status).toBe('replayed')
        expect(h.nextTurnId).toHaveBeenCalledTimes(1)
      }
    },
  )
  test('事务前已取消不访问后端', async () => {
    const h = harness()
    h.owner.abort(new Error('取消'))
    await expect(h.admit()).rejects.toThrow('取消')
    expect(h.calls.read).toBe(0)
    expect(h.calls.write).toBe(0)
  })
  test('准备中取消等待准备退出，不写接纳', async () => {
    const h = harness()
    const entered = deferred()
    const gate = deferred()
    h.resolvePlan.mockImplementation(async () => {
      entered.resolve()
      await gate.promise
      return { ok: true, value: h.selected }
    })
    const run = h.admit()
    await entered.promise
    h.owner.abort(new Error('准备取消'))
    gate.resolve()
    await expect(run).rejects.toThrow('准备取消')
    expect(h.calls.write).toBe(0)
  })
  test('准备后取消由事务确认失败，不移交新上下文', async () => {
    const h = harness()
    h.control.beforeWrite = () => h.owner.abort(new Error('接纳取消'))
    await expect(h.admit()).rejects.toThrow('接纳取消')
    expect(h.state.events).toHaveLength(1)
  })
  test('准备期限不能延长，事务入场必须再次检查', async () => {
    const h = harness()
    h.selected.deadlineAt = 1100
    h.control.beforeWrite = () => {
      h.now.mockReturnValue(1100)
    }
    await expect(h.admit()).rejects.toThrow('期限已过')
    expect(h.state.events).toHaveLength(1)
  })
  test('存储伪造确认种类不能返回 accepted', async () => {
    const h = harness()
    h.control.mode = 'wrong-confirmation'
    expect(await h.admit()).toMatchObject({
      status: 'unconfirmed',
      pending: { proposedExecution: { turnId: 'turn-1' } },
    })
  })
  test.each(['work', 'factory'] as const)('禁止存储重跑 %s', async (kind) => {
    const h = harness()
    if (kind === 'work') h.control.repeatWork = true
    else h.control.repeatFactory = true
    await expect(h.admit()).rejects.toThrow('不能重跑')
    expect(h.state.events).toHaveLength(1)
  })
})

describe('异常确认与只读重放回归', () => {
  for (const kind of [
    'status-getter',
    'cause-getter',
    'value-getter',
    'extra',
    'unknown',
    'null',
    'wrong-kind',
  ] as const) {
    test(`写入已提交后的 ${kind} 保留原接纳定位，不运行 getter`, async () => {
      const h = harness(),
        write = h.port.write
      let getters = 0
      Object.assign(h.port, {
        write: (async (...args) => {
          const result = await write(...args)
          if (result.status !== 'committed') return result
          switch (kind) {
            case 'null':
              return null as never
            case 'unknown':
              return { ...result, status: 'future' } as never
            case 'extra':
              return { ...result, hiddenPermission: true }
            case 'wrong-kind':
              return {
                status: 'rolled-back',
                value: result.value,
                events: [],
              } as never
            case 'status-getter':
              return Object.defineProperty({}, 'status', {
                enumerable: true,
                get() {
                  getters++
                  throw new Error('status')
                },
              }) as typeof result
            case 'cause-getter':
              return Object.defineProperty({ status: 'failed' }, 'cause', {
                enumerable: true,
                get() {
                  getters++
                  throw new Error('cause')
                },
              }) as never
            case 'value-getter':
              return Object.defineProperty({ ...result }, 'value', {
                enumerable: true,
                get() {
                  getters++
                  throw new Error('value')
                },
              })
          }
        }) satisfies typeof write,
      })
      const outcome = await h.admit()
      expect(outcome).toMatchObject({
        status: 'unconfirmed',
        pending: { request: params(), proposedExecution: { turnId: 'turn-1' } },
      })
      expect(outcome).not.toHaveProperty('context')
      expect(getters).toBe(0)
      expect(h.state.turns[0]?.status).toBe('created')
      expect(h.calls.write).toBe(1)
    })
  }
  test('replay-only 对不存在的键不分配 ID、不准备配置、不写库', async () => {
    const h = harness()
    expect(
      await h
        .service()
        .admit(caller(), params(), h.owner.signal, 'replay-only'),
    ).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(h.authorize).toHaveBeenCalledTimes(1)
    expect(h.resolvePlan).not.toHaveBeenCalled()
    expect(h.nextTurnId).not.toHaveBeenCalled()
    expect(h.nextInstanceId).not.toHaveBeenCalled()
    expect(h.calls.write).toBe(0)
  })
  test('replay-only 只返回原凭据，语义输入改变仍拒绝冲突', async () => {
    const h = harness(),
      first = await h.admit()
    if (first.status !== 'accepted') throw new Error('缺少原接纳')
    const calls = h.calls.write
    expect(
      await h
        .service()
        .admit(caller(), params(), h.owner.signal, 'replay-only'),
    ).toEqual({ status: 'replayed', receipt: first.admission.receipt })
    expect(
      await h
        .service()
        .admit(
          caller(),
          { ...params(), input: [{ type: 'text', text: 'changed' }] },
          h.owner.signal,
          'replay-only',
        ),
    ).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'REQUEST_ID_CONFLICT' } },
    })
    expect(h.calls.write).toBe(calls)
    expect(h.nextTurnId).toHaveBeenCalledTimes(1)
  })
})

test('网页摘要只核对原 Host 和主体的完整请求，不为旧代比较指纹或重启接纳', async () => {
  const h = harness()
  const first = await h.admit()
  if (first.status !== 'accepted') throw new Error('缺少接纳测试前态')
  const browserGrantFingerprint = 'a'.repeat(64)
  const query = { ...params(), browserGrantFingerprint }
  const stored = { ...first.admission, browserGrantFingerprint }
  const find = mock(async () => stored)
  const view = { admissions: { find } }
  const { principal, hostEpoch } = first.context
  expect(
    await findRootBrowserTurnAdmission(view, first.context, query),
  ).toEqual({
    ok: true,
    value: stored,
  })
  expect(find).toHaveBeenCalledWith(query.threadId, query.clientRequestId)
  const altered = { ...query, browserGrantFingerprint: 'b'.repeat(64) }
  expect(
    await findRootBrowserTurnAdmission(
      view,
      { principal, hostEpoch: 'other' },
      altered,
    ),
  ).toMatchObject({ ok: false, error: { data: { code: 'STALE_RESOURCE' } } })
  expect(
    await findRootBrowserTurnAdmission(
      view,
      { hostEpoch, principal: { ...principal, subjectId: 'other' } },
      altered,
    ),
  ).toMatchObject({ ok: false, error: { data: { code: 'PERMISSION_DENIED' } } })
  expect(
    await findRootBrowserTurnAdmission(view, first.context, altered),
  ).toMatchObject({
    ok: false,
    error: { data: { code: 'REQUEST_ID_CONFLICT' } },
  })
  expect(h.calls.write).toBe(1)
  expect(h.nextTurnId).toHaveBeenCalledTimes(1)
})

test('根 ToolTask 凭据点查保留原完整输入、主体和注册版本边界', async () => {
  const h = harness()
  const first = await h.admit()
  if (first.status !== 'accepted') throw new Error('缺少接纳测试前态')
  const task: ToolTaskStart = {
    principal: first.context.principal,
    threadId: first.admission.request.threadId,
    clientRequestId: first.admission.request.clientRequestId,
    tool: {
      registrationId: 'read-tool',
      revision: '1',
      toolName: 'workspace_read_text',
    },
    arguments: { path: 'original.txt' },
    workspace: { namespace: 'workspace', resourceId: 'workspace-id' },
  }
  const captured = captureToolTask(task)
  const stored: PersistedTurnAdmission = {
    ...first.admission,
    request: captured.params,
    configuration: {
      ...first.admission.configuration,
      driver: { kind: 'tool-task', capabilities: TOOL_TASK_CAPABILITIES },
    },
    toolTaskFingerprint: captured.fingerprint,
  }
  const find = mock(async () => stored)
  const view = { admissions: { find } }
  expect(await findRootToolTaskAdmission(view, task)).toEqual({
    ok: true,
    value: first.admission.receipt,
  })
  expect(find).toHaveBeenCalledWith(task.threadId, task.clientRequestId)
  for (const changed of [
    { arguments: { path: 'other.txt' } },
    { workspace: { namespace: 'workspace', resourceId: 'other' } },
    { tool: { ...task.tool, revision: '2' } },
  ])
    expect(
      await findRootToolTaskAdmission(view, { ...task, ...changed }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'REQUEST_ID_CONFLICT' } },
    })
  expect(
    await findRootToolTaskAdmission(view, {
      ...task,
      principal: { ...task.principal, subjectId: 'another-subject' },
    }),
  ).toMatchObject({
    ok: false,
    error: { data: { code: 'PERMISSION_DENIED' } },
  })
  const absent = mock(async () => null)
  expect(
    await findRootToolTaskAdmission({ admissions: { find: absent } }, task),
  ).toEqual({ ok: true, value: null })
  expect(
    await findRootToolTaskAdmission(
      { admissions: { find: absent } },
      {
        ...task,
        clientRequestId: 'workflow-tool:workflow:node',
      },
    ),
  ).toMatchObject({
    ok: false,
    error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
  })
  // 核对复用原接纳比较，全部操作都没有再消费接纳端口。
  expect(absent).toHaveBeenCalledTimes(1)
  expect(h.calls.write).toBe(1)
  expect(h.nextTurnId).toHaveBeenCalledTimes(1)
})

describe('可信端口消费绑定与严格输入', () => {
  test.each(['caller', 'params'] as const)(
    'getter 不执行：%s',
    async (kind) => {
      const h = harness()
      const getter = mock(() => 'other')
      const input = kind === 'caller' ? caller() : params()
      Object.defineProperty(
        input,
        kind === 'caller' ? 'hostEpoch' : 'threadId',
        { get: getter, enumerable: true },
      )
      await expect(
        h
          .service()
          .admit(
            kind === 'caller' ? (input as CallerContext) : caller(),
            kind === 'params' ? (input as TurnStartParams) : params(),
            h.owner.signal,
          ),
      ).rejects.toThrow()
      expect(getter).not.toHaveBeenCalled()
    },
  )
  test.each(['extra', 'hidden', 'prototype', 'sparse'] as const)(
    '拒绝非严格请求：%s',
    async (kind) => {
      const h = harness()
      const input = params()
      if (kind === 'extra') Object.assign(input, { profileId: 'other' })
      if (kind === 'hidden')
        Object.defineProperty(input, 'secret', { value: 1 })
      if (kind === 'prototype') Object.setPrototypeOf(input, { extra: true })
      if (kind === 'sparse') input.input.length = 2
      await expect(h.admit(input)).rejects.toThrow()
      expect(h.calls.read).toBe(0)
    },
  )
  test.each(['caller', 'resolver'] as const)('Host 接线不一致：%s', (kind) => {
    const h = harness()
    const deps = {
      ...h.dependencies,
      ...(kind === 'caller'
        ? { callerAccess: { ...h.dependencies.callerAccess, hostEpoch: 'old' } }
        : {
            admissionResolver: {
              ...h.dependencies.admissionResolver,
              hostEpoch: 'old',
            },
          }),
    }
    expect(() => createTurnAdmission(deps)).toThrow('同一 Host')
  })
  test('旧 Caller 被当前方法授权器拒绝', async () => {
    const h = harness()
    expect(
      await h
        .service()
        .admit({ ...caller(), hostEpoch: 'old' }, params(), h.owner.signal),
    ).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(h.calls.read).toBe(0)
  })
  test.each([
    'scope',
    'signal',
    'execution',
    'request',
    'thread',
    'configuration',
    'profile',
  ] as const)('准备委托不能替换 %s', async (kind) => {
    const h = harness()
    const original = h.dependencies.admissionResolver
    const resolver: AdmissionResolver = {
      hostEpoch: 'host-1',
      resolve: async (request, signal) => {
        const result = await original.resolve(request, signal)
        if (!result.ok) return result
        const data = { ...result.value, context: { ...result.value.context } }
        if (kind === 'scope')
          data.persistenceScope = {
            ...data.persistenceScope,
            access: 'read',
          } as unknown as typeof data.persistenceScope
        if (kind === 'signal')
          data.context.signal = new AbortController().signal
        if (kind === 'execution')
          data.context.execution = {
            ...data.context.execution,
            agentInstanceId: 'other',
          }
        if (kind === 'request') data.request = { ...params(), budget: {} }
        if (kind === 'thread') data.thread = { ...thread(), throughSeq: 2 }
        if (kind === 'configuration')
          data.configuration = {
            ...data.configuration,
            agent: { agentDefinitionId: 'other', revision: 'v1' },
          }
        if (kind === 'profile')
          data.context.principal = {
            profileId: 'other',
            subjectId: 'subject-1',
          }
        return { ok: true, value: data }
      },
    }
    await expect(
      createTurnAdmission({
        ...h.dependencies,
        admissionResolver: resolver,
      }).admit(caller(), params(), h.owner.signal),
    ).rejects.toThrow()
    expect(h.calls.write).toBe(0)
  })
  test.each(['profileId', 'threadId', 'seq', 'schemaVersion'] as const)(
    '拒绝错误事件位置 %s',
    async (field) => {
      const h = harness()
      h.control.mutatePosition = (position) => {
        position[field] =
          field === 'seq' ? 99 : field === 'schemaVersion' ? 2 : 'other'
      }
      await expect(h.admit()).rejects.toThrow()
      expect(h.state.events).toHaveLength(1)
    },
  )
  test('append 回传替换事实导致确认回滚', async () => {
    const h = harness()
    h.control.mutateEvent = (event) => ({ ...event, eventId: 'other' })
    await expect(h.admit()).rejects.toThrow('原样返回')
  })
  test('未注册 Driver 不进入写事务', async () => {
    const h = harness()
    const result = await createTurnAdmission({
      ...h.dependencies,
      driverRegistry: createDriverRegistry([]),
    }).admit(caller(), params(), h.owner.signal)
    expect(result).toMatchObject({
      status: 'rejected',
      error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
    })
    expect(h.calls.write).toBe(0)
  })
  test.each(['delegation', 'tool-task'] as const)(
    '不借公共记录拼装内部接纳：%s',
    async (kind) => {
      const h = harness()
      const snapshot = thread()
      if (kind === 'delegation')
        snapshot.thread.origin = {
          type: 'delegation',
          delegationId: 'd',
          parentThreadId: 'parent',
        }
      else snapshot.thread.driver = 'tool-task'
      h.state.snapshot = snapshot
      expect(await h.admit()).toMatchObject({
        status: 'rejected',
        error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
      })
      expect(h.resolvePlan).not.toHaveBeenCalled()
      expect(h.nextTurnId).not.toHaveBeenCalled()
    },
  )
})
