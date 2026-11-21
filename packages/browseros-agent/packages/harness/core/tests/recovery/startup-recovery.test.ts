import { describe, expect, mock, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import {
  isTerminalTurnStatus,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import {
  type AdmissionPlan,
  createAdmissionResolver,
} from '../../src/access/admission-resolver'
import { createCallerAccess } from '../../src/access/caller-access'
import {
  createHarnessCore,
  type HarnessCoreDependencies,
} from '../../src/create-harness-core'
import { createDriverRegistry } from '../../src/drivers/driver-registry'
import { projectEvent } from '../../src/events/project-event'
import {
  createStartupRecovery,
  type StartupRecoveryDependencies,
  type StartupRecoveryVerifier,
} from '../../src/recovery/startup-recovery'
import { createThreadService } from '../../src/runtime/thread-service'
import {
  createTurnAdmission,
  type TurnAdmissionPending,
} from '../../src/runtime/turn-admission'
import { createFakePersistence } from '../fixtures/fake-persistence'

/** 可控屏障代替 sleep，保证检查确实进入后再制造取消/停止。 */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function until(check: () => boolean) {
  for (let n = 0; n < 400 && !check(); n++) await Promise.resolve()
  expect(check()).toBe(true)
}
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('缺少测试事实')
  return value
}
async function unused(): Promise<never> {
  throw new Error('不应调用未消费的接线')
}
const capabilities = {
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'full' as const,
}

/** 非秘密配置引用沿用现有原接纳契约，不实现模型/工具或内部历史。 */
function plan(): AdmissionPlan {
  return {
    configuration: {
      revision: 'config-v1',
      profileId: 'profile-1',
      agent: { agentDefinitionId: 'agent-1', revision: 'agent-v1' },
      driver: {
        kind: 'native-loop',
        capabilities,
        model: {
          providerId: 'provider-1',
          providerRevision: 'provider-v1',
          modelId: 'model-1',
        },
      },
    },
    authorization: {
      scopeId: 'execution-scope',
      policyRevision: 'policy-v1',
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
function scope(): Extract<PersistenceScope, { access: 'write' }> {
  return {
    hostEpoch: 'host-new',
    principal: { profileId: 'profile-1', subjectId: 'recovery-owner' },
    access: 'write',
    authorization: { scopeId: 'recovery-scope', policyRevision: 'recovery-v1' },
  }
}
function options() {
  return { signal: new AbortController().signal }
}

/** 原接纳由真实服务写入；此后只模拟已提交进展，不创建旧 DriverRun 或活动资源。 */
async function harness(status: TurnStatus = 'running', assistant = false) {
  const db = createFakePersistence(),
    now = mock(() => 1000)
  const authorize = async () => ({
    allowed: true as const,
    authorization: { scopeId: 'old-scope', policyRevision: 'old-policy' },
  })
  const access = createCallerAccess('host-old', authorize)
  const driver = {
    kind: 'native-loop' as const,
    capabilities,
    execute: () => {
      throw new Error('恢复不应 execute')
    },
    interrupt: async () => 'requested' as const,
  }
  const registry = createDriverRegistry([driver])
  const identity: CallerContext = {
    type: 'connection',
    hostEpoch: 'host-old',
    session: {
      profileId: 'profile-1',
      subjectId: 'subject-1',
      connectionId: 'old-connection',
    },
  }
  const ids = {
    nextThreadId: () => 'thread-1',
    nextTurnId: () => 'turn-1',
    nextItemId: () => 'input-1',
    nextAgentInstanceId: () => 'instance-1',
  }
  const common = {
    hostEpoch: 'host-old',
    callerAccess: access,
    persistence: db.port,
    clock: { now },
    ids,
    driverRegistry: registry,
  }
  const resolveBinding = async () => ({
    ok: true as const,
    value: {
      agentDefinitionId: 'agent-1',
      driver: { kind: 'native-loop' as const, capabilities },
    },
  })
  const created = await createThreadService({
    ...common,
    resolveBinding,
  }).createThread(identity, {})
  expect(created.ok).toBe(true)
  const request = {
    threadId: 'thread-1',
    clientRequestId: 'request-1',
    input: [{ type: 'text' as const, text: '原始输入 😀' }],
  }
  const accepted = await createTurnAdmission({
    ...common,
    admissionResolver: createAdmissionResolver(access, now, async () => ({
      ok: true,
      value: plan(),
    })),
  }).admit(identity, request, new AbortController().signal)
  if (accepted.status !== 'accepted') throw new Error('原接纳失败')
  const admission: TurnAdmissionPending = {
    hostEpoch: 'host-old',
    principal: accepted.admission.context.principal,
    request,
    proposedExecution: accepted.admission.context.execution,
  }
  /** 只向测试权威状态放入经真实 projector 校验的已提交事实。 */
  function fact(build: (seq: number) => object) {
    const before = required(db.state.checkpoints['thread-1']),
      seq = before.snapshot.throughSeq + 1
    const event = HarnessLifecycleEventSchema.parse({
      schemaVersion: 1,
      eventId: `old-event-${seq}`,
      profileId: 'profile-1',
      threadId: 'thread-1',
      seq,
      occurredAt: '2026-11-16T00:00:00.000Z',
      ...build(seq),
    })
    const state = projectEvent(before, event)
    db.state.events.push(event)
    db.state.snapshots['thread-1'] = state.snapshot
    db.state.checkpoints['thread-1'] = state
    db.state.turns = [...state.turns]
    db.state.items = [...state.items]
  }
  function change(next: TurnStatus) {
    const turn = required(db.state.turns[0])
    fact(() => ({
      type: isTerminalTurnStatus(next)
        ? 'turn/settled'
        : next === 'running' && turn.status === 'created'
          ? 'turn/started'
          : 'turn/status_changed',
      turnId: turn.turnId,
      payload: {
        turn: {
          ...turn,
          status: next,
          startedAt: next === 'running' ? 1000 : turn.startedAt,
          completedAt: isTerminalTurnStatus(next) ? 1000 : null,
          error:
            next === 'failed'
              ? { code: 'OLD_FAILURE', message: '原始失败' }
              : null,
        },
      },
    }))
  }
  if (status !== 'created') change('running')
  if (assistant)
    fact((seq) => ({
      type: 'item/created',
      turnId: 'turn-1',
      itemId: 'assistant-1',
      payload: {
        item: {
          profileId: 'profile-1',
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'assistant-1',
          createdSeq: seq,
          lastSeq: seq,
          createdAt: 1000,
          updatedAt: 1000,
          payload: {
            type: 'assistant_message',
            status: 'in_progress',
            text: '保留 😀',
          },
        },
      },
    }))
  if (status === 'cancelled') change('cancelling')
  if (status !== 'running' && status !== 'created') change(status)
  const gates = { fenced: true, exited: true, domainsRecorded: true }
  const verify = mock<StartupRecoveryVerifier>(async (check) => {
    expect(check.hostEpoch).toBe('host-new')
    expect(check.admission.hostEpoch).toBe('host-old')
    return gates.fenced && gates.exited && gates.domainsRecorded
      ? { ok: true, value: null }
      : {
          ok: false,
          error: {
            message: '原 owner 或领域记录尚未完成隔离/核对',
            data: { code: 'HOST_UNAVAILABLE', retryable: false },
          },
        }
  })
  const dependencies: {
    -readonly [K in keyof StartupRecoveryDependencies]: StartupRecoveryDependencies[K]
  } = {
    hostEpoch: 'host-new',
    persistence: db.port,
    clock: { now },
    verifyRecovery: verify,
    maxOwnedRecoveries: 2,
    maxRecoveryFacts: 4,
  }
  db.calls.reads = 0
  db.calls.writes = 0
  db.calls.callbacks = 0
  db.calls.pages.length = 0
  db.calls.scopes.length = 0
  return {
    ...db,
    admission,
    now,
    gates,
    verify,
    dependencies,
    fact,
    change,
    driver,
    resolveBinding,
    ids,
    authorize,
    create: () => createStartupRecovery(dependencies),
  }
}

describe('启动恢复的原接纳及公共中断', () => {
  for (const status of [
    'created',
    'running',
    'waiting_approval',
    'waiting_remote',
    'cancelling',
  ] as const) {
    test(`遗留 ${status} 只收敛为 interrupted，不启动旧执行`, async () => {
      const h = await harness(status, status !== 'created'),
        before = h.state.events.length,
        recovery = h.create()
      expect(h.calls.reads + h.calls.writes).toBe(0)
      expect(h.verify).not.toHaveBeenCalled()
      const result = await recovery.recoverTurn(scope(), h.admission, options())
      expect(result).toMatchObject({
        status: 'recovered',
        snapshot: { turn: { status: 'interrupted', error: null } },
      })
      expect(h.calls.writes).toBe(1)
      expect(h.state.snapshots['thread-1']?.activeTurnId).toBeNull()
      expect(h.state.events.slice(before).map((e) => e.type)).toEqual(
        status === 'created'
          ? ['turn/settled']
          : ['item/completed', 'turn/settled'],
      )
      if (status !== 'created')
        expect(
          h.state.items.find((i) => i.itemId === 'assistant-1')?.payload,
        ).toEqual({
          type: 'assistant_message',
          status: 'interrupted',
          text: '保留 😀',
        })
      expect(recovery.pending()).toEqual([])
      await recovery.wait()
      expect(
        await recovery.recoverTurn(scope(), h.admission, options()),
      ).toMatchObject({ status: 'unchanged' })
      expect(h.calls.writes).toBe(1)
    })
  }

  for (const status of [
    'completed',
    'failed',
    'cancelled',
    'interrupted',
  ] as const) {
    test(`保留原 ${status} 终态，并仍强制核对旧 owner/领域收尾`, async () => {
      const h = await harness(status),
        before = structuredClone(h.state),
        recovery = h.create()
      expect(
        await recovery.recoverTurn(scope(), h.admission, options()),
      ).toMatchObject({ status: 'unchanged', snapshot: { turn: { status } } })
      expect(h.verify).toHaveBeenCalledTimes(1)
      expect(h.state).toEqual(before)
      expect(h.calls.writes).toBe(0)
    })
  }

  for (const gate of ['fenced', 'exited', 'domainsRecorded'] as const) {
    test(`${gate} 未确认时不写、不释放原活跃槽位`, async () => {
      const h = await harness()
      h.gates[gate] = false
      expect(
        await h.create().recoverTurn(scope(), h.admission, options()),
      ).toMatchObject({ status: 'blocked', reason: 'verification-refused' })
      expect(h.calls.writes).toBe(0)
      expect(h.state.turns[0]?.status).toBe('running')
    })
  }

  test('输入、旧实例或主体不匹配只返回阻塞，不恢复另一执行', async () => {
    const h = await harness(),
      recovery = h.create()
    const differentInput = {
      ...h.admission,
      request: {
        ...h.admission.request,
        input: [{ type: 'text' as const, text: '换了输入' }],
      },
    }
    expect(
      await recovery.recoverTurn(scope(), differentInput, options()),
    ).toMatchObject({ status: 'blocked', reason: 'input-conflict' })
    for (const target of [
      { ...h.admission, hostEpoch: 'other-old-host' },
      {
        ...h.admission,
        principal: { ...h.admission.principal, subjectId: 'other-subject' },
      },
      {
        ...h.admission,
        proposedExecution: {
          ...h.admission.proposedExecution,
          agentInstanceId: 'other-instance',
        },
      },
    ])
      expect(
        await recovery.recoverTurn(scope(), target, options()),
      ).toMatchObject({ status: 'blocked', reason: 'attempt-mismatch' })
    expect(h.verify).not.toHaveBeenCalled()
    expect(h.calls.writes).toBe(0)
  })

  test('未观察到接纳不证明回滚，不生成替代 Turn 或自动重试', async () => {
    const h = await harness()
    h.state.admissions = []
    expect(
      await h.create().recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'blocked', reason: 'not-observed' })
    expect(h.calls.writes).toBe(0)
    expect(h.verify).not.toHaveBeenCalled()
  })

  test('验证期间前态推进使写事务主动回滚，不把旧快照计划套在新状态上', async () => {
    const h = await harness()
    h.verify.mockImplementation(async () => {
      h.change('waiting_remote')
      return { ok: true, value: null }
    })
    expect(
      await h.create().recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'blocked', reason: 'stale-snapshot' })
    expect(h.state.turns[0]?.status).toBe('waiting_remote')
    expect(h.state.events.at(-1)?.type).toBe('turn/status_changed')
  })

  test('事实批次容量不足时无追加；墙钟倒退仍保持既有时间字段下界', async () => {
    const h = await harness('running', true)
    h.dependencies.maxRecoveryFacts = 1
    const length = h.state.events.length
    expect(
      await h.create().recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'blocked', reason: 'fact-limit' })
    expect(h.state.events).toHaveLength(length)
    h.dependencies.maxRecoveryFacts = 2
    h.now.mockReturnValue(5)
    expect(
      await h.create().recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({
      status: 'recovered',
      snapshot: { turn: { completedAt: 1000 } },
    })
    expect(
      h.state.items.find((i) => i.itemId === 'assistant-1')?.updatedAt,
    ).toBe(1000)
  })

  test('无检查点时复用固定后缀回放，逐页上界始终固定', async () => {
    const h = await harness('running', true)
    h.state.checkpoints = {}
    h.control.pageSize = 1
    const head = required(h.state.snapshots['thread-1']).throughSeq
    expect(
      await h.create().recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'recovered' })
    const pages = h.calls.pages as { afterSeq: number; throughSeq: number }[]
    expect(
      pages.filter((p) => p.throughSeq === head).map((p) => p.afterSeq),
    ).toEqual(Array.from({ length: head }, (_, n) => n))
  })
})

describe('恢复提交未知与原批次核对', () => {
  for (const invalid of ['null', 'getter'] as const) {
    test(`写确认返回 ${invalid} 也保留原批次，不执行 getter 或丢弃未决`, async () => {
      const h = await harness(),
        getter = mock(() => 'committed'),
        original = h.port.write
      h.dependencies.persistence = {
        read: h.port.read,
        write: async (scope, work, options) => {
          await original(scope, work, options)
          return (
            invalid === 'null'
              ? null
              : Object.defineProperty({}, 'status', {
                  enumerable: true,
                  get: getter,
                })
          ) as never
        },
      }
      const recovery = h.create()
      expect(
        await recovery.recoverTurn(scope(), h.admission, options()),
      ).toMatchObject({ status: 'unconfirmed', pending: { complete: true } })
      expect(getter).not.toHaveBeenCalled()
      expect(
        await recovery.reconcile(scope(), h.admission, options()),
      ).toMatchObject({ status: 'confirmed' })
      expect(h.calls.writes).toBe(1)
    })
  }

  test('验证之后 Turn 仓储行被篡改，不能用检查点覆盖该矛盾行', async () => {
    const h = await harness(),
      length = h.state.events.length
    h.verify.mockImplementation(async () => {
      h.state.turns[0] = {
        ...required(h.state.turns[0]),
        clientRequestId: 'unexpected-request',
      }
      return { ok: true, value: null }
    })
    const recovery = h.create()
    await expect(
      recovery.recoverTurn(scope(), h.admission, options()),
    ).rejects.toThrow('仓储行')
    expect(h.state.events).toHaveLength(length)
    expect(h.state.turns[0]?.clientRequestId).toBe('unexpected-request')
    expect(recovery.pending()).toEqual([])
  })

  test('原事实已可见但终态投影矛盾，不能清除原未决或释放排空屏障', async () => {
    const h = await harness()
    h.control.unknown = true
    h.control.commitUnknown = true
    const recovery = h.create()
    await recovery.recoverTurn(scope(), h.admission, options())
    const committed = required(h.state.snapshots['thread-1'])
    h.state.snapshots['thread-1'] = { ...committed, activeTurnId: 'turn-1' }
    await expect(
      recovery.reconcile(scope(), h.admission, options()),
    ).rejects.toThrow('活跃槽位')
    expect(recovery.pending()).toHaveLength(1)
    h.state.snapshots['thread-1'] = committed
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'confirmed' })
    await recovery.wait()
  })

  test('核对查询取消要等查询退出，原批次与容量继续保留', async () => {
    const h = await harness()
    h.control.unknown = true
    h.control.commitUnknown = true
    const recovery = h.create()
    await recovery.recoverTurn(scope(), h.admission, options())
    const entered = deferred(),
      release = deferred(),
      abort = new AbortController()
    h.control.beforeRead = async () => {
      entered.resolve()
      await release.promise
    }
    const querying = recovery.reconcile(scope(), h.admission, {
      signal: abort.signal,
    })
    await entered.promise
    abort.abort()
    expect(
      await recovery.recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'blocked', reason: 'busy' })
    release.resolve()
    await expect(querying).rejects.toThrow()
    expect(recovery.pending()).toHaveLength(1)
    h.control.beforeRead = undefined
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'confirmed' })
    expect(h.calls.writes).toBe(1)
  })

  for (const mode of ['unknown', 'rejectAfter', 'wrongConfirmation'] as const) {
    test(`${mode} 保留原批次，正面核对不重写、不重验或重新派发`, async () => {
      const h = await harness('running', true)
      h.control[mode] = true
      h.control.commitUnknown = true
      const recovery = h.create(),
        result = await recovery.recoverTurn(scope(), h.admission, options())
      expect(result).toMatchObject({
        status: 'unconfirmed',
        pending: {
          complete: true,
          events: [expect.anything(), expect.anything()],
        },
      })
      const barrier = recovery.wait()
      expect(recovery.wait()).toBe(barrier)
      expect(Object.isFrozen(recovery.pending())).toBe(true)
      expect(Object.isFrozen(recovery.pending()[0]?.events)).toBe(true)
      expect(
        await recovery.recoverTurn(scope(), h.admission, options()),
      ).toEqual(result)
      expect(h.calls.writes).toBe(1)
      h.control.pageSize = 1
      expect(
        await recovery.reconcile(
          { ...scope(), access: 'read' },
          h.admission,
          options(),
        ),
      ).toMatchObject({
        status: 'confirmed',
        snapshot: { turn: { status: 'interrupted' } },
      })
      await barrier
      expect(recovery.pending()).toEqual([])
      expect(h.calls.writes).toBe(1)
      expect(h.verify).toHaveBeenCalledTimes(1)
    })
  }

  test('原完整批次未观察到时保留，重复恢复不会再次消费写回调', async () => {
    const h = await harness()
    h.control.unknown = true
    const recovery = h.create(),
      result = await recovery.recoverTurn(scope(), h.admission, options())
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'pending' })
    expect(await recovery.recoverTurn(scope(), h.admission, options())).toEqual(
      result,
    )
    expect(h.calls.writes).toBe(1)
    expect(recovery.pending()).toHaveLength(1)
    expect(h.state.turns[0]?.status).toBe('running')
  })

  test('回调未开始便意外 reject，保留不完整定位而不猜测回滚', async () => {
    const h = await harness()
    h.control.rejectBefore = true
    const recovery = h.create()
    expect(
      await recovery.recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({
      status: 'unconfirmed',
      pending: { complete: false, events: [], snapshot: null },
    })
    const reads = h.calls.reads
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'pending' })
    expect(h.calls.reads).toBe(reads)
  })

  test('不同原批次事实不能代替本次提交证据', async () => {
    const h = await harness()
    h.control.unknown = true
    h.control.commitUnknown = true
    const recovery = h.create()
    await recovery.recoverTurn(scope(), h.admission, options())
    const last = required(h.state.events.at(-1))
    h.state.events[h.state.events.length - 1] = {
      ...last,
      eventId: 'other-event',
    }
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'pending' })
    expect(recovery.pending()).toHaveLength(1)
    expect(h.calls.writes).toBe(1)
  })

  for (const step of [
    'append',
    'turn',
    'item',
    'thread',
    'checkpoint',
  ] as const) {
    test(`${step} 明确失败完整回滚，不登记提交未知或返回假成功`, async () => {
      const h = await harness('running', true),
        before = structuredClone(h.state)
      h.control.faultAt = step
      const recovery = h.create()
      await expect(
        recovery.recoverTurn(scope(), h.admission, options()),
      ).rejects.toThrow()
      expect(h.state).toEqual(before)
      expect(recovery.pending()).toEqual([])
      await recovery.wait()
      expect(h.calls.writes).toBe(1)
    })
  }

  test('原未决定位不能换输入，查询故障也不能丢失未决', async () => {
    const h = await harness()
    h.control.unknown = true
    h.control.commitUnknown = true
    const recovery = h.create()
    await recovery.recoverTurn(scope(), h.admission, options())
    await expect(
      recovery.recoverTurn(
        scope(),
        {
          ...h.admission,
          request: {
            ...h.admission.request,
            input: [{ type: 'text', text: '另一次输入' }],
          },
        },
        options(),
      ),
    ).rejects.toThrow()
    h.control.mutatePage = (page) => {
      page.throughSeq = 999
    }
    await expect(
      recovery.reconcile(scope(), h.admission, options()),
    ).rejects.toThrow()
    expect(recovery.pending()).toHaveLength(1)
  })
})

describe('启动恢复的取消、容量与严格边界', () => {
  test('预先取消不触库、不核对，也不创建未决定位', async () => {
    const h = await harness(),
      abort = new AbortController(),
      recovery = h.create()
    abort.abort()
    await expect(
      recovery.recoverTurn(scope(), h.admission, { signal: abort.signal }),
    ).rejects.toThrow()
    expect(h.calls.reads + h.calls.writes).toBe(0)
    expect(h.verify).not.toHaveBeenCalled()
    expect(recovery.pending()).toEqual([])
    await recovery.wait()
  })

  test('时钟返回非安全时间时回滚整个批次，不补造时间或结算', async () => {
    const h = await harness('running', true),
      before = structuredClone(h.state),
      recovery = h.create()
    h.now.mockReturnValue(Infinity)
    await expect(
      recovery.recoverTurn(scope(), h.admission, options()),
    ).rejects.toThrow('安全整数')
    expect(h.state).toEqual(before)
    expect(recovery.pending()).toEqual([])
  })

  test('原批次核对后才归还未决容量；后续显式目标仍须重新查证', async () => {
    const h = await harness()
    h.dependencies.maxOwnedRecoveries = 1
    h.control.unknown = true
    h.control.commitUnknown = true
    const recovery = h.create()
    await recovery.recoverTurn(scope(), h.admission, options())
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'confirmed' })
    const next = {
      ...h.admission,
      request: { ...h.admission.request, clientRequestId: 'next-request' },
      proposedExecution: {
        ...h.admission.proposedExecution,
        turnId: 'next-turn',
      },
    }
    expect(await recovery.recoverTurn(scope(), next, options())).toMatchObject({
      status: 'blocked',
      reason: 'not-observed',
    })
    expect(h.calls.writes).toBe(1)
  })

  test('验证尚在收尾时取消不抛弃原 Promise；未退出不能释放容量或 wait', async () => {
    const h = await harness(),
      entered = deferred(),
      release = deferred(),
      abort = new AbortController()
    h.verify.mockImplementation(async () => {
      entered.resolve()
      await release.promise
      return { ok: true, value: null }
    })
    const recovery = h.create(),
      task = recovery.recoverTurn(scope(), h.admission, {
        signal: abort.signal,
      })
    await entered.promise
    abort.abort()
    let drained = false
    const waiting = recovery.wait().then(() => {
      drained = true
    })
    expect(
      await recovery.recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'blocked', reason: 'busy' })
    expect(drained).toBe(false)
    expect(h.calls.writes).toBe(0)
    release.resolve()
    await expect(task).rejects.toThrow()
    await waiting
    expect(recovery.pending()).toEqual([])
  })

  test('提交前取消由存储明确失败，提交后取消仍返回已确认恢复', async () => {
    const h = await harness(),
      abort = new AbortController(),
      recovery = h.create()
    h.control.beforeCommit = async () => {
      abort.abort()
    }
    await expect(
      recovery.recoverTurn(scope(), h.admission, { signal: abort.signal }),
    ).rejects.toThrow('提交前已取消')
    expect(h.state.turns[0]?.status).toBe('running')
    expect(recovery.pending()).toEqual([])
    const later = new AbortController()
    h.control.beforeCommit = undefined
    h.control.afterCommit = () => later.abort()
    expect(
      await recovery.recoverTurn(scope(), h.admission, {
        signal: later.signal,
      }),
    ).toMatchObject({ status: 'recovered' })
  })

  test('未决也占容量；另一个目标不会越过容量进入任何后端', async () => {
    const h = await harness()
    h.dependencies.maxOwnedRecoveries = 1
    h.control.unknown = true
    const recovery = h.create()
    await recovery.recoverTurn(scope(), h.admission, options())
    const reads = h.calls.reads
    expect(
      await recovery.recoverTurn(
        scope(),
        {
          ...h.admission,
          proposedExecution: {
            ...h.admission.proposedExecution,
            turnId: 'other-turn',
          },
        },
        options(),
      ),
    ).toMatchObject({ status: 'blocked', reason: 'capacity' })
    expect(h.calls.reads).toBe(reads)
  })

  test('同值字段重排仍是原定位，返回数据与原输入分离且深冻结', async () => {
    const h = await harness()
    h.control.unknown = true
    const recovery = h.create(),
      input = structuredClone(h.admission)
    const task = recovery.recoverTurn(scope(), input, options())
    Reflect.set(input, 'hostEpoch', 'later-host')
    const result = await task
    expect(result).toMatchObject({
      status: 'unconfirmed',
      pending: { admission: { hostEpoch: 'host-old' } },
    })
    expect(
      await recovery.recoverTurn(
        scope(),
        {
          proposedExecution: {
            agentInstanceId: 'instance-1',
            turnId: 'turn-1',
            threadId: 'thread-1',
          },
          request: h.admission.request,
          principal: { subjectId: 'subject-1', profileId: 'profile-1' },
          hostEpoch: 'host-old',
        },
        options(),
      ),
    ).toEqual(result)
    expect(
      Object.isFrozen(recovery.pending()[0]?.admission.request.input),
    ).toBe(true)
  })

  for (const patch of [
    { hostEpoch: 'host-old' },
    { maxOwnedRecoveries: 0 },
    { maxRecoveryFacts: Infinity },
    { verifyRecovery: undefined },
    { unknown: true },
  ]) {
    test(`严格拒绝无效构造或当前 Host 目标：${JSON.stringify(patch)}`, async () => {
      const h = await harness()
      if ('hostEpoch' in patch)
        await expect(
          createStartupRecovery({
            ...h.dependencies,
            ...patch,
          } as never).recoverTurn(
            { ...scope(), hostEpoch: 'host-old' },
            h.admission,
            options(),
          ),
        ).rejects.toThrow()
      else
        expect(() =>
          createStartupRecovery({ ...h.dependencies, ...patch } as never),
        ).toThrow()
      expect(h.calls.writes).toBe(0)
    })
  }

  test('范围不能跨 Host/Profile，读范围不能执行恢复；getter 不执行', async () => {
    const h = await harness(),
      recovery = h.create(),
      getter = mock(() => h.admission.hostEpoch)
    for (const invalid of [
      { ...scope(), hostEpoch: 'other-host' },
      {
        ...scope(),
        principal: { ...scope().principal, profileId: 'other-profile' },
      },
      { ...scope(), access: 'read' },
    ])
      await expect(
        recovery.recoverTurn(invalid as never, h.admission, options()),
      ).rejects.toThrow()
    const input = Object.defineProperty({ ...h.admission }, 'hostEpoch', {
      enumerable: true,
      get: getter,
    })
    await expect(
      recovery.recoverTurn(scope(), input, options()),
    ).rejects.toThrow()
    expect(getter).not.toHaveBeenCalled()
    await expect(
      recovery.recoverTurn(scope(), h.admission, { signal: {} } as never),
    ).rejects.toThrow()
    expect(h.calls.reads + h.calls.writes).toBe(0)
  })

  test('重复回调、未来版本、非法 verifier 均拒绝并保留原状态', async () => {
    for (const fault of [
      'repeatRead',
      'repeatWrite',
      'version',
      'verifier',
    ] as const) {
      const h = await harness(),
        before = structuredClone(h.state)
      if (fault === 'version') h.control.version = 2
      else if (fault === 'verifier')
        h.verify.mockResolvedValue({ ok: true, value: true } as never)
      else h.control[fault] = true
      await expect(
        h.create().recoverTurn(scope(), h.admission, options()),
      ).rejects.toThrow()
      expect(h.state).toEqual(before)
    }
  })

  test('借用类方法保持 this，构造/结束均不读取后端 disposer', async () => {
    const h = await harness(),
      clock = {
        value: 1000,
        now() {
          return this.value
        },
      }
    h.dependencies.clock = clock
    Object.defineProperty(h.port, 'close', {
      get() {
        throw new Error('不能取得 close')
      },
    })
    const recovery = h.create()
    clock.now = () => {
      throw new Error('方法已替换')
    }
    expect(
      await recovery.recoverTurn(scope(), h.admission, options()),
    ).toMatchObject({ status: 'recovered' })
    expect(Object.isFrozen(recovery)).toBe(true)
  })
})

/** 组合真实 Core 门禁；网络、全局扫描、迁移和真实写资格仍由 boot 的可信后端负责。 */
function coreFor(
  h: Awaited<ReturnType<typeof harness>>,
  checkStartup: HarnessCoreDependencies['checkStartup'],
) {
  const dependencies: HarnessCoreDependencies = {
    hostEpoch: 'host-new',
    callerAccess: createCallerAccess('host-new', h.authorize),
    persistence: h.port,
    clock: { now: h.now },
    ids: h.ids,
    drivers: [h.driver],
    resolveBinding: h.resolveBinding,
    resolveAdmissionPlan: unused,
    checkStartup,
    resolveOwnerScope: async () => scope(),
    authorizeDispatch: unused,
    verifySettlement: unused,
    scheduleDeadline: () => () => {},
    limits: {
      // 保持实际 Core 组合的 Controller 容量接线完整。
      maxControlTasks: 8,
      maxOwnedTurns: 2,
      maxAssistantItems: 2,
      maxAssistantTextLength: 64,
    },
    // 工厂现在实际装配历史服务，恢复组合也显式提供页面限制。
    historyLimits: { defaultPageSize: 20, maxPageSize: 100 },
    maxFacadeCalls: 2,
    maxShutdownWaiters: 2,
  }
  return createHarnessCore(dependencies)
}

describe('恢复接入 Core 启动门禁', () => {
  test('原恢复事实提交前不开放，恢复完成后读取 interrupted 而不复活执行', async () => {
    const h = await harness('running', true),
      entered = deferred(),
      release = deferred(),
      recovery = h.create()
    h.control.beforeCommit = async () => {
      entered.resolve()
      await release.promise
    }
    const core = coreFor(h, async (context) => {
      const result = await recovery.recoverTurn(scope(), h.admission, {
        signal: context.signal,
      })
      if (result.status !== 'recovered' && result.status !== 'unchanged')
        throw new Error('恢复未完成')
    })
    const task = core.start()
    await entered.promise
    const identity: CallerContext = {
      type: 'internal',
      hostEpoch: 'host-new',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    }
    expect(
      await core.facade.readTurn(identity, {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    release.resolve()
    await task
    expect(
      await core.facade.readTurn(identity, {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({ ok: true, value: { turn: { status: 'interrupted' } } })
    expect(
      await core.owner.shutdown({
        signal: new AbortController().signal,
        deadlineAt: 2000,
      }),
    ).toMatchObject({ status: 'stopped' })
  })

  test('未知恢复借共享 wait 保留启动原任务；停止不会提前丢弃恢复未决', async () => {
    const h = await harness(),
      recovery = h.create()
    h.control.unknown = true
    h.control.commitUnknown = true
    const core = coreFor(h, async (context) => {
      const result = await recovery.recoverTurn(scope(), h.admission, {
        signal: context.signal,
      })
      if (result.status === 'unconfirmed') {
        await recovery.wait()
        throw new Error('原恢复已核对，需要重新检查启动资格')
      }
      if (result.status === 'blocked') throw new Error('恢复阻塞')
    })
    const started = core.start()
    await until(() => recovery.pending().length === 1)
    const abort = new AbortController(),
      closing = core.owner.shutdown({ signal: abort.signal, deadlineAt: 2000 })
    await until(() => core.owner.inspect().waitPending)
    abort.abort()
    expect(await closing).toMatchObject({
      status: 'incomplete',
      reason: 'cancelled',
      snapshot: { phase: 'stopping', waitPending: true },
    })
    expect(recovery.pending()).toHaveLength(1)
    expect(
      await recovery.reconcile(scope(), h.admission, options()),
    ).toMatchObject({ status: 'confirmed' })
    await expect(started).rejects.toThrow('需要重新检查')
    await until(() => core.owner.inspect().phase === 'stopped')
    expect(h.calls.writes).toBe(1)
  })
})
