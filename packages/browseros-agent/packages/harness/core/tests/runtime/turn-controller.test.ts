import { describe, expect, mock, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  DriverEvent,
  DriverResult,
  ExecutionDriver,
} from '@browseros/harness-core-api/execution-driver'
import type {
  HarnessPersistence,
  PersistedTurnAdmission,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnStartParams } from '@browseros/harness-protocol/app/turn'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  type AdmissionPlan,
  type AdmissionPlanResolver,
  createAdmissionResolver,
} from '../../src/access/admission-resolver'
import { createCallerAccess } from '../../src/access/caller-access'
import { createCoreOwner } from '../../src/core-owner'
import { createDriverRegistry } from '../../src/drivers/driver-registry'
import { projectEvent } from '../../src/events/project-event'
import { createHookRegistry } from '../../src/hooks/hook-registry'
import type { HookMap } from '../../src/hooks/hook-types'
import { createCommitReconciliation } from '../../src/persistence/commit-reconciliation'
import {
  createTurnAdmission,
  type TurnAdmissionDependencies,
} from '../../src/runtime/turn-admission'
import {
  createTurnController,
  type TurnControllerDependencies,
} from '../../src/runtime/turn-controller'
import { createScopeRegistry } from '../../src/scopes/scope-registry'

/** 明确结果独立于 EOF/finished；用量或未知调用不从公共卡片补造。 */
function settled(
  result: DriverResult = {
    status: 'completed',
    error: null,
    indeterminateInvocationIds: [],
  },
): DriverEvent {
  return { type: 'settled', result }
}

/** 有界测试步骤排队，避免用墙钟 sleep 掩盖竞态。 */
async function until(check: () => boolean) {
  for (let step = 0; step < 200 && !check(); step++) await Promise.resolve()
  expect(check()).toBe(true)
}

/** 可控制 EOF 与退出先后，生产 Driver 仍须自行响应 signal。 */
function channel() {
  const values: DriverEvent[] = []
  let closed = false
  let wake = deferred()
  const exit = deferred()
  return {
    push: (value: DriverEvent) => {
      values.push(value)
      wake.resolve()
    },
    close: () => {
      closed = true
      wake.resolve()
    },
    exit,
    run: {
      events: (async function* () {
        while (true) {
          const value = values.shift()
          if (value) {
            yield value
            continue
          }
          if (closed) return
          wake = deferred()
          await wake.promise
        }
      })(),
      finished: exit.promise,
    },
  }
}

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
function storage(driver: 'native-loop' | 'acp' = 'native-loop') {
  const first = HarnessLifecycleEventSchema.parse({
    schemaVersion: 1,
    eventId: 'event-1',
    profileId: 'profile-1',
    threadId: 'thread-1',
    seq: 1,
    occurredAt: '2026-11-14T00:00:00.000Z',
    type: 'thread/created',
    payload: { thread: { ...thread().thread, driver } },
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
      turns: {
        read: async (threadId, turnId) => {
          const turn = data.turns.find(
            (value) => value.threadId === threadId && value.turnId === turnId,
          )
          return turn && data.snapshot
            ? { turn, throughSeq: data.snapshot.throughSeq }
            : null
        },
      },
      items: {
        read: async (threadId, itemId) =>
          data.items.find(
            (value) => value.threadId === threadId && value.itemId === itemId,
          ) ?? null,
        history: unused,
      },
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
      options?.signal?.throwIfAborted()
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
            save: async (turn, expectedStatus) => {
              step('turn')
              const index = staged.turns.findIndex(
                (value) => value.turnId === turn.turnId,
              )
              if (index < 0 || staged.turns[index]?.status !== expectedStatus)
                throw new Error('Turn CAS 冲突')
              staged.turns[index] = structuredClone(turn)
            },
            insert: async (turn) => {
              step('turn')
              if (staged.turns.some((t) => t.turnId === turn.turnId))
                throw new Error('Turn 唯一键冲突')
              staged.turns.push(structuredClone(turn))
            },
          },
          items: {
            ...base.items,
            save: async (item, expectedLastSeq) => {
              step('item')
              const index = staged.items.findIndex(
                (value) => value.itemId === item.itemId,
              )
              if (index < 0 || staged.items[index]?.lastSeq !== expectedLastSeq)
                throw new Error('Item CAS 冲突')
              staged.items[index] = structuredClone(item)
            },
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
function harness(
  kind: 'native-loop' | 'acp' = 'native-loop',
  preparePersistence?: (port: HarnessPersistence) => void,
) {
  const db = storage(kind)
  const scopes = createScopeRegistry('host-1')
  // 在服务捕获方法前注入确认故障，避免测试只替换已经不再消费的端口成员。
  preparePersistence?.(db.port)
  const selected = plan()
  if (kind === 'acp')
    selected.configuration.driver = {
      kind,
      capabilities: selected.configuration.driver.capabilities,
      acp: { agentId: 'external-agent', revision: 'acp-v1' },
    }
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
  const execute = mock<ExecutionDriver<'native-loop'>['execute']>(() => ({
    events: (async function* () {
      yield settled()
    })(),
    finished: Promise.resolve(),
  }))
  const interrupt = mock<ExecutionDriver<'native-loop'>['interrupt']>(
    async () => 'requested' as const,
  )
  const acpExecute = mock<ExecutionDriver<'acp'>['execute']>(() => ({
    events: (async function* () {
      yield settled()
    })(),
    finished: Promise.resolve(),
  }))
  const driverRegistry = createDriverRegistry(
    kind === 'native-loop'
      ? [
          {
            kind,
            capabilities: selected.configuration.driver.capabilities,
            execute,
            interrupt,
          },
        ]
      : [
          {
            kind,
            capabilities: selected.configuration.driver.capabilities,
            execute: acpExecute,
            interrupt,
          },
        ],
  )
  const dependencies: TurnAdmissionDependencies = {
    hostEpoch: 'host-1',
    callerAccess: access,
    admissionResolver: resolver,
    persistence: db.port,
    clock: { now },
    ids: { nextTurnId, nextAgentInstanceId: nextInstanceId, nextItemId },
    driverRegistry,
  }
  const resolveOwnerScope = mock(
    async (): Promise<Extract<PersistenceScope, { access: 'write' }>> => ({
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'cleanup-owner' },
      access: 'write',
      authorization: { scopeId: 'cleanup-scope', policyRevision: 'cleanup-v1' },
    }),
  )
  const authorizeDispatch = mock(
    async (): Promise<RuntimeResult<null>> => ({ ok: true, value: null }),
  )
  const verifySettlement = mock(
    async (): Promise<RuntimeResult<null>> => ({ ok: true, value: null }),
  )
  const timers: {
    at: number
    callback: () => void
    cancel: ReturnType<typeof mock<() => void>>
  }[] = []
  const controllerDependencies: {
    -readonly [K in keyof TurnControllerDependencies]: TurnControllerDependencies[K]
  } = {
    hostEpoch: 'host-1',
    callerAccess: access,
    persistence: db.port,
    clock: { now },
    admission: createTurnAdmission(dependencies),
    reconciliation: createCommitReconciliation({
      hostEpoch: 'host-1',
      persistence: db.port,
    }),
    scopeRegistry: scopes,
    driverRegistry,
    resolveOwnerScope,
    authorizeDispatch,
    verifySettlement,
    scheduleDeadline: (at, callback) => {
      const cancel = mock(() => {})
      timers.push({ at, callback, cancel })
      return cancel
    },
    limits: {
      maxControlTasks: 8,
      maxOwnedTurns: 8,
      maxAssistantItems: 4,
      maxAssistantTextLength: 64,
    },
  }
  return {
    ...db,
    scopes,
    selected,
    denied,
    authorize,
    now,
    execute,
    acpExecute,
    interrupt,
    resolvePlan,
    authorizeDispatch,
    verifySettlement,
    resolveOwnerScope,
    timers,
    dependencies: controllerDependencies,
    create: () => createTurnController(controllerDependencies),
  }
}

/** 通过真实接纳快照收集回调，便于与故障注入前后的原批次逐条比较。 */
function observeTurns(h: ReturnType<typeof harness>) {
  const registry = createHookRegistry({
    hostEpoch: 'host-1',
    maxRegistrations: 2,
    maxPendingObservers: 2,
  })
  h.dependencies.hooks = registry
  type Input = Parameters<HookMap['turn/started' | 'turn/settled']>[0]
  const events: Input['event'][] = []
  for (const hookName of ['turn/started', 'turn/settled'] as const)
    registry.register(
      {
        hookName,
        scopeId: 'agent-1',
        profileId: 'profile-1',
        handlerId: 'test',
        ownerId: 'observer',
        priority: 0,
        capabilities: [],
        timeoutMs: 1000,
      },
      ({ event }: Input) => {
        events.push(event)
      },
    )
  return async () => {
    await registry.drain()
    return events.slice()
  }
}

// 与真实接纳夹具生成的第一个执行及其资源作用域对应。
const firstScope = {
  hostEpoch: 'host-1',
  principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  execution: {
    threadId: 'thread-1',
    turnId: 'turn-1',
    agentInstanceId: 'instance-1',
  },
  resourceScopeId: 'resource-scope',
}

test.each(['native-loop', 'acp'] as const)(
  '%s 只在最终授权后登记，Driver 退出先于 EOF 时立即撤销',
  async (kind) => {
    const h = harness(kind)
    const run = channel()
    h.authorizeDispatch.mockImplementation(async () => {
      expect(h.scopes.resolve(firstScope)).toBeUndefined()
      return { ok: true, value: null }
    })
    const execute = kind === 'acp' ? h.acpExecute : h.execute
    execute.mockImplementation(() => {
      expect(h.scopes.resolve(firstScope)).toEqual(firstScope)
      return run.run
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => execute.mock.calls.length === 1)
    expect(h.scopes.resolve(firstScope)).toEqual(firstScope)
    run.exit.resolve()
    await until(() => !h.scopes.resolve(firstScope))
    expect(c.owner.inspect()).toHaveLength(1)
    run.push(settled())
    run.close()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('completed')
  },
)

test('已有作用域冲突时拒绝派发，并保留原 owner 的撤销权', async () => {
  const h = harness()
  const previous = {
    ...firstScope,
    execution: { ...firstScope.execution, agentInstanceId: 'previous' },
  }
  const original = h.scopes.register(previous)
  const c = h.create()
  await c.facade.startTurn(caller(), params())
  await c.owner.wait()
  expect(h.execute).not.toHaveBeenCalled()
  expect(h.scopes.resolve(previous)).toEqual(previous)
  expect(h.state.turns[0]?.status).toBe('interrupted')
  original.dispose()
})

test('登记期间到期时撤销新作用域，Driver 零调用', async () => {
  const h = harness()
  h.selected.deadlineAt = 2000
  const register = mock((scope: typeof firstScope) => {
    const registration = h.scopes.register(scope)
    h.now.mockReturnValue(2000)
    return registration
  })
  h.dependencies.scopeRegistry = { register }
  const c = h.create()
  await c.facade.startTurn(caller(), params())
  await c.owner.wait()
  expect(register).toHaveBeenCalledTimes(1)
  expect(h.execute).not.toHaveBeenCalled()
  expect(h.scopes.resolve(firstScope)).toBeUndefined()
  expect(h.state.turns[0]?.status).toBe('cancelled')
})

test('作用域释放返回异步结果时保留 owner 和原回执，重试不再释放', async () => {
  const h = harness()
  const dispose = mock(async () => {
    throw new Error('未确认')
  })
  h.dependencies.scopeRegistry = { register: () => ({ dispose }) }
  const c = h.create()
  await c.facade.startTurn(caller(), params())
  const { executions } = await c.owner.wait()
  const pending = executions[0]
  if (!pending) throw new Error('应保留待核对 owner')
  expect(pending.settlementBlocked).toBe(true)
  await expect(c.owner.retrySettlement(pending.target)).rejects.toThrow(
    '作用域释放尚未确认',
  )
  expect(dispose).toHaveBeenCalledTimes(1)
})

test('每轮控制容量满时核对明确拒绝，取消资格立即撤销，排空后仍可结算', async () => {
  const h = harness(),
    entered = deferred(),
    release = deferred()
  h.dependencies.limits = { ...h.dependencies.limits, maxControlTasks: 1 }
  h.resolveOwnerScope.mockImplementation(async () => {
    entered.resolve()
    await release.promise
    return {
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'cleanup-owner' },
      access: 'write',
      authorization: { scopeId: 'cleanup-scope', policyRevision: 'cleanup-v1' },
    }
  })
  const c = h.create()
  await c.facade.startTurn(caller(), params())
  await entered.promise
  const target = c.owner.inspect()[0]?.target
  if (!target) throw new Error('缺少实际 owner')
  await expect(c.owner.reconcileCommit(target)).rejects.toMatchObject({
    reason: 'capacity',
  })
  c.owner.stop()
  release.resolve()
  const report = await c.owner.wait()
  expect(report.executions).toEqual([])
  expect(h.execute).not.toHaveBeenCalled()
  expect(h.state.turns[0]?.status).toBe('cancelled')
  expect(h.state.events.filter((e) => e.type === 'turn/started')).toHaveLength(
    0,
  )
})

test('Driver 长执行不占短控制邮箱，容量一仍能及时取消并保存事实', async () => {
  const h = harness(),
    run = channel()
  h.dependencies.limits = { ...h.dependencies.limits, maxControlTasks: 1 }
  h.execute.mockReturnValue(run.run)
  const c = h.create()
  await c.facade.startTurn(caller(), params())
  await until(() => h.execute.mock.calls.length === 1)
  expect(
    await c.facade.interruptTurn(caller(), {
      threadId: 'thread-1',
      turnId: 'turn-1',
    }),
  ).toMatchObject({ ok: true, value: { status: 'cancelling' } })
  expect(h.state.turns[0]?.status).toBe('cancelling')
  expect(h.scopes.resolve(firstScope)).toBeUndefined()
  expect(c.owner.inspect()).toHaveLength(1)
  run.push(settled())
  run.close()
  run.exit.resolve()
  await c.owner.wait()
  expect(h.state.turns[0]?.status).toBe('cancelled')
})

describe('组合审查缺陷回归', () => {
  test('运行事实提交确认损坏也保留原批次，只读核对后才可保存终态', async () => {
    let writes = 0,
      getters = 0
    const h = harness('native-loop', (port) => {
      const write = port.write
      Object.assign(port, {
        write: (async (...args) => {
          const result = await write(...args)
          if (++writes !== 2 || result.status !== 'committed') return result
          return Object.defineProperty({}, 'status', {
            enumerable: true,
            get() {
              getters++
              throw new Error('broken progress confirmation')
            },
          }) as typeof result
        }) satisfies typeof write,
      })
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const observation = c.owner.inspect()[0]
    if (!observation) throw new Error('必须保留未决提交')
    expect(observation.commitPending).toBe(true)
    expect(h.execute).not.toHaveBeenCalled()
    expect(getters).toBe(0)
    expect(await c.owner.reconcileCommit(observation.target)).toBe(true)
    expect(c.owner.inspect()).toEqual([])
    expect(h.state.turns[0]?.status).toBe('interrupted')
    expect(
      h.state.events.filter((e) => e.type === 'turn/started'),
    ).toHaveLength(1)
  })
  test('并行结算只运行一个 verifier，关闭持续等待完整收尾', async () => {
    const h = harness(),
      release = deferred(),
      entered = deferred()
    h.verifySettlement.mockImplementation(async () => ({
      ok: false,
      error: {
        message: 'held',
        data: { code: 'HOST_UNAVAILABLE', retryable: false },
      },
    }))
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const target = c.owner.inspect()[0]?.target
    if (!target) throw new Error('缺少待收尾目标')
    h.verifySettlement.mockImplementation(async () => {
      entered.resolve()
      await release.promise
      return { ok: true, value: null }
    })
    const first = c.owner.retrySettlement(target),
      second = c.owner.retrySettlement(target)
    await entered.promise
    const owner = createCoreOwner({
      hostEpoch: 'host-1',
      turns: c.owner,
      clock: { now: h.now },
      scheduleDeadline: h.dependencies.scheduleDeadline,
      maxShutdownWaiters: 2,
    })
    const closing = owner.shutdown({
      signal: new AbortController().signal,
      deadlineAt: 2000,
    })
    let closed = false
    void closing.then(() => {
      closed = true
    })
    await until(() => owner.inspect().waitPending)
    expect(h.verifySettlement).toHaveBeenCalledTimes(2)
    expect(closed).toBe(false)
    expect(owner.inspect().phase).toBe('stopping')
    release.resolve()
    await Promise.all([first, second])
    expect((await closing).status).toBe('stopped')
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })

  test('同轮失败的结算合并后仍可显式重试，不重跑 Driver', async () => {
    const h = harness(),
      gate = deferred()
    h.verifySettlement.mockImplementation(async () => {
      await gate.promise
      throw new Error('verify failed')
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.verifySettlement.mock.calls.length === 1)
    const target = c.owner.inspect()[0]?.target
    if (!target) throw new Error('缺少目标')
    const retry = c.owner.retrySettlement(target),
      observed = retry.catch(() => {})
    gate.resolve()
    await expect(retry).rejects.toThrow('verify failed')
    await observed
    await c.owner.wait()
    h.verifySettlement.mockImplementation(async () => ({
      ok: true,
      value: null,
    }))
    await c.owner.retrySettlement(target)
    expect(c.owner.inspect()).toEqual([])
    expect(h.execute).toHaveBeenCalledTimes(1)
  })

  for (const reject of [false, true]) {
    test(`异步计时器释放保留未知并只调用一次，异步拒绝=${reject}`, async () => {
      const h = harness(),
        cleanup = deferred(),
        run = channel()
      let releases = 0
      h.selected.deadlineAt = 2000
      h.dependencies.scheduleDeadline = () => async () => {
        releases++
        await cleanup.promise
        if (reject) throw new Error('async cleanup')
      }
      h.execute.mockReturnValue(run.run)
      const c = h.create()
      await c.facade.startTurn(caller(), params())
      await until(() => h.execute.mock.calls.length === 1)
      run.push(settled())
      run.close()
      run.exit.resolve()
      const report = await c.owner.wait(),
        target = report.executions[0]?.target
      if (!target) throw new Error('必须保留计时器 owner')
      expect(report.executions[0]?.settlementBlocked).toBe(true)
      expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
      cleanup.resolve()
      await Promise.resolve()
      await expect(c.owner.retrySettlement(target)).rejects.toThrow(
        '释放结果尚未确认',
      )
      expect(releases).toBe(1)
      const owner = createCoreOwner({
        hostEpoch: 'host-1',
        turns: c.owner,
        clock: { now: h.now },
        scheduleDeadline: () => () => {},
        maxShutdownWaiters: 1,
      })
      expect(
        (
          await owner.shutdown({
            signal: new AbortController().signal,
            deadlineAt: 2000,
          })
        ).status,
      ).toBe('incomplete')
    })
  }

  test('期限唤醒时异步释放也不重排新计时器或假装收尾成功', async () => {
    const h = harness(),
      cleanup = deferred(),
      run = channel()
    let due: (() => void) | undefined,
      scheduled = 0,
      released = 0
    h.selected.deadlineAt = 2000
    h.dependencies.scheduleDeadline = (_at, callback) => {
      due = callback
      scheduled++
      return async () => {
        released++
        await cleanup.promise
      }
    }
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    if (!due) throw new Error('没有期限句柄')
    due()
    run.push(settled())
    run.close()
    run.exit.resolve()
    const report = await c.owner.wait()
    expect(scheduled).toBe(1)
    expect(released).toBe(1)
    expect(report.executions).toHaveLength(1)
    cleanup.resolve()
  })

  test('owner 满容量时原请求重放和冲突仍先经授权去重，不分配新 owner', async () => {
    const h = harness(),
      run = channel()
    h.dependencies.limits = { ...h.dependencies.limits, maxOwnedTurns: 1 }
    h.execute.mockReturnValue(run.run)
    const c = h.create(),
      first = await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    const writes = h.calls.write,
      auth = h.authorize.mock.calls.length
    expect(await c.facade.startTurn(caller(), params())).toEqual(first)
    expect(h.authorize).toHaveBeenCalledTimes(auth + 1)
    expect(
      await c.facade.startTurn(caller(), {
        ...params(),
        input: [{ type: 'text', text: 'changed' }],
      }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'REQUEST_ID_CONFLICT' } },
    })
    h.denied.value = true
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
    h.denied.value = false
    expect(h.calls.write).toBe(writes)
    expect(h.resolvePlan).toHaveBeenCalledTimes(1)
    expect(c.owner.inspect()).toHaveLength(1)
    c.owner.stop()
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
  })

  test('只查重放有独立容量且进入原关闭屏障，停止不丢弃授权查询', async () => {
    const h = harness(),
      run = channel(),
      entered = deferred(),
      release = deferred()
    h.dependencies.limits = { ...h.dependencies.limits, maxOwnedTurns: 1 }
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    h.authorize.mockImplementationOnce(async () => {
      entered.resolve()
      await release.promise
      return {
        allowed: true,
        authorization: {
          scopeId: 'storage-scope',
          policyRevision: 'storage-policy',
        },
      }
    })
    const replay = c.facade.startTurn(caller(), params()),
      observed = replay.catch(() => {})
    await entered.promise
    const auth = h.authorize.mock.calls.length
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(h.authorize).toHaveBeenCalledTimes(auth)
    c.owner.stop()
    run.push(settled())
    run.close()
    run.exit.resolve()
    const waiting = c.owner.wait()
    let done = false
    void waiting.then(() => {
      done = true
    })
    await Promise.resolve()
    expect(done).toBe(false)
    release.resolve()
    await expect(replay).rejects.toThrow()
    await observed
    expect((await waiting).preparing).toBe(0)
  })

  test('实际接纳已提交但确认损坏时，Controller 保留原定位且拒绝报告 stopped', async () => {
    let getters = 0
    const h = harness('native-loop', (port) => {
      const write = port.write
      Object.assign(port, {
        write: (async (...args) => {
          const result = await write(...args)
          if (result.status !== 'committed') return result
          return Object.defineProperty({}, 'status', {
            enumerable: true,
            get() {
              getters++
              throw new Error('broken confirmation')
            },
          }) as typeof result
        }) satisfies typeof write,
      })
    })
    const c = h.create()
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'RESULT_INDETERMINATE' } },
    })
    expect(getters).toBe(0)
    expect(h.state.turns[0]?.status).toBe('created')
    expect(c.owner.pendingAdmissions()).toHaveLength(1)
    expect(h.execute).not.toHaveBeenCalled()
    const owner = createCoreOwner({
      hostEpoch: 'host-1',
      turns: c.owner,
      clock: { now: h.now },
      scheduleDeadline: h.dependencies.scheduleDeadline,
      maxShutdownWaiters: 1,
    })
    expect(
      (
        await owner.shutdown({
          signal: new AbortController().signal,
          deadlineAt: 2000,
        })
      ).status,
    ).toBe('incomplete')
  })
})

describe('TurnController 接纳与单轮运行', () => {
  test('Core owner 复用真实 Controller owner 完成停止、取消和持久结算', async () => {
    const h = harness(),
      run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    const owner = createCoreOwner({
      hostEpoch: 'host-1',
      clock: { now: h.now },
      turns: c.owner,
      scheduleDeadline: h.dependencies.scheduleDeadline,
      maxShutdownWaiters: 2,
    })
    expect(c.owner.hostEpoch).toBe('host-1')
    const task = owner.shutdown({
      signal: new AbortController().signal,
      deadlineAt: 2000,
    })
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(true)
    run.push(settled())
    run.close()
    run.exit.resolve()
    expect(await task).toMatchObject({
      status: 'stopped',
      snapshot: {
        report: {
          accepting: false,
          preparing: 0,
          executions: [],
          admissions: [],
        },
      },
    })
    expect(h.state.turns[0]?.status).toBe('cancelled')
    expect(h.state.snapshot?.activeTurnId).toBeNull()
  })

  test('Core owner 期限结束不提前释放真实 Controller 的活跃槽位', async () => {
    const h = harness(),
      run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    const owner = createCoreOwner({
      hostEpoch: 'host-1',
      clock: { now: h.now },
      turns: c.owner,
      scheduleDeadline: h.dependencies.scheduleDeadline,
      maxShutdownWaiters: 2,
    })
    const task = owner.shutdown({
      signal: new AbortController().signal,
      deadlineAt: 2000,
    })
    h.now.mockReturnValue(2000)
    h.timers[0]?.callback()
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
    })
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    run.push(settled())
    run.close()
    run.exit.resolve()
    await until(() => owner.inspect().phase === 'stopped')
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })

  test('真实接纳提交未知阻止 Core owner 报告 stopped，不重做执行', async () => {
    const h = harness()
    h.control.mode = 'indeterminate'
    h.control.commitUnknown = true
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    const owner = createCoreOwner({
      hostEpoch: 'host-1',
      clock: { now: h.now },
      turns: c.owner,
      scheduleDeadline: h.dependencies.scheduleDeadline,
      maxShutdownWaiters: 2,
    })
    const value = await owner.shutdown({
      signal: new AbortController().signal,
      deadlineAt: 2000,
    })
    expect(value).toMatchObject({ status: 'incomplete', reason: 'unsettled' })
    expect(value.snapshot.report?.admissions).toHaveLength(1)
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
  })
  test('ACP 使用独立固定配置，不嵌套本地模型 Loop', async () => {
    const h = harness('acp')
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.acpExecute).toHaveBeenCalledTimes(1)
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.acpExecute.mock.calls[0]?.[0]).toMatchObject({
      kind: 'acp',
      configuration: {
        driver: {
          kind: 'acp',
          acp: { agentId: 'external-agent', revision: 'acp-v1' },
        },
      },
    })
    expect(
      h.acpExecute.mock.calls[0]?.[0].configuration.driver,
    ).not.toHaveProperty('model')
    expect(h.state.turns[0]?.status).toBe('completed')
  })
  test('同事务接纳后派发一次，保留 UTF-16 增量并提交唯一终态', async () => {
    const h = harness()
    h.execute.mockImplementation(() => ({
      events: (async function* () {
        yield { type: 'assistant/started', itemId: 'assistant-1' }
        yield {
          type: 'assistant/text-delta',
          itemId: 'assistant-1',
          delta: '😀',
        }
        yield {
          type: 'assistant/text-delta',
          itemId: 'assistant-1',
          delta: '好',
        }
        yield {
          type: 'assistant/settled',
          itemId: 'assistant-1',
          message: {
            type: 'assistant_message',
            status: 'completed',
            text: '😀好',
          },
        }
        yield settled()
      })(),
      finished: Promise.resolve(),
    }))
    const c = h.create()
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: true,
      value: { status: 'created', acceptedSeq: 2 },
    })
    expect(await c.owner.wait()).toMatchObject({
      executions: [],
      admissions: [],
      preparing: 0,
    })
    expect(h.execute).toHaveBeenCalledTimes(1)
    expect(h.state.turns[0]?.status).toBe('completed')
    expect(h.state.snapshot?.activeTurnId).toBeNull()
    expect(
      h.state.events
        .filter((event) => event.type === 'item/text_delta')
        .map((event) => event.payload.textOffset),
    ).toEqual([0, 2])
    expect(h.state.items.at(-1)?.payload).toEqual({
      type: 'assistant_message',
      status: 'completed',
      text: '😀好',
    })
    expect(
      h.state.events.filter((event) => event.type === 'turn/settled'),
    ).toHaveLength(1)
    expect(
      h.calls.scopes.filter(
        (scope) => scope.principal.subjectId === 'cleanup-owner',
      ).length,
    ).toBeGreaterThan(0)
    expect(
      h.calls.options
        .filter(Boolean)
        .every(
          (option) =>
            option?.signal === h.execute.mock.calls[0]?.[0].context.signal,
        ),
    ).toBe(true)
  })

  test('重放原接纳凭据不会再次启动 Driver', async () => {
    const h = harness()
    const c = h.create()
    const first = await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(await c.facade.startTurn(caller(), params())).toEqual(first)
    expect(h.execute).toHaveBeenCalledTimes(1)
  })

  test('接纳拒绝和未知提交都不移交执行权', async () => {
    const h = harness()
    h.denied.value = true
    const c = h.create()
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
    h.denied.value = false
    h.control.mode = 'indeterminate'
    h.control.commitUnknown = true
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'RESULT_INDETERMINATE' } },
    })
    expect(h.execute).not.toHaveBeenCalled()
    const pending = c.owner.pendingAdmissions()[0]
    if (!pending) throw new Error('缺少未决接纳')
    expect(await c.owner.reconcileAdmission(pending)).toMatchObject({
      status: 'confirmed',
      attempt: 'matched',
    })
    expect(h.execute).not.toHaveBeenCalled()
    expect(c.owner.pendingAdmissions()).toHaveLength(1)
  })

  test('同 Thread 并发请求只有一个能被接纳', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    const results = await Promise.all([
      c.facade.startTurn(caller(), params()),
      c.facade.startTurn(caller(), { ...params(), clientRequestId: 'second' }),
    ])
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(h.execute).toHaveBeenCalledTimes(1)
  })

  test('Client 查询取消不会取消已经接纳的执行', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    const query = new AbortController()
    query.abort(new Error('取消查询'))
    await expect(
      c.facade.readTurn(
        caller(),
        { threadId: 'thread-1', turnId: 'turn-1' },
        { signal: query.signal },
      ),
    ).rejects.toThrow('取消查询')
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(false)
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
  })

  test.each(['completed', 'failed', 'cancelled', 'interrupted'] as const)(
    '明确 %s 结果按原契约结算',
    async (status) => {
      const h = harness()
      const result: DriverResult =
        status === 'failed'
          ? {
              status,
              error: { code: 'TEST_FAILURE', message: '测试失败' },
              indeterminateInvocationIds: [],
            }
          : { status, error: null, indeterminateInvocationIds: [] }
      h.execute.mockReturnValue({
        events: (async function* () {
          yield settled(result)
        })(),
        finished: Promise.resolve(),
      })
      const c = h.create()
      await c.facade.startTurn(caller(), params())
      await c.owner.wait()
      expect(h.state.turns[0]?.status).toBe(status)
      expect(c.owner.inspect()).toEqual([])
    },
  )

  test('完整查询采用 Thread 当前水位，终态中断不重写事实', async () => {
    const h = harness()
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const before = h.state.events.length
    expect(
      await c.facade.readTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({
      ok: true,
      value: { turn: { status: 'completed' }, throughSeq: before },
    })
    expect(
      await c.facade.interruptTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({
      ok: true,
      value: { status: 'completed', throughSeq: before },
    })
    expect(h.state.events).toHaveLength(before)
    expect(h.interrupt).not.toHaveBeenCalled()
  })
})

describe('TurnController 取消、退出与可信收尾', () => {
  test('cancelling 保持槽位；requested 和 EOF 均不能代替退出', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    expect(
      await c.facade.interruptTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({ ok: true, value: { status: 'cancelling' } })
    await until(() => h.interrupt.mock.calls.length === 1)
    expect(h.interrupt.mock.calls[0]?.[0]).toMatchObject({
      hostEpoch: 'host-1',
      principal: { subjectId: 'subject-1' },
      execution: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        agentInstanceId: 'instance-1',
      },
    })
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    run.push(settled())
    run.close()
    await until(() => h.state.turns[0]?.status === 'cancelling')
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    run.exit.resolve()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('cancelled')
    expect(h.state.snapshot?.activeTurnId).toBeNull()
  })

  test('退出先完成时仍持续消费流，不以 settled 停止读取', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    run.exit.resolve()
    run.push(settled())
    await Promise.resolve()
    await Promise.resolve()
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    run.close()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('completed')
  })

  test('读流进展与退出握手不会产生背压死锁', async () => {
    const h = harness()
    const exit = deferred()
    h.execute.mockReturnValue({
      events: (async function* () {
        yield { type: 'assistant/started', itemId: 'a' }
        exit.resolve()
        yield {
          type: 'assistant/settled',
          itemId: 'a',
          message: { type: 'assistant_message', status: 'completed', text: '' },
        }
        yield settled()
      })(),
      finished: exit.promise,
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('completed')
  })

  test('finished 拒绝时保留 owner 与活跃槽位', async () => {
    const h = harness()
    const failure = Promise.reject(new Error('清理未确认'))
    void failure.catch(() => {})
    h.execute.mockReturnValue({
      events: (async function* () {
        yield settled()
      })(),
      finished: failure,
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    const pending = await c.owner.wait()
    expect(pending.executions).toMatchObject([{ exitPending: true }])
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    expect(h.state.events.some((event) => event.type === 'turn/settled')).toBe(
      false,
    )
  })

  test('领域收尾拒绝时不释放槽位，显式复核不再派发', async () => {
    const h = harness()
    h.verifySettlement.mockResolvedValueOnce({
      ok: false,
      error: {
        message: '私有账本未确认',
        data: { code: 'RESULT_INDETERMINATE', retryable: false },
      },
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少收尾记录')
    expect(pending.settlementBlocked).toBe(true)
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    await c.owner.retrySettlement(pending.target)
    expect(c.owner.inspect()).toEqual([])
    expect(h.execute).toHaveBeenCalledTimes(1)
  })

  test('未知工具引用与提交未知分别记录，由领域核对决定能否结算', async () => {
    const h = harness()
    h.execute.mockReturnValue({
      events: (async function* () {
        yield settled({
          status: 'completed',
          error: null,
          indeterminateInvocationIds: ['invocation-1'],
        })
      })(),
      finished: Promise.resolve(),
    })
    h.verifySettlement.mockResolvedValueOnce({
      ok: false,
      error: {
        message: '尚未记账',
        data: { code: 'RESULT_INDETERMINATE', retryable: false },
      },
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少未知操作记录')
    expect(pending).toMatchObject({
      commitPending: false,
      exitPending: false,
      indeterminateInvocationIds: ['invocation-1'],
    })
    await c.owner.retrySettlement(pending.target)
    expect(h.state.turns[0]?.status).toBe('completed')
  })

  test.each([1, 2])('第 %s 次派发授权拒绝后不 execute', async (attempt) => {
    const h = harness()
    const observed = observeTurns(h)
    let checks = 0
    h.authorizeDispatch.mockImplementation(async () =>
      ++checks === attempt
        ? {
            ok: false,
            error: {
              message: '已撤权',
              data: { code: 'PERMISSION_DENIED', retryable: false },
            },
          }
        : { ok: true, value: null },
    )
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.state.turns[0]?.status).toBe('interrupted')
    expect((await observed()).map((e) => e.type)).toEqual(
      attempt === 1 ? ['turn/settled'] : ['turn/started', 'turn/settled'],
    )
  })

  test('取消先于晚到授权结果时不启动 Driver', async () => {
    const h = harness()
    const observed = observeTurns(h)
    const gate = deferred()
    h.authorizeDispatch.mockImplementation(async () => {
      await gate.promise
      return { ok: true, value: null }
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.authorizeDispatch.mock.calls.length === 1)
    await c.facade.interruptTurn(caller(), {
      threadId: 'thread-1',
      turnId: 'turn-1',
    })
    gate.resolve()
    await c.owner.wait()
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.state.turns[0]?.status).toBe('cancelled')
    expect(
      (await observed()).map((e) => [e.type, e.payload.turn.status]),
    ).toEqual([['turn/settled', 'cancelled']])
  })

  test('stop 期间晚到的接纳提交仍保存并收尾，不能执行', async () => {
    const h = harness()
    const c = h.create()
    h.control.beforeCommit = () => {
      c.owner.stop()
      h.control.beforeCommit = undefined
    }
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: true,
    })
    await c.owner.wait()
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.state.turns[0]?.status).toBe('cancelled')
    expect(await c.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
  })

  test('限时等待取消不丢弃 Driver 句柄或取消执行', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    const deadline = new AbortController()
    const waiting = c.owner.wait({ signal: deadline.signal })
    deadline.abort(new Error('观察到期'))
    await expect(waiting).rejects.toThrow('观察到期')
    expect(c.owner.inspect()).toHaveLength(1)
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(false)
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(c.owner.inspect()).toEqual([])
  })
})

describe('TurnController 原批次核对与进展边界', () => {
  test.each(['indeterminate', 'reject-after', 'wrong-confirmation'] as const)(
    '启动事实 %s 时不 execute，只核对原批次',
    async (mode) => {
      const h = harness()
      const observed = observeTurns(h)
      h.authorizeDispatch.mockImplementationOnce(async () => {
        h.control.mode = mode
        h.control.commitUnknown = true
        return { ok: true, value: null }
      })
      const c = h.create()
      await c.facade.startTurn(caller(), params())
      await c.owner.wait()
      expect(h.execute).not.toHaveBeenCalled()
      const pending = c.owner.inspect()[0]
      if (!pending) throw new Error('缺少未决批次')
      expect(pending.commitPending).toBe(true)
      expect(await observed()).toEqual([])
      const before = h.calls.work
      h.control.mode = 'committed'
      const [matched, repeated] = await Promise.all([
        c.owner.reconcileCommit(pending.target),
        c.owner.reconcileCommit(pending.target),
      ])
      expect(repeated).toBe(false)
      expect(matched).toBe(mode !== 'wrong-confirmation')
      expect(h.execute).not.toHaveBeenCalled()
      expect(h.calls.work - before).toBeLessThanOrEqual(2)
      if (matched) expect(h.state.turns[0]?.status).toBe('interrupted')
      expect(await observed()).toEqual(
        h.state.events.filter(
          (event) =>
            event.type === 'turn/started' || event.type === 'turn/settled',
        ),
      )
    },
  )

  test('未观察到原提交不能作为回滚证明', async () => {
    const h = harness()
    h.authorizeDispatch.mockImplementationOnce(async () => {
      h.control.mode = 'indeterminate'
      return { ok: true, value: null }
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少未决批次')
    h.control.mode = 'committed'
    const writes = h.calls.write
    expect(await c.owner.reconcileCommit(pending.target)).toBe(false)
    expect(h.calls.write).toBe(writes)
    expect(c.owner.inspect()[0]?.commitPending).toBe(true)
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
  })

  test('进展提交未知保留助手事实，核对后中断而非重做', async () => {
    const h = harness()
    h.execute.mockImplementation(() => {
      h.control.mode = 'indeterminate'
      h.control.commitUnknown = true
      return {
        events: (async function* () {
          yield { type: 'assistant/started', itemId: 'a' }
          yield settled()
        })(),
        finished: Promise.resolve(),
      }
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少未决进展')
    expect(pending.commitPending).toBe(true)
    h.control.mode = 'committed'
    expect(await c.owner.reconcileCommit(pending.target)).toBe(true)
    expect(
      h.state.events.filter(
        (event) => event.type === 'item/created' && event.itemId === 'a',
      ),
    ).toHaveLength(1)
    expect(h.state.items.at(-1)?.payload).toMatchObject({
      status: 'interrupted',
    })
    expect(h.state.turns[0]?.status).toBe('interrupted')
  })

  test.each([false, true])(
    '终态提交未知且有未完助手项 %s，精确匹配整批后仅通知一次',
    async (openItem) => {
      const h = harness()
      const observed = observeTurns(h)
      if (openItem)
        h.execute.mockReturnValue({
          events: (async function* (): AsyncGenerator<DriverEvent> {
            yield { type: 'assistant/started', itemId: 'unfinished' }
            yield settled()
          })(),
          finished: Promise.resolve(),
        })
      h.verifySettlement.mockImplementationOnce(async () => {
        h.control.mode = 'indeterminate'
        h.control.commitUnknown = true
        return { ok: true, value: null }
      })
      const c = h.create()
      await c.facade.startTurn(caller(), params())
      await c.owner.wait()
      const pending = c.owner.inspect()[0]
      if (!pending) throw new Error('缺少未决终态')
      expect(pending.commitPending).toBe(true)
      h.control.mode = 'committed'
      const started = h.state.events.filter((e) => e.type === 'turn/started')
      expect(await observed()).toEqual(started)
      // 多事实批次保留正确终态，只改其前一条助手事实；只匹配终态会误报已确认。
      h.control.mutatePage = (page) => {
        page.events = (page.events as HarnessLifecycleEvent[]).map((e) =>
          e.type === (openItem ? 'item/completed' : 'turn/settled')
            ? { ...e, eventId: 'different' }
            : e,
        )
      }
      expect(await c.owner.reconcileCommit(pending.target)).toBe(false)
      expect(c.owner.inspect()[0]?.commitPending).toBe(true)
      expect(await observed()).toEqual(started)
      h.control.mutatePage = undefined
      expect(
        await Promise.all([
          c.owner.reconcileCommit(pending.target),
          c.owner.reconcileCommit(pending.target),
        ]),
      ).toEqual([true, false])
      expect(await observed()).toEqual(
        h.state.events.filter(
          (e) => e.type === 'turn/started' || e.type === 'turn/settled',
        ),
      )
      expect(h.execute).toHaveBeenCalledTimes(1)
      expect(c.owner.inspect()).toEqual([])
      expect(
        h.state.events.filter((event) => event.type === 'turn/settled'),
      ).toHaveLength(1)
      expect(h.state.turns[0]?.status).toBe(
        openItem ? 'interrupted' : 'completed',
      )
    },
  )

  const badProgress: readonly [string, DriverEvent[]][] = [
    [
      '未创建就追加',
      [{ type: 'assistant/text-delta', itemId: 'a', delta: 'x' }],
    ],
    [
      '重复助手身份',
      [
        { type: 'assistant/started', itemId: 'a' },
        { type: 'assistant/started', itemId: 'a' },
      ],
    ],
    [
      '完成文本不同',
      [
        { type: 'assistant/started', itemId: 'a' },
        {
          type: 'assistant/settled',
          itemId: 'a',
          message: {
            type: 'assistant_message',
            status: 'completed',
            text: '伪造文本',
          },
        },
      ],
    ],
    ['缺少等待依据', [{ type: 'status', status: 'waiting_approval' }]],
    ['未知远端等待', [{ type: 'status', status: 'waiting_remote' }]],
    ['完成后仍有进展', [settled(), { type: 'assistant/started', itemId: 'a' }]],
    ['重复结果', [settled(), settled()]],
  ]
  test.each(badProgress)('%s 会停止交付、排空并中断', async (_name, events) => {
    const h = harness()
    h.execute.mockReturnValue({
      events: (async function* () {
        yield* events
        yield settled()
      })(),
      finished: Promise.resolve(),
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('interrupted')
    expect(c.owner.inspect()).toEqual([])
    expect(h.interrupt).toHaveBeenCalledTimes(1)
  })

  test('完成结果仍有开放助手时保留文本并转 interrupted', async () => {
    const h = harness()
    h.execute.mockReturnValue({
      events: (async function* () {
        yield { type: 'assistant/started', itemId: 'a' }
        yield { type: 'assistant/text-delta', itemId: 'a', delta: '部分内容' }
        yield settled()
      })(),
      finished: Promise.resolve(),
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('interrupted')
    expect(h.state.items.at(-1)?.payload).toEqual({
      type: 'assistant_message',
      status: 'interrupted',
      text: '部分内容',
    })
  })

  test('有可信等待及解除依据才能先等待再运行', async () => {
    const h = harness()
    const verify = mock(
      async (): Promise<RuntimeResult<null>> => ({ ok: true, value: null }),
    )
    h.dependencies.verifyWait = verify
    h.execute.mockReturnValue({
      events: (async function* () {
        yield { type: 'status', status: 'waiting_remote' }
        yield { type: 'status', status: 'running' }
        yield settled()
      })(),
      finished: Promise.resolve(),
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(verify).toHaveBeenCalledTimes(2)
    expect(h.state.turns[0]?.status).toBe('completed')
    expect(
      h.state.events.filter((event) => event.type === 'turn/started'),
    ).toHaveLength(1)
  })

  test('文本容量按 UTF-16 计数，超限后的已提交部分仍保留', async () => {
    const h = harness()
    h.dependencies.limits = {
      ...h.dependencies.limits,
      maxAssistantTextLength: 2,
    }
    h.execute.mockReturnValue({
      events: (async function* () {
        yield { type: 'assistant/started', itemId: 'a' }
        yield { type: 'assistant/text-delta', itemId: 'a', delta: '😀' }
        yield { type: 'assistant/text-delta', itemId: 'a', delta: 'x' }
        yield settled()
      })(),
      finished: Promise.resolve(),
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.state.items.at(-1)?.payload).toMatchObject({
      text: '😀',
      status: 'interrupted',
    })
    expect(h.state.turns[0]?.status).toBe('interrupted')
  })

  test('容量不足拒绝新接纳，停止只控制本模块而不关闭 Driver 实例', async () => {
    const h = harness()
    h.dependencies.limits = { ...h.dependencies.limits, maxOwnedTurns: 1 }
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    expect(
      await c.facade.startTurn(caller(), {
        ...params(),
        clientRequestId: 'second',
      }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    c.owner.stop()
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(Object.keys(c.facade).sort()).toEqual([
      'interruptTurn',
      'readTurn',
      'startTurn',
    ])
  })
})

describe('TurnController 期限和故障注入', () => {
  test('取消后的迟到等待状态不能覆盖取消，也不补造等待依据', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    await c.facade.interruptTurn(caller(), {
      threadId: 'thread-1',
      turnId: 'turn-1',
    })
    run.push({ type: 'status', status: 'waiting_approval' })
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('cancelled')
    expect(
      h.state.events.some(
        (event) =>
          event.type === 'turn/status_changed' &&
          event.payload.turn.status === 'waiting_approval',
      ),
    ).toBe(false)
  })

  test('已确认 Driver 退出后在收尾核对期间取消，不再创建控制调用', async () => {
    const h = harness()
    const gate = deferred()
    h.verifySettlement.mockImplementation(async () => {
      await gate.promise
      return { ok: true, value: null }
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.verifySettlement.mock.calls.length === 1)
    expect(
      await c.facade.interruptTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({ ok: true, value: { status: 'cancelling' } })
    expect(h.interrupt).not.toHaveBeenCalled()
    gate.resolve()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })
  test('期限到达先撤销本轮资格，再监督退出与取消结算', async () => {
    const h = harness()
    h.selected.deadlineAt = 2000
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    expect(h.timers[0]?.at).toBe(2000)
    h.now.mockReturnValue(2000)
    h.timers[0]?.callback()
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(true)
    await until(() => h.state.turns[0]?.status === 'cancelling')
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('cancelled')
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(1)
  })

  test('墙钟倒退或提前唤醒重新调度，不提前取消', async () => {
    const h = harness()
    h.selected.deadlineAt = 2000
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    h.now.mockReturnValue(500)
    h.timers[0]?.callback()
    expect(h.timers).toHaveLength(2)
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(false)
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('completed')
    expect(h.state.turns[0]?.completedAt).toBeGreaterThanOrEqual(1000)
    expect(h.timers[1]?.cancel).toHaveBeenCalledTimes(1)
  })

  test('计时器释放失败保留 owner，明确复核后才可释放槽位', async () => {
    const h = harness()
    h.selected.deadlineAt = 2000
    const gate = deferred()
    h.authorizeDispatch.mockImplementationOnce(async () => {
      await gate.promise
      return { ok: true, value: null }
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    h.timers[0]?.cancel.mockImplementationOnce(() => {
      throw new Error('释放失败')
    })
    gate.resolve()
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少计时器 owner')
    expect(pending.settlementBlocked).toBe(true)
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    await c.owner.retrySettlement(pending.target)
    expect(c.owner.inspect()).toEqual([])
    expect(h.execute).toHaveBeenCalledTimes(1)
  })

  test('构造计时器抛错时不执行 Driver', async () => {
    const h = harness()
    h.selected.deadlineAt = 2000
    h.dependencies.scheduleDeadline = () => {
      throw new Error('调度失败')
    }
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.state.turns[0]?.status).toBe('interrupted')
  })

  test('execute 返回句柄前抛错仍须领域确认，不伪造正常完成', async () => {
    const h = harness()
    let wasRegistered = false
    h.execute.mockImplementation(() => {
      wasRegistered = !!h.scopes.resolve(firstScope)
      throw new Error('准备失败')
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    expect(h.verifySettlement).toHaveBeenCalledWith(
      expect.objectContaining({ dispatched: true, report: null }),
    )
    expect(h.state.turns[0]?.status).toBe('interrupted')
    expect(h.execute).toHaveBeenCalledTimes(1)
    expect(wasRegistered).toBe(true)
    expect(h.scopes.resolve(firstScope)).toBeUndefined()
  })

  test('取消控制调用未退出时也保留 owner，观察超时不丢句柄', async () => {
    const h = harness()
    const run = channel()
    const control = deferred()
    h.execute.mockReturnValue(run.run)
    h.interrupt.mockImplementation(async () => {
      await control.promise
      return 'requested'
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    await c.facade.interruptTurn(caller(), {
      threadId: 'thread-1',
      turnId: 'turn-1',
    })
    run.push(settled())
    run.close()
    run.exit.resolve()
    await until(() => c.owner.inspect()[0]?.controlPending === true)
    expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    control.resolve()
    await c.owner.wait()
    expect(c.owner.inspect()).toEqual([])
  })

  test('并发重复中断合并本轮控制调用，stop 保持幂等', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    await Promise.all(
      Array.from({ length: 8 }, () =>
        c.facade.interruptTurn(caller(), {
          threadId: 'thread-1',
          turnId: 'turn-1',
        }),
      ),
    )
    c.owner.stop()
    c.owner.stop()
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(h.interrupt).toHaveBeenCalledTimes(1)
    expect(
      h.state.events.filter(
        (event) =>
          event.type === 'turn/status_changed' &&
          event.payload.turn.status === 'cancelling',
      ),
    ).toHaveLength(1)
  })

  test('明确写失败与提交未知分开；新的收尾事务不重跑旧回调', async () => {
    const h = harness()
    const observed = observeTurns(h)
    h.authorizeDispatch.mockImplementationOnce(async () => {
      h.control.mode = 'failed'
      return { ok: true, value: null }
    })
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少失败记录')
    expect(pending).toMatchObject({
      commitPending: false,
      settlementBlocked: true,
    })
    expect(h.execute).not.toHaveBeenCalled()
    expect(await observed()).toEqual([])
    h.control.mode = 'committed'
    await c.owner.retrySettlement(pending.target)
    expect(h.state.turns[0]?.status).toBe('interrupted')
    expect(await observed()).toEqual(
      h.state.events.filter((e) => e.type === 'turn/settled'),
    )
    expect(
      h.state.events.filter((event) => event.type === 'turn/started'),
    ).toHaveLength(0)
  })

  test('取消写入明确失败不能返回 cancelling 或提交未知', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    h.control.mode = 'failed'
    expect(
      await c.facade.interruptTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(c.owner.inspect()[0]?.commitPending).toBe(false)
    h.control.mode = 'committed'
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })

  test('取消写入未知核对成功后保持显式取消语义', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    h.control.mode = 'indeterminate'
    h.control.commitUnknown = true
    expect(
      await c.facade.interruptTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'RESULT_INDETERMINATE' } },
    })
    run.push(settled())
    run.close()
    run.exit.resolve()
    await c.owner.wait()
    const pending = c.owner.inspect()[0]
    if (!pending) throw new Error('缺少取消批次')
    h.control.mode = 'committed'
    expect(await c.owner.reconcileCommit(pending.target)).toBe(true)
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })

  test.each(['host', 'profile', 'authorization'] as const)(
    '收尾范围 %s 不匹配时不写入或放行',
    async (field) => {
      const h = harness()
      const valid = await h.resolveOwnerScope()
      const changed = {
        host: { ...valid, hostEpoch: 'other-host' },
        profile: {
          ...valid,
          principal: { ...valid.principal, profileId: 'other-profile' },
        },
        authorization: {
          ...valid,
          authorization: { ...valid.authorization, scopeId: '' },
        },
      }[field]
      h.resolveOwnerScope.mockResolvedValue(changed)
      const c = h.create()
      await c.facade.startTurn(caller(), params())
      await c.owner.wait()
      expect(h.execute).not.toHaveBeenCalled()
      expect(c.owner.inspect()).toMatchObject([
        { settlementBlocked: true, commitPending: false },
      ])
      expect(h.state.snapshot?.activeTurnId).toBe('turn-1')
    },
  )

  test('未决接纳在 wait 中单独返回，不能误判已排空', async () => {
    const h = harness()
    h.control.mode = 'indeterminate'
    const c = h.create()
    await c.facade.startTurn(caller(), params())
    c.owner.stop()
    const report = await c.owner.wait()
    expect(report).toMatchObject({
      accepting: false,
      preparing: 0,
      executions: [],
    })
    expect(report.admissions).toHaveLength(1)
  })

  test('严格读取选项不执行 getter', async () => {
    const h = harness()
    const c = h.create()
    const getter = mock(() => new AbortController().signal)
    const options = Object.defineProperty({}, 'signal', {
      get: getter,
      enumerable: true,
    })
    await expect(
      c.facade.readTurn(
        caller(),
        { threadId: 'thread-1', turnId: 'turn-1' },
        options,
      ),
    ).rejects.toThrow('只接受原生 signal')
    expect(getter).not.toHaveBeenCalled()
  })

  test.each([0, -1, Number.NaN, Infinity, 1.5])(
    '拒绝非法 owner 容量 %s',
    (value) => {
      const h = harness()
      h.dependencies.limits = { ...h.dependencies.limits, maxOwnedTurns: value }
      expect(() => h.create()).toThrow()
    },
  )

  test('没有本地 owner 的活跃 Turn 只允许读取，不能复活或泛取消', async () => {
    const h = harness()
    const run = channel()
    h.execute.mockReturnValue(run.run)
    const first = h.create()
    await first.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    const other = h.create()
    expect(
      await other.facade.interruptTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(h.interrupt).not.toHaveBeenCalled()
    run.push(settled())
    run.close()
    run.exit.resolve()
    await first.owner.wait()
  })
})
