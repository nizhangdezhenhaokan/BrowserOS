import { describe, expect, mock, test } from 'bun:test'
import type {
  HarnessPersistence,
  PersistedTurnAdmission,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type {
  TurnSnapshot,
  TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import { projectEvent } from '../../src/events/project-event'
import {
  type CommitReconciliationDependencies,
  createCommitReconciliation,
} from '../../src/persistence/commit-reconciliation'
import type { TurnAdmissionPending } from '../../src/runtime/turn-admission'

/** 测试只改写有限夹具；生产类型仍保持嵌套只读，不处理原生句柄。 */
type Mutable<T> = T extends readonly (infer I)[]
  ? Mutable<I>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T

/** 当前可信 owner 显式提供范围，不从待核对记录的历史授权构造它。 */
function scope(): PersistenceScope {
  return {
    hostEpoch: 'host-1',
    principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    authorization: {
      scopeId: 'current-storage-scope',
      policyRevision: 'current-policy',
    },
    access: 'read',
  }
}
function pending(): Mutable<TurnAdmissionPending> {
  return {
    hostEpoch: 'host-1',
    principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    request: {
      threadId: 'thread-1',
      clientRequestId: 'request-1',
      input: [{ type: 'text', text: ' 输入 😀 ' }],
    },
    proposedExecution: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      agentInstanceId: 'instance-1',
    },
  }
}

/** 持久记录形状来自现有接纳契约，不提供 live signal、资源或可执行 Driver。 */
function admission(): Mutable<PersistedTurnAdmission> {
  const locator = pending()
  return {
    request: locator.request,
    receipt: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      status: 'created',
      acceptedSeq: 2,
    },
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
    context: {
      hostEpoch: locator.hostEpoch,
      principal: locator.principal,
      execution: locator.proposedExecution,
      lineage: { type: 'root' },
      authorization: {
        scopeId: 'historical-execution-scope',
        policyRevision: 'historical-policy',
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
      deadlineAt: null,
    },
  }
}

/** 真实 projector 生成九态公共前态，接纳凭据始终保留 seq=2 与 created。 */
function fixture(status: TurnStatus = 'created') {
  const thread = {
    profileId: 'profile-1',
    threadId: 'thread-1',
    agentDefinitionId: 'agent-1',
    driver: 'native-loop',
    title: '',
    archived: false,
    origin: { type: 'root' },
    createdAt: 100,
    updatedAt: 100,
  }
  const turn = {
    threadId: 'thread-1',
    turnId: 'turn-1',
    clientRequestId: 'request-1',
    driver: 'native-loop',
    status: 'created',
    acceptedSeq: 2,
    createdAt: 1000,
    startedAt: null,
    completedAt: null,
    error: null,
  }
  const events: HarnessLifecycleEvent[] = [
    HarnessLifecycleEventSchema.parse({
      schemaVersion: 1,
      eventId: 'event-1',
      profileId: 'profile-1',
      threadId: 'thread-1',
      seq: 1,
      occurredAt: '2026-11-14T00:00:00.000Z',
      type: 'thread/created',
      payload: { thread },
    }),
    HarnessLifecycleEventSchema.parse({
      schemaVersion: 1,
      eventId: 'event-2',
      profileId: 'profile-1',
      threadId: 'thread-1',
      turnId: 'turn-1',
      seq: 2,
      occurredAt: '2026-11-14T00:00:01.000Z',
      type: 'turn/created',
      payload: { turn },
    }),
    HarnessLifecycleEventSchema.parse({
      schemaVersion: 1,
      eventId: 'event-3',
      profileId: 'profile-1',
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      seq: 3,
      occurredAt: '2026-11-14T00:00:01.000Z',
      type: 'item/created',
      payload: {
        item: {
          profileId: 'profile-1',
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'item-1',
          createdSeq: 3,
          lastSeq: 3,
          createdAt: 1000,
          updatedAt: 1000,
          payload: { type: 'user_message', content: pending().request.input },
        },
      },
    }),
  ]
  if (status !== 'created') {
    events.push(
      HarnessLifecycleEventSchema.parse({
        ...events[1],
        eventId: 'event-4',
        seq: 4,
        type: 'turn/started',
        payload: { turn: { ...turn, status: 'running', startedAt: 1001 } },
      }),
    )
    if (status !== 'running') {
      // cancelled 必须经过已接纳取消，夹具也遵守真实纯状态规则。
      if (status === 'cancelled') {
        events.push(
          HarnessLifecycleEventSchema.parse({
            ...events[1],
            eventId: 'event-5',
            seq: 5,
            type: 'turn/status_changed',
            payload: {
              turn: { ...turn, status: 'cancelling', startedAt: 1001 },
            },
          }),
        )
      }
      const seq = events.length + 1
      const terminal = [
        'completed',
        'failed',
        'cancelled',
        'interrupted',
      ].includes(status)
      events.push(
        HarnessLifecycleEventSchema.parse({
          ...events[1],
          eventId: `event-${seq}`,
          seq,
          type: terminal ? 'turn/settled' : 'turn/status_changed',
          payload: {
            turn: {
              ...turn,
              status,
              startedAt: 1001,
              completedAt: terminal ? 1002 : null,
              error:
                status === 'failed'
                  ? { code: 'FAILED', message: '已记录失败' }
                  : null,
            },
          },
        }),
      )
    }
  }
  const first = events[0]
  if (first === undefined) throw new Error('缺少创建事实')
  let checkpoint = projectEvent(null, first)
  for (const event of events.slice(1))
    checkpoint = projectEvent(checkpoint, event)
  const projectedTurn = checkpoint.turns[0]
  if (projectedTurn === undefined) throw new Error('缺少测试 Turn')
  return {
    admission: admission() as Mutable<PersistedTurnAdmission> | null,
    thread: structuredClone(checkpoint.snapshot) as ThreadSnapshot | null,
    turn: {
      turn: structuredClone(projectedTurn),
      throughSeq: checkpoint.snapshot.throughSeq,
    } as TurnSnapshot | null,
    events,
  }
}

/** 禁止消费其余仓储；提交核对不能读检查点、完整历史或尝试写入。 */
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
type Step = 'admission' | 'thread' | 'turn' | 'event'

/** 只读快照替身；不实现 SQLite、fencing、权限后端或原写事务退出确认。 */
function harness(status: TurnStatus = 'created') {
  const state = fixture(status)
  const control = {
    version: 1,
    faultAt: null as Step | null,
    fault: new Error('读取失败'),
    beforeStep: undefined as ((step: Step) => Promise<void>) | undefined,
    afterRead: undefined as (() => void) | undefined,
    mutatePage: undefined as
      | ((page: Record<string, unknown>) => void)
      | undefined,
    repeatWork: false,
    skipWork: false,
    replaceReturn: false,
  }
  const calls = {
    reads: 0,
    steps: [] as Step[],
    scopes: [] as PersistenceScope[],
    options: [] as (PersistenceOperationOptions | undefined)[],
    windows: [] as unknown[],
  }
  const read: HarnessPersistence['read'] = async (
    inputScope,
    work,
    options,
  ) => {
    calls.reads++
    calls.scopes.push(inputScope)
    calls.options.push(options)
    const snapshot = structuredClone(state)
    async function step(name: Step) {
      calls.steps.push(name)
      await control.beforeStep?.(name)
      if (control.faultAt === name) throw control.fault
    }
    const view: PersistenceReadView = {
      projectorVersion: control.version,
      admissions: {
        find: async (threadId, requestId) => {
          expect([threadId, requestId]).toEqual(['thread-1', 'request-1'])
          await step('admission')
          return snapshot.admission
        },
      },
      threads: {
        read: async (threadId) => {
          expect(threadId).toBe('thread-1')
          await step('thread')
          return snapshot.thread
        },
        list: unused,
      },
      turns: {
        read: async (threadId, turnId) => {
          expect([threadId, turnId]).toEqual(['thread-1', 'turn-1'])
          await step('turn')
          return snapshot.turn
        },
      },
      events: {
        read: async (request) => {
          calls.windows.push(structuredClone(request))
          await step('event')
          const throughSeq = request.throughSeq ?? snapshot.events.length
          const page = {
            profileId: 'profile-1',
            threadId: 'thread-1',
            afterSeq: request.afterSeq,
            throughSeq,
            events: snapshot.events.filter(
              (e) => e.seq > request.afterSeq && e.seq <= throughSeq,
            ),
            nextAfterSeq: null,
          }
          control.mutatePage?.(page)
          return page
        },
      },
      items: { read: unused, history: unused },
      // 本用例不访问私有模型记录。
      modelAttempts: { read: unused, history: unused, remainingBudget: unused },
      contextCompactions: { read: unused, list: unused },
      toolInvocations: { read: unused, evidence: unused },
      toolApprovals: { read: unused },
      checkpoints: { latest: unused },
    }
    if (control.skipWork) throw control.fault
    const result = await work(view)
    if (control.repeatWork) await work(view)
    control.afterRead?.()
    // 端口的返回值不能替换回调内已经捕获的证据。
    return control.replaceReturn ? (undefined as typeof result) : result
  }
  const dependencies: CommitReconciliationDependencies = {
    hostEpoch: 'host-1',
    persistence: { read },
  }
  return {
    state,
    control,
    calls,
    dependencies,
    service: () => createCommitReconciliation(dependencies),
    reconcile: (
      input = pending(),
      currentScope = scope(),
      options?: PersistenceOperationOptions,
    ) =>
      createCommitReconciliation(dependencies).reconcileTurnAdmission(
        currentScope,
        input,
        options,
      ),
  }
}

describe('一次一致快照的正面证据', () => {
  test.each([
    'created',
    'running',
    'waiting_approval',
    'waiting_remote',
    'cancelling',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
  ] as const)(
    '当前状态 %s 不改变原 created 接纳凭据，也不恢复执行',
    async (status) => {
      const h = harness(status)
      const result = await h.reconcile()
      expect(result).toMatchObject({
        status: 'confirmed',
        attempt: 'matched',
        evidence: {
          receipt: { status: 'created', acceptedSeq: 2 },
          turn: { turn: { status } },
          execution: pending().proposedExecution,
        },
      })
      expect(result).not.toHaveProperty('context')
      if (result.status !== 'confirmed') throw new Error('缺少证据')
      expect(Object.keys(result.evidence).sort()).toEqual([
        'execution',
        'receipt',
        'thread',
        'turn',
      ])
      expect(result.evidence.turn.throughSeq).toBe(
        result.evidence.thread.throughSeq,
      )
      expect(h.calls.reads).toBe(1)
      expect(h.calls.steps).toEqual(['admission', 'thread', 'turn', 'event'])
      expect(h.calls.windows).toEqual([
        { threadId: 'thread-1', afterSeq: 1, throughSeq: 2 },
      ])
    },
  )
  test.each(['host', 'subject', 'thread', 'turn', 'instance'] as const)(
    '比较真实尝试归属：%s',
    async (kind) => {
      const h = harness()
      const input = pending()
      if (kind === 'host') input.hostEpoch = 'old-host'
      if (kind === 'subject') input.principal.subjectId = 'other-subject'
      if (kind === 'turn') input.proposedExecution.turnId = 'other-turn'
      if (kind === 'instance')
        input.proposedExecution.agentInstanceId = 'other-instance'
      if (kind === 'thread') {
        input.proposedExecution.threadId = 'other-thread'
        await expect(h.reconcile(input)).rejects.toThrow('Thread 不一致')
      } else {
        expect(await h.reconcile(input)).toMatchObject({
          status: 'confirmed',
          attempt: 'other',
        })
      }
    },
  )
  test('跨 Host 恢复使用当前 scope，历史 Host 仅用于比较原尝试', async () => {
    const h = harness()
    const deps = { ...h.dependencies, hostEpoch: 'new-host' }
    const currentScope = {
      ...scope(),
      hostEpoch: 'new-host',
      principal: { profileId: 'profile-1', subjectId: 'cleanup-owner' },
    }
    const result = await createCommitReconciliation(
      deps,
    ).reconcileTurnAdmission(currentScope, pending())
    expect(result).toMatchObject({ status: 'confirmed', attempt: 'matched' })
    expect(h.calls.scopes[0]).toEqual(currentScope)
    expect(result).not.toHaveProperty('authorization')
  })
  test.each(['read', 'write'] as const)(
    '显式 %s 范围均只消费 read 端口',
    async (access) => {
      const h = harness()
      expect(
        (await h.reconcile(pending(), { ...scope(), access })).status,
      ).toBe('confirmed')
      expect(h.calls.scopes[0]?.access).toBe(access)
    },
  )
  test('终态 Turn 可与另一个活跃 Turn 共存，不能误把新槽位当作原执行', async () => {
    const h = harness('completed')
    if (h.state.thread === null) throw new Error('缺少 Thread')
    h.state.thread.activeTurnId = 'next-turn'
    expect((await h.reconcile()).status).toBe('confirmed')
  })
  test('同请求属性顺序不同仍匹配，预算不读取最新默认值', async () => {
    const h = harness()
    const input = pending()
    if (h.state.admission === null) throw new Error('缺少接纳')
    h.state.admission.request.budget = { maxSteps: 0, maxToolCalls: 1 }
    input.request.budget = { maxToolCalls: 1, maxSteps: 0 }
    expect((await h.reconcile(input)).status).toBe('confirmed')
  })
  test('不查最新模型/Driver 可用性，不要求检查点位于当前头', async () => {
    const h = harness()
    if (h.state.admission === null) throw new Error('缺少接纳')
    h.state.admission.configuration.revision = 'historical-config'
    expect((await h.reconcile()).status).toBe('confirmed')
    expect(h.calls.steps).toEqual(['admission', 'thread', 'turn', 'event'])
  })
  test('ACP 历史接纳只核对固定选择归属，不接入外部 Agent', async () => {
    const h = harness()
    const data = h.state.admission
    if (data === null || h.state.thread === null || h.state.turn === null)
      throw new Error('缺少测试前态')
    data.configuration.driver = {
      kind: 'acp',
      capabilities: data.configuration.driver.capabilities,
      acp: { agentId: 'external-agent', revision: 'historical-acp' },
    }
    h.state.thread.thread.driver = 'acp'
    h.state.turn.turn.driver = 'acp'
    for (const event of h.state.events) {
      if (event.type === 'turn/created') event.payload.turn.driver = 'acp'
    }
    expect((await h.reconcile()).status).toBe('confirmed')
  })
  test('没有执行一致快照回调就不能提供确认结果', async () => {
    const service = createCommitReconciliation({
      hostEpoch: 'host-1',
      persistence: {
        read: async () => undefined as never,
      },
    })
    await expect(
      service.reconcileTurnAdmission(scope(), pending()),
    ).rejects.toThrow('一致读取回调')
  })
  test('返回的证据与定位独立冻结，输入和后端对象保留可变性', async () => {
    const h = harness()
    const input = pending()
    const currentScope = scope()
    const result = await h.reconcile(input, currentScope)
    input.request.input[0] = { type: 'text', text: '改写' }
    expect(result.pending.request.input[0]?.text).toBe(' 输入 😀 ')
    expect(Object.isFrozen(result.pending.proposedExecution)).toBe(true)
    expect(Object.isFrozen(input)).toBe(false)
    expect(Object.isFrozen(currentScope)).toBe(false)
    expect(Object.isFrozen(h.state.thread)).toBe(false)
    if (result.status !== 'confirmed') throw new Error('缺少证据')
    expect(Object.isFrozen(result.evidence.turn.turn)).toBe(true)
  })
  test('一个 read 快照不会在四次仓储读取之间跟随后台新状态漂移', async () => {
    const h = harness()
    h.control.beforeStep = async (name) => {
      if (name === 'thread') Object.assign(h.state, fixture('completed'))
    }
    const result = await h.reconcile()
    expect(result).toMatchObject({
      status: 'confirmed',
      evidence: {
        turn: { turn: { status: 'created' } },
        thread: { throughSeq: 3 },
      },
    })
    expect(h.state.turn?.turn.status).toBe('completed')
  })
  test('端口不能在回调结束后替换已校验证据', async () => {
    const h = harness()
    h.control.replaceReturn = true
    expect((await h.reconcile()).status).toBe('confirmed')
  })
})

describe('未观察到、冲突与未决保留', () => {
  test('查不到原键仅返回 pending，不读其他投影、不产生回滚或可重试许可', async () => {
    const h = harness()
    h.state.admission = null
    const result = await h.reconcile()
    expect(result).toEqual({
      status: 'pending',
      pending: pending(),
      reason: 'not-observed',
    })
    expect(h.calls.steps).toEqual(['admission'])
    expect(result).not.toHaveProperty('retryable')
    expect(result).not.toHaveProperty('evidence')
  })
  test('多次 null 仍为 pending，随后记录可见才确认，不内置轮询或缓存负面结论', async () => {
    const h = harness()
    h.state.admission = null
    expect((await h.reconcile()).status).toBe('pending')
    expect((await h.reconcile()).status).toBe('pending')
    expect(h.calls.reads).toBe(2)
    h.state.admission = admission()
    expect((await h.reconcile()).status).toBe('confirmed')
    expect(h.calls.reads).toBe(3)
  })
  test.each(['text', 'input-order', 'budget-absent', 'budget-value'] as const)(
    '同键不同完整请求：%s',
    async (kind) => {
      const h = harness()
      const input = pending()
      if (kind === 'text')
        input.request.input[0] = { type: 'text', text: '输入 😀' }
      if (kind === 'input-order')
        input.request.input.unshift({ type: 'text', text: '第二段' })
      if (kind === 'budget-absent') input.request.budget = {}
      if (kind === 'budget-value') input.request.budget = { maxSteps: 1 }
      const result = await h.reconcile(input)
      expect(result).toMatchObject({
        status: 'conflict',
        error: { data: { code: 'REQUEST_ID_CONFLICT', retryable: false } },
        evidence: { receipt: admission().receipt },
      })
      expect(result).not.toHaveProperty('context')
      expect(h.calls.steps).toEqual(['admission', 'thread', 'turn', 'event'])
    },
  )
  test.each(['admission', 'thread', 'turn', 'event'] as const)(
    '读取 %s 失败原样抛出，不证明接纳失败/回滚',
    async (step) => {
      const h = harness()
      h.control.faultAt = step
      const input = pending()
      await expect(h.reconcile(input)).rejects.toBe(h.control.fault)
      expect(input).toEqual(pending())
      expect(h.calls.reads).toBe(1)
    },
  )
  test('读取收尾异常不改写权威记录，也不缓存已解决状态', async () => {
    const h = harness()
    h.control.afterRead = () => {
      throw h.control.fault
    }
    await expect(h.reconcile()).rejects.toBe(h.control.fault)
    h.control.afterRead = undefined
    expect((await h.reconcile()).status).toBe('confirmed')
    expect(h.calls.reads).toBe(2)
  })
})

describe('证据缺失或矛盾不能确认提交', () => {
  test.each([
    'thread-null',
    'turn-null',
    'thread-profile',
    'thread-id',
    'agent',
    'driver',
    'origin',
    'thread-prefix',
    'turn-id',
    'turn-thread',
    'turn-request',
    'turn-sequence',
    'turn-driver',
    'turn-prefix',
    'active-slot',
    'fixed-createdAt',
  ] as const)('拒绝不一致投影：%s', async (kind) => {
    const h = harness()
    const thread = h.state.thread
    const turn = h.state.turn
    if (thread === null || turn === null) throw new Error('缺少测试前态')
    const corrupt = {
      'thread-null': () => {
        h.state.thread = null
      },
      'turn-null': () => {
        h.state.turn = null
      },
      'thread-profile': () => {
        thread.thread.profileId = 'other'
      },
      'thread-id': () => {
        thread.thread.threadId = 'other'
      },
      agent: () => {
        thread.thread.agentDefinitionId = 'other'
      },
      driver: () => {
        thread.thread.driver = 'acp'
      },
      origin: () => {
        thread.thread.origin = {
          type: 'delegation',
          delegationId: 'd',
          parentThreadId: 'parent',
        }
      },
      'thread-prefix': () => {
        thread.throughSeq = 1
      },
      'turn-id': () => {
        turn.turn.turnId = 'other'
      },
      'turn-thread': () => {
        turn.turn.threadId = 'other'
      },
      'turn-request': () => {
        turn.turn.clientRequestId = 'other'
      },
      'turn-sequence': () => {
        turn.turn.acceptedSeq = 3
      },
      'turn-driver': () => {
        turn.turn.driver = 'acp'
      },
      'turn-prefix': () => {
        turn.throughSeq = 4
      },
      'active-slot': () => {
        thread.activeTurnId = null
      },
      'fixed-createdAt': () => {
        turn.turn.createdAt = 999
      },
    }
    corrupt[kind]()
    await expect(h.reconcile()).rejects.toThrow()
  })
  test('终态记录不能继续占自己的活跃槽位', async () => {
    const h = harness('completed')
    if (h.state.thread === null) throw new Error('缺少 Thread')
    h.state.thread.activeTurnId = 'turn-1'
    await expect(h.reconcile()).rejects.toThrow('活跃槽位')
  })
  test.each([
    'key',
    'profile',
    'configuration-profile',
    'receipt-thread',
    'receipt-sequence',
    'execution-thread',
    'execution-turn',
    'instance',
    'lineage',
  ] as const)('拒绝损坏接纳关联：%s', async (kind) => {
    const h = harness()
    const data = h.state.admission
    if (data === null) throw new Error('缺少接纳')
    if (kind === 'key') data.request.clientRequestId = 'other'
    if (kind === 'profile') data.context.principal.profileId = 'other'
    if (kind === 'configuration-profile') data.configuration.profileId = 'other'
    if (kind === 'receipt-thread') data.receipt.threadId = 'other'
    if (kind === 'receipt-sequence') data.receipt.acceptedSeq = 1
    if (kind === 'execution-thread') data.context.execution.threadId = 'other'
    if (kind === 'execution-turn') data.context.execution.turnId = 'other'
    if (kind === 'instance') data.context.execution.agentInstanceId = ''
    if (kind === 'lineage')
      Object.assign(data.context.lineage, { type: 'delegation' })
    await expect(h.reconcile()).rejects.toThrow()
    expect(h.calls.steps).toEqual(['admission'])
  })
  test.each([
    'missing',
    'upper',
    'lower',
    'profile',
    'thread',
    'cursor',
    'duplicate',
    'event-type',
    'event-turn',
    'event-fixed',
  ] as const)('拒绝接纳事实/窗口异常：%s', async (kind) => {
    const h = harness()
    h.control.mutatePage = (page) => {
      const events = page.events as HarnessLifecycleEvent[]
      const event = events[0]
      if (event === undefined) throw new Error('缺少接纳事实')
      const corrupt = {
        missing: () => {
          page.events = []
        },
        upper: () => {
          page.throughSeq = 3
        },
        lower: () => {
          page.afterSeq = 0
        },
        profile: () => {
          page.profileId = 'other'
        },
        thread: () => {
          page.threadId = 'other'
        },
        cursor: () => {
          page.nextAfterSeq = 2
        },
        duplicate: () => {
          page.events = [event, event]
        },
        'event-type': () => {
          Object.assign(event, { type: 'turn/started' })
        },
        'event-turn': () => {
          Object.assign(event, { turnId: 'other' })
        },
        'event-fixed': () => {
          if (event.type === 'turn/created') event.payload.turn.createdAt = 999
        },
      }
      corrupt[kind]()
    }
    await expect(h.reconcile()).rejects.toThrow()
  })
  test('未知公共投影版本不会按当前算法核对', async () => {
    const h = harness()
    h.control.version = 2
    await expect(h.reconcile()).rejects.toThrow('投影版本')
    expect(h.calls.steps).toEqual([])
  })
})

describe('严格捕获、当前权限与独立查询取消', () => {
  test.each([
    'scope-host',
    'scope-profile',
    'scope-subject',
    'scope-policy',
    'scope-access',
    'pending-id',
    'pending-extra',
    'pending-hidden',
    'pending-prototype',
    'pending-sparse',
  ] as const)('越界输入在访问仓储前拒绝：%s', async (kind) => {
    const h = harness()
    const input = pending()
    const currentScope = scope() as Mutable<PersistenceScope>
    if (kind === 'scope-host') currentScope.hostEpoch = 'old-host'
    if (kind === 'scope-profile') currentScope.principal.profileId = 'other'
    if (kind === 'scope-subject') currentScope.principal.subjectId = ''
    if (kind === 'scope-policy') currentScope.authorization.policyRevision = ''
    if (kind === 'scope-access')
      Object.assign(currentScope, { access: 'execute' })
    if (kind === 'pending-id') input.proposedExecution.agentInstanceId = ''
    if (kind === 'pending-extra') Object.assign(input, { signal: 'pretend' })
    if (kind === 'pending-hidden')
      Object.defineProperty(input, 'secret', { value: 1 })
    if (kind === 'pending-prototype')
      Object.setPrototypeOf(input, { inherited: true })
    if (kind === 'pending-sparse') input.request.input.length = 2
    await expect(h.reconcile(input, currentScope)).rejects.toThrow()
    expect(h.calls.reads).toBe(0)
  })
  test.each(['pending', 'scope', 'options'] as const)(
    'getter 不执行：%s',
    async (kind) => {
      const h = harness()
      const input = pending()
      const currentScope = scope()
      const options = {}
      const getter = mock(() => 'other')
      const value =
        kind === 'pending' ? input : kind === 'scope' ? currentScope : options
      Object.defineProperty(
        value,
        kind === 'options' ? 'signal' : 'hostEpoch',
        { get: getter, enumerable: true },
      )
      await expect(h.reconcile(input, currentScope, options)).rejects.toThrow()
      expect(getter).not.toHaveBeenCalled()
      expect(h.calls.reads).toBe(0)
    },
  )
  test('后端接纳 DTO 的 getter 不执行', async () => {
    const h = harness()
    const getter = mock(() => pending().request)
    if (h.state.admission === null) throw new Error('缺少接纳')
    // 替身的快照克隆会读取 getter，因此直接替换 read 才能检验消费者的边界。
    const value = admission()
    Object.defineProperty(value, 'request', { get: getter, enumerable: true })
    const read: HarnessPersistence['read'] = async (_scope, work) =>
      work({
        projectorVersion: 1,
        admissions: { find: async () => value },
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
      })
    const service = createCommitReconciliation({
      hostEpoch: 'host-1',
      persistence: { read },
    })
    await expect(
      service.reconcileTurnAdmission(scope(), pending()),
    ).rejects.toThrow()
    expect(getter).not.toHaveBeenCalled()
  })
  test('跨 await 使用捕获后的请求与当前范围，不读取外部改写', async () => {
    const h = harness()
    const input = pending()
    const currentScope = scope() as Mutable<PersistenceScope>
    const gate = deferred()
    const entered = deferred()
    h.control.beforeStep = async (name) => {
      if (name === 'admission') {
        entered.resolve()
        await gate.promise
      }
    }
    const run = h.reconcile(input, currentScope)
    await entered.promise
    input.request.clientRequestId = 'changed'
    currentScope.principal.profileId = 'changed'
    gate.resolve()
    const result = await run
    expect(result.status).toBe('confirmed')
    expect(result.pending.request.clientRequestId).toBe('request-1')
    expect(h.calls.scopes[0]?.principal.profileId).toBe('profile-1')
  })
  test.each(['admission', 'thread', 'turn', 'event'] as const)(
    '查询在 %s 等待中取消须等待读取收尾，不操作 Turn',
    async (step) => {
      const h = harness()
      const controller = new AbortController()
      const entered = deferred()
      const gate = deferred()
      h.control.beforeStep = async (name) => {
        if (name === step) {
          entered.resolve()
          await gate.promise
        }
      }
      let settled = false
      const run = h
        .reconcile(pending(), scope(), { signal: controller.signal })
        .finally(() => {
          settled = true
        })
      await entered.promise
      controller.abort(new Error('取消核对'))
      await Promise.resolve()
      expect(settled).toBe(false)
      gate.resolve()
      await expect(run).rejects.toThrow('取消核对')
      expect(h.state.turn?.turn.status).toBe('created')
      expect(h.calls.options[0]?.signal).toBe(controller.signal)
      expect(Object.isFrozen(controller.signal)).toBe(false)
    },
  )
  test('查询前取消不访问后端，之后仍能用独立查询重新核对', async () => {
    const h = harness()
    const controller = new AbortController()
    controller.abort(new Error('取消'))
    await expect(
      h.reconcile(pending(), scope(), { signal: controller.signal }),
    ).rejects.toThrow('取消')
    expect(h.calls.reads).toBe(0)
    expect((await h.reconcile()).status).toBe('confirmed')
  })
  test('查询收尾取消不变更权威提交或旧执行状态', async () => {
    const h = harness()
    const controller = new AbortController()
    h.control.afterRead = () => controller.abort(new Error('收尾取消'))
    await expect(
      h.reconcile(pending(), scope(), { signal: controller.signal }),
    ).rejects.toThrow('收尾取消')
    expect(h.state.admission?.receipt).toEqual(admission().receipt)
  })
  test.each(['hidden', 'extra', 'fake-signal'] as const)(
    '不接收非法查询选项：%s',
    async (kind) => {
      const h = harness()
      const options = {}
      if (kind === 'hidden')
        Object.defineProperty(options, 'signal', {
          value: new AbortController().signal,
        })
      if (kind === 'extra') Object.assign(options, { owner: 'pretend' })
      if (kind === 'fake-signal') Object.assign(options, { signal: {} })
      await expect(h.reconcile(pending(), scope(), options)).rejects.toThrow()
      expect(h.calls.reads).toBe(0)
    },
  )
  test('空选项有效，不能隐式重跑 read 回调', async () => {
    const h = harness()
    expect((await h.reconcile(pending(), scope(), {})).status).toBe('confirmed')
    h.control.repeatWork = true
    await expect(h.reconcile()).rejects.toThrow('重跑')
  })
})
