// 与启动恢复直接复用事务替身，原装配测试的业务断言保持不变。

import { describe, expect, mock, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  DriverEvent,
  DriverRun,
  ExecutionDriver,
} from '@browseros/harness-core-api/execution-driver'
import type { AdmissionPlan } from '../src/access/admission-resolver'
import { createCallerAccess } from '../src/access/caller-access'
import {
  createHarnessCore,
  type HarnessCoreDependencies,
} from '../src/create-harness-core'
import { createFakePersistence } from './fixtures/fake-persistence'

/** 显式握手替代 sleep；有限轮数只用于等待已排队的微任务。 */
function deferred() {
  let resolve!: () => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
async function until(check: () => boolean) {
  for (let i = 0; i < 300 && !check(); i++) await Promise.resolve()
  expect(check()).toBe(true)
}
async function unused(): Promise<never> {
  throw new Error('不应消费此端口')
}

/** 缺失夹具必须使测试失败，避免用非空断言跳过运行时核对。 */
function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('缺少测试夹具')
  return value
}

/** 测试身份来自可信接线；业务参数不能替换它。 */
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
function params(threadId = 'thread-1') {
  return {
    threadId,
    clientRequestId: 'request-1',
    input: [{ type: 'text' as const, text: '输入 😀' }],
  }
}
const capabilities = {
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'full' as const,
}

/** 配置和账户仅为固定测试引用，没有模型、工具或预算账本的实现。 */
function plan(resourceScopeId: string): AdmissionPlan {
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
    resources: { scopeId: resourceScopeId, workspace: null, references: [] },
    deadlineAt: null,
    parent: null,
  }
}

/** Driver 同时提供流和退出屏障；测试可独立延迟 finished，拒绝把 signal 当退出。 */
function channel() {
  const result = deferred(),
    exit = deferred()
  const run: DriverRun = {
    events: (async function* () {
      await result.promise
      yield {
        type: 'settled',
        result: {
          status: 'completed',
          error: null,
          indeterminateInvocationIds: [],
        },
      } satisfies DriverEvent
    })(),
    finished: exit.promise,
  }
  return { run, result, exit }
}

/** 授权、配置与恢复检查均显式注入；测试通过不代表这些后端已实现。 */
function harness() {
  const db = createFakePersistence()
  const authorize = mock(async () => ({
    allowed: true as const,
    authorization: { scopeId: 'storage-scope', policyRevision: 'storage-v1' },
  }))
  const execute = mock<ExecutionDriver<'native-loop'>['execute']>(() => ({
    events: (async function* () {
      yield {
        type: 'settled',
        result: {
          status: 'completed',
          error: null,
          indeterminateInvocationIds: [],
        },
      } satisfies DriverEvent
    })(),
    finished: Promise.resolve(),
  }))
  const interrupt = mock<ExecutionDriver<'native-loop'>['interrupt']>(
    async () => 'requested',
  )
  const startup = mock(
    async (
      _context: Parameters<HarnessCoreDependencies['checkStartup']>[0],
    ) => {},
  )
  const now = mock(() => 1000),
    nextThreadId = mock(() => `thread-${++threadId}`)
  let threadId = 0,
    turnId = 0
  const nextTurnId = mock(() => `turn-${++turnId}`)
  const nextItemId = mock(() => `item-${turnId}`),
    nextAgentInstanceId = mock(() => `instance-${turnId}`)
  const timers: {
    at: number
    due: () => void
    cancel: ReturnType<typeof mock<() => void>>
  }[] = []
  const dependencies: {
    -readonly [K in keyof HarnessCoreDependencies]: HarnessCoreDependencies[K]
  } = {
    hostEpoch: 'host-1',
    callerAccess: createCallerAccess('host-1', authorize),
    persistence: db.port,
    clock: { now },
    ids: { nextThreadId, nextTurnId, nextItemId, nextAgentInstanceId },
    drivers: [{ kind: 'native-loop', capabilities, execute, interrupt }],
    resolveBinding: async () => ({
      ok: true,
      value: {
        agentDefinitionId: 'agent-1',
        driver: { kind: 'native-loop', capabilities },
      },
    }),
    // 并发执行可借用同一 Driver，各自持有独立的资源作用域。
    resolveAdmissionPlan: async ({ execution }) => ({
      ok: true,
      value: plan(`resource-${execution.agentInstanceId}`),
    }),
    checkStartup: startup,
    resolveOwnerScope: async () => ({
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'cleanup-owner' },
      access: 'write',
      authorization: { scopeId: 'cleanup-scope', policyRevision: 'cleanup-v1' },
    }),
    authorizeDispatch: async () => ({ ok: true, value: null }),
    verifySettlement: async () => ({ ok: true, value: null }),
    scheduleDeadline: (at, due) => {
      const cancel = mock(() => {})
      timers.push({ at, due, cancel })
      return cancel
    },
    limits: {
      // Controller 现已实际消费每轮短控制容量。
      maxControlTasks: 8,
      maxOwnedTurns: 8,
      maxAssistantItems: 4,
      maxAssistantTextLength: 64,
    },
    historyLimits: { defaultPageSize: 20, maxPageSize: 100 },
    maxFacadeCalls: 4,
    maxShutdownWaiters: 4,
  }
  return {
    ...db,
    dependencies,
    authorize,
    startup,
    execute,
    interrupt,
    now,
    nextThreadId,
    nextTurnId,
    nextItemId,
    nextAgentInstanceId,
    timers,
    create: () => createHarnessCore(dependencies),
  }
}
const shutdownOptions = () => ({
  signal: new AbortController().signal,
  deadlineAt: 2000,
})
const unavailable = {
  ok: false,
  error: { data: { code: 'HOST_UNAVAILABLE', retryable: false } },
}

// 历史作为真实第七方法进入同一门禁和关闭排空；仅底层持久化仍为替身。
test('工厂接入历史服务，启动前封门，启动后使用固定边界与显式页大小', async () => {
  const h = harness()
  const read = h.dependencies.persistence.read
  const seen: unknown[] = []
  Object.assign(h.dependencies.persistence, {
    read: ((scope, work, options) =>
      read(
        scope,
        (view) =>
          work({
            ...view,
            items: {
              ...view.items,
              history: async (params) => {
                seen.push(params)
                return {
                  profileId: scope.principal.profileId,
                  threadId: params.threadId,
                  throughSeq: params.throughSeq ?? 0,
                  items: [],
                  nextCursor: null,
                }
              },
            },
          }),
        options,
      )) satisfies typeof read,
  })
  const core = h.create()
  expect(
    await core.facade.readHistory(caller(), { threadId: 'thread-1' }),
  ).toMatchObject(unavailable)
  expect(h.authorize).not.toHaveBeenCalled()
  await core.start()
  await core.facade.createThread(caller(), {})
  expect(
    await core.facade.readHistory(caller(), { threadId: 'thread-1' }),
  ).toMatchObject({ ok: true, value: { throughSeq: 1, items: [] } })
  expect(seen).toEqual([{ threadId: 'thread-1', limit: 20, throughSeq: 1 }])
  expect((await core.owner.shutdown(shutdownOptions())).status).toBe('stopped')
  expect(
    await core.facade.readHistory(caller(), { threadId: 'thread-1' }),
  ).toMatchObject(unavailable)
})

test('取消历史查询后关闭仍等待原读取释放，不提前返回 stopped', async () => {
  const h = harness(),
    entered = deferred(),
    release = deferred()
  const core = h.create()
  await core.start()
  await core.facade.createThread(caller(), {})
  h.control.beforeRead = async () => {
    entered.resolve()
    await release.promise
  }
  const abort = new AbortController()
  const pending = core.facade.readHistory(
    caller(),
    { threadId: 'thread-1' },
    { signal: abort.signal },
  )
  const observed = pending.catch(() => {})
  await entered.promise
  const closing = core.owner.shutdown(shutdownOptions())
  let closed = false
  void closing.then(() => {
    closed = true
  })
  abort.abort('cancel-history')
  await Promise.resolve()
  expect(closed).toBe(false)
  release.resolve()
  await expect(pending).rejects.toBe('cancel-history')
  await observed
  expect((await closing).status).toBe('stopped')
})

describe('Core 静态装配与显式启动', () => {
  test('构造不做 I/O 或启动工作，公开实际 Driver 描述和九方法', async () => {
    const h = harness(),
      core = h.create()
    expect(Object.keys(core).sort()).toEqual([
      'driverDescriptors',
      'facade',
      'owner',
      'start',
    ])
    expect(core.driverDescriptors).toEqual(
      h.dependencies.drivers.map(({ kind, capabilities }) => ({
        kind,
        capabilities,
      })),
    )
    expect(Object.isFrozen(core.driverDescriptors)).toBe(true)
    expect(Object.keys(core.facade).sort()).toEqual([
      'createThread',
      'interruptTurn',
      'listThreads',
      'openThreadEvents',
      'readEvents',
      'readHistory',
      'readThread',
      'readTurn',
      'startTurn',
    ])
    expect(Object.isFrozen(core)).toBe(true)
    expect(Object.isFrozen(core.facade)).toBe(true)
    expect(Object.isFrozen(core.owner)).toBe(true)
    expect(h.calls).toMatchObject({ reads: 0, writes: 0, callbacks: 0 })
    for (const fn of [
      h.startup,
      h.authorize,
      h.execute,
      h.now,
      h.nextThreadId,
      h.nextTurnId,
      h.nextItemId,
      h.nextAgentInstanceId,
    ])
      expect(fn).not.toHaveBeenCalled()
    expect(h.timers).toHaveLength(0)
    expect(await core.facade.createThread(caller(), {})).toMatchObject(
      unavailable,
    )
    expect(h.authorize).not.toHaveBeenCalled()
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })

  test('启动检查一次且完成前不开放；所有调用复用同一启动 Promise', async () => {
    const h = harness(),
      barrier = deferred()
    h.startup.mockImplementation(async (context) => {
      expect(context.hostEpoch).toBe('host-1')
      await barrier.promise
    })
    const core = h.create(),
      first = core.start()
    expect(core.start()).toBe(first)
    await until(() => h.startup.mock.calls.length === 1)
    expect(await core.facade.listThreads(caller(), {})).toMatchObject(
      unavailable,
    )
    barrier.resolve()
    await first
    expect(core.start()).toBe(first)
    expect(await core.facade.listThreads(caller(), {})).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    })
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
    expect(await core.facade.listThreads(caller(), {})).toMatchObject(
      unavailable,
    )
  })

  test('空库创建、幂等接纳、执行、读取和结算共用实际服务', async () => {
    const h = harness(),
      core = h.create()
    await core.start()
    expect(
      await core.facade.createThread(caller(), { title: '测试线程' }),
    ).toMatchObject({
      ok: true,
      value: {
        throughSeq: 1,
        thread: {
          threadId: 'thread-1',
          title: '测试线程',
          origin: { type: 'root' },
        },
      },
    })
    const accepted = await core.facade.startTurn(caller(), params())
    expect(accepted).toMatchObject({
      ok: true,
      value: { status: 'created', turnId: 'turn-1' },
    })
    await until(() => h.state.turns[0]?.status === 'completed')
    expect(await core.facade.startTurn(caller(), params())).toEqual(accepted)
    expect(h.execute).toHaveBeenCalledTimes(1)
    expect(
      await core.facade.readTurn(caller(), {
        threadId: 'thread-1',
        turnId: 'turn-1',
      }),
    ).toMatchObject({ ok: true, value: { turn: { status: 'completed' } } })
    expect(
      await core.facade.readThread(caller(), { threadId: 'thread-1' }),
    ).toMatchObject({ ok: true, value: { activeTurnId: null } })
    expect(await core.facade.listThreads(caller(), {})).toMatchObject({
      ok: true,
      value: { items: [{ threadId: 'thread-1' }] },
    })
    expect(h.state.events.map((e) => e.seq)).toEqual(
      h.state.events.map((_, i) => i + 1),
    )
    expect(h.state.admissions).toHaveLength(1)
    expect(
      h.calls.scopes.some((s) => s.principal.subjectId === 'cleanup-owner'),
    ).toBe(true)
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })

  test('注入的诊断端口同步抛错仍只执行一次并提交终态', async () => {
    const h = harness()
    const emit = mock(() => {
      throw new Error('诊断不可用')
    })
    const core = createHarnessCore({
      ...h.dependencies,
      observability: {
        diagnostics: { emit },
        tracer: { start: () => null },
        metrics: { record: () => ({ status: 'queued' }) },
      },
    })
    await core.start()
    try {
      await core.facade.createThread(caller(), {})
      const receipt = await core.facade.startTurn(caller(), params())
      expect(receipt).toMatchObject({ ok: true, value: { turnId: 'turn-1' } })
      await until(() => emit.mock.calls.length === 3)
      expect(await core.facade.startTurn(caller(), params())).toEqual(receipt)
      expect(h.state.turns[0]?.status).toBe('completed')
      expect(h.execute).toHaveBeenCalledTimes(1)
    } finally {
      await core.owner.shutdown(shutdownOptions())
    }
  })

  test('每次业务调用仍走可信访问解析，拒绝时不触库或分配身份', async () => {
    const h = harness()
    h.dependencies.callerAccess = createCallerAccess('host-1', async () => ({
      allowed: false,
    }))
    const core = h.create()
    await core.start()
    for (const result of [
      await core.facade.createThread(caller(), {}),
      await core.facade.listThreads(caller(), {}),
      await core.facade.startTurn(caller(), params()),
    ])
      expect(result).toMatchObject({
        ok: false,
        error: { data: { code: 'PERMISSION_DENIED' } },
      })
    expect(h.calls.reads + h.calls.writes).toBe(0)
    expect(h.nextThreadId).not.toHaveBeenCalled()
    expect(h.execute).not.toHaveBeenCalled()
    await core.owner.shutdown(shutdownOptions())
  })

  test('外部 DTO 紧接调用修改，底层服务仍捕获原输入', async () => {
    const h = harness(),
      core = h.create()
    await core.start()
    const input = { title: '原标题' },
      identity = caller()
    const task = core.facade.createThread(identity, input)
    input.title = '后来标题'
    if (identity.type === 'connection')
      Reflect.set(identity, 'session', {
        ...identity.session,
        profileId: 'other-profile',
      })
    expect(await task).toMatchObject({
      ok: true,
      value: { thread: { title: '原标题', profileId: 'profile-1' } },
    })
    await core.owner.shutdown(shutdownOptions())
  })

  test('借用方法保持原 this 和快照，不读取额外 disposer', async () => {
    const h = harness(),
      clock = {
        value: 1000,
        now() {
          return this.value
        },
      }
    h.dependencies.clock = clock
    const driver = present(h.dependencies.drivers[0])
    Object.defineProperty(driver, 'dispose', {
      get: () => {
        throw new Error('不能读取 dispose')
      },
    })
    Object.defineProperty(h.port, 'close', {
      get: () => {
        throw new Error('不能读取 close')
      },
    })
    const core = h.create()
    clock.now = () => {
      throw new Error('后改方法不能替换已捕获接线')
    }
    h.dependencies.resolveBinding = unused
    h.dependencies.checkStartup = unused
    h.dependencies.persistence = { read: unused, write: unused }
    await core.start()
    expect(await core.facade.createThread(caller(), {})).toMatchObject({
      ok: true,
      value: { thread: { createdAt: 1000 } },
    })
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })
})

describe('Core 启动失败和停止竞态', () => {
  test('start 同步请求后立即停止，不进入尚未开始的可信检查', async () => {
    const h = harness(),
      core = h.create(),
      task = core.start()
    core.owner.stop()
    await expect(task).rejects.toThrow()
    expect(h.startup).not.toHaveBeenCalled()
    expect(core.owner.startupUnconfirmed()).toBe(false)
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })

  test('同步检查抛错保留原异常，停止不取得借用后端关闭权', async () => {
    const h = harness(),
      cause = new Error('检查在取得资源前拒绝')
    h.dependencies.checkStartup = () => {
      throw cause
    }
    const core = h.create()
    await expect(core.start()).rejects.toBe(cause)
    expect(core.owner.startupUnconfirmed()).toBe(false)
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
    expect(h.calls.reads + h.calls.writes).toBe(0)
  })

  test('检查在关闭后才拒绝，原检查句柄仍被等待且不会再次调用', async () => {
    const h = harness(),
      barrier = deferred(),
      cause = new Error('晚到启动失败')
    h.startup.mockImplementation(async () => {
      await barrier.promise
    })
    const core = h.create(),
      task = core.start()
    await until(() => h.startup.mock.calls.length === 1)
    const closing = core.owner.shutdown(shutdownOptions())
    barrier.reject(cause)
    await expect(task).rejects.toBe(cause)
    expect(await closing).toMatchObject({ status: 'stopped' })
    expect(h.startup).toHaveBeenCalledTimes(1)
  })

  test('停止后不能首次启动；没有假恢复或后台重试', async () => {
    const h = harness(),
      core = h.create()
    core.owner.stop()
    const task = core.start()
    await expect(task).rejects.toThrow('不能启动')
    expect(core.start()).toBe(task)
    expect(h.startup).not.toHaveBeenCalled()
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })

  test('启动失败关闭全部入口，保留原失败且不能再次启动', async () => {
    const h = harness(),
      cause = new Error('可信启动检查失败')
    h.startup.mockRejectedValue(cause)
    const core = h.create(),
      task = core.start()
    await expect(task).rejects.toBe(cause)
    expect(core.start()).toBe(task)
    expect(h.startup).toHaveBeenCalledTimes(1)
    expect(await core.facade.createThread(caller(), {})).toMatchObject(
      unavailable,
    )
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })

  test('停止先取消启动 signal，但必须等检查实际退出；晚到成功不能重开', async () => {
    const h = harness(),
      barrier = deferred()
    h.startup.mockImplementation(async () => {
      await barrier.promise
    })
    const core = h.create(),
      started = core.start()
    await until(() => h.startup.mock.calls.length === 1)
    let ended = false
    const closing = core.owner.shutdown(shutdownOptions()).then((value) => {
      ended = true
      return value
    })
    expect(h.startup.mock.calls[0]?.[0].signal.aborted).toBe(true)
    await until(() => core.owner.inspect().waitPending)
    expect(ended).toBe(false)
    barrier.resolve()
    await expect(started).rejects.toThrow()
    expect(await closing).toMatchObject({ status: 'stopped' })
    expect(await core.facade.createThread(caller(), {})).toMatchObject(
      unavailable,
    )
  })

  test('启动忽略取消时，观察期限只结束当前关闭等待', async () => {
    const h = harness(),
      barrier = deferred()
    h.startup.mockImplementation(async () => {
      await barrier.promise
    })
    const core = h.create(),
      task = core.start()
    await until(() => h.startup.mock.calls.length === 1)
    const closing = core.owner.shutdown(shutdownOptions())
    h.now.mockReturnValue(2000)
    present(h.timers.at(-1)).due()
    expect(await closing).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
      snapshot: { phase: 'stopping', waitPending: true },
    })
    barrier.resolve()
    await expect(task).rejects.toThrow()
    await until(() => core.owner.inspect().phase === 'stopped')
    expect(h.startup).toHaveBeenCalledTimes(1)
  })

  for (const value of [
    undefined,
    Object.defineProperty({}, 'then', { value: (done: () => void) => done() }),
    Promise.resolve({ resource: '未移交资源' }),
  ]) {
    test(`启动检查拒绝非原生 Promise 或非 void 结果：${String(value)}`, async () => {
      const h = harness()
      h.dependencies.checkStartup = (() =>
        value) as unknown as HarnessCoreDependencies['checkStartup']
      const core = h.create()
      await expect(core.start()).rejects.toThrow()
      expect(await core.facade.listThreads(caller(), {})).toMatchObject(
        unavailable,
      )
      expect(core.owner.startupUnconfirmed()).toBe(true)
      expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
        status: 'incomplete',
        reason: 'wait-failed',
      })
    })
  }
})

describe('Core 已进入工作与未决保留', () => {
  test('两个 Thread 共用借用 Driver，关闭逐轮精确取消并等待各自退出', async () => {
    const h = harness(),
      first = channel(),
      second = channel()
    h.execute.mockImplementation((input) =>
      input.context.execution.threadId === 'thread-1' ? first.run : second.run,
    )
    const core = h.create()
    await core.start()
    await core.facade.createThread(caller(), {})
    await core.facade.createThread(caller(), {})
    await core.facade.startTurn(caller(), params('thread-1'))
    await core.facade.startTurn(caller(), params('thread-2'))
    await until(() => h.execute.mock.calls.length === 2)
    const closing = core.owner.shutdown(shutdownOptions())
    for (const [input] of h.execute.mock.calls)
      expect(input.context.signal.aborted).toBe(true)
    first.result.resolve()
    first.exit.resolve()
    second.result.resolve()
    await until(() => h.state.turns[0]?.status === 'cancelled')
    expect(h.state.snapshots['thread-2']?.activeTurnId).toBe('turn-2')
    second.exit.resolve()
    expect(await closing).toMatchObject({ status: 'stopped' })
    expect(
      h.interrupt.mock.calls
        .map(([target]) => target.execution.threadId)
        .sort(),
    ).toEqual(['thread-1', 'thread-2'])
    expect(h.state.turns.map((turn) => turn.status)).toEqual([
      'cancelled',
      'cancelled',
    ])
  })

  test('可信派发核对的拒绝被保留，装配不以默认放行绕过它', async () => {
    const h = harness()
    const check = mock<HarnessCoreDependencies['authorizeDispatch']>(
      async () => ({
        ok: false,
        error: {
          message: '测试撤权',
          data: { code: 'PERMISSION_DENIED', retryable: false },
        },
      }),
    )
    h.dependencies.authorizeDispatch = check
    const core = h.create()
    await core.start()
    await core.facade.createThread(caller(), {})
    await core.facade.startTurn(caller(), params())
    // 沿用现有结算规则：派发前故障收敛为 interrupted，不虚构 Driver 明确失败。
    await until(() => h.state.turns[0]?.status === 'interrupted')
    expect(check).toHaveBeenCalledTimes(1)
    expect(h.execute).not.toHaveBeenCalled()
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })

  test('并发未知 Thread 创建仅保留原已进入的有界尝试，停止后不追加', async () => {
    const h = harness()
    h.dependencies.maxFacadeCalls = 2
    h.control.unknown = true
    const core = h.create()
    await core.start()
    const first = core.facade.createThread(caller(), {}),
      second = core.facade.createThread(caller(), {})
    expect(await core.facade.createThread(caller(), {})).toMatchObject(
      unavailable,
    )
    await Promise.all([first, second])
    expect(core.owner.pendingThreadCreations()).toEqual([
      'thread-1',
      'thread-2',
    ])
    expect(h.calls.writes).toBe(2)
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'incomplete',
    })
  })

  test('一个关闭观察被取消不取消原查询或另一关闭观察', async () => {
    const h = harness(),
      barrier = deferred(),
      entered = deferred()
    h.control.beforeRead = async () => {
      entered.resolve()
      await barrier.promise
    }
    const core = h.create()
    await core.start()
    const reading = core.facade.listThreads(caller(), {})
    await entered.promise
    const abort = new AbortController(),
      first = core.owner.shutdown({
        ...shutdownOptions(),
        signal: abort.signal,
      }),
      second = core.owner.shutdown(shutdownOptions())
    abort.abort()
    expect(await first).toMatchObject({
      status: 'incomplete',
      reason: 'cancelled',
    })
    barrier.resolve()
    expect(await reading).toMatchObject({ ok: true })
    expect(await second).toMatchObject({ status: 'stopped' })
  })

  test('关闭等待 Thread 原写入实际完成，已确认提交不会被停止改判回滚', async () => {
    const h = harness(),
      barrier = deferred(),
      entered = deferred()
    h.control.beforeCommit = async () => {
      entered.resolve()
      await barrier.promise
    }
    const core = h.create()
    await core.start()
    const create = core.facade.createThread(caller(), {})
    await entered.promise
    let ended = false
    const closing = core.owner.shutdown(shutdownOptions()).then((value) => {
      ended = true
      return value
    })
    await until(() => core.owner.inspect().waitPending)
    expect(ended).toBe(false)
    expect(await core.facade.listThreads(caller(), {})).toMatchObject(
      unavailable,
    )
    barrier.resolve()
    expect(await create).toMatchObject({ ok: true, value: { throughSeq: 1 } })
    expect(await closing).toMatchObject({ status: 'stopped' })
    expect(h.state.snapshots['thread-1']?.throughSeq).toBe(1)
  })

  test('查询取消要等原查询清理；不将取消信号传给已接纳 Turn', async () => {
    const h = harness(),
      run = channel(),
      query = deferred(),
      entered = deferred()
    h.execute.mockReturnValue(run.run)
    const core = h.create()
    await core.start()
    await core.facade.createThread(caller(), {})
    await core.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    h.control.beforeRead = async () => {
      entered.resolve()
      await query.promise
    }
    const abort = new AbortController(),
      reading = core.facade.readThread(
        caller(),
        { threadId: 'thread-1' },
        { signal: abort.signal },
      )
    await entered.promise
    abort.abort()
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(false)
    expect(h.interrupt).not.toHaveBeenCalled()
    h.control.beforeRead = undefined
    const closing = core.owner.shutdown(shutdownOptions())
    run.result.resolve()
    run.exit.resolve()
    await until(() => core.owner.inspect().waitPending)
    expect(core.owner.inspect().phase).toBe('stopping')
    query.resolve()
    await expect(reading).rejects.toThrow()
    expect(await closing).toMatchObject({ status: 'stopped' })
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })

  test('精确 interrupt 复用 Controller；finished 未退出时继续占槽', async () => {
    const h = harness(),
      run = channel()
    h.execute.mockReturnValue(run.run)
    const core = h.create()
    await core.start()
    await core.facade.createThread(caller(), {})
    await core.facade.startTurn(caller(), params())
    await until(() => h.execute.mock.calls.length === 1)
    await core.facade.interruptTurn(caller(), {
      threadId: 'thread-1',
      turnId: 'turn-1',
    })
    expect(h.execute.mock.calls[0]?.[0].context.signal.aborted).toBe(true)
    expect(h.state.snapshots['thread-1']?.activeTurnId).toBe('turn-1')
    const closing = core.owner.shutdown(shutdownOptions())
    run.result.resolve()
    await until(() => h.interrupt.mock.calls.length === 1)
    expect(core.owner.inspect().phase).toBe('stopping')
    run.exit.resolve()
    expect(await closing).toMatchObject({ status: 'stopped' })
    expect(h.state.turns[0]?.status).toBe('cancelled')
  })

  test('最大 facade 并发有界，过载不进入服务，退出后归还名额', async () => {
    const h = harness(),
      query = deferred(),
      entered = deferred()
    h.dependencies.maxFacadeCalls = 1
    h.control.beforeRead = async () => {
      entered.resolve()
      await query.promise
    }
    const core = h.create()
    await core.start()
    const first = core.facade.listThreads(caller(), {})
    await entered.promise
    const before = h.authorize.mock.calls.length
    expect(await core.facade.createThread(caller(), {})).toMatchObject(
      unavailable,
    )
    expect(h.authorize).toHaveBeenCalledTimes(before)
    query.resolve()
    await first
    expect(await core.facade.createThread(caller(), {})).toMatchObject({
      ok: true,
    })
    await core.owner.shutdown(shutdownOptions())
  })

  test('业务异常也归还 facade 容量，错误不被伪造成业务成功', async () => {
    const h = harness()
    h.dependencies.maxFacadeCalls = 1
    const core = h.create()
    await core.start()
    await expect(
      core.facade.createThread(caller(), { title: 1 } as never),
    ).rejects.toThrow()
    expect(await core.facade.createThread(caller(), {})).toMatchObject({
      ok: true,
    })
    await core.owner.shutdown(shutdownOptions())
  })

  for (const commitUnknown of [false, true]) {
    test(`Thread 提交未知保留原定位并关闭接纳，不报告 stopped：实际提交=${commitUnknown}`, async () => {
      const h = harness(),
        core = h.create()
      await core.start()
      h.control.unknown = true
      h.control.commitUnknown = commitUnknown
      expect(await core.facade.createThread(caller(), {})).toMatchObject({
        ok: false,
        error: {
          data: {
            code: 'RESULT_INDETERMINATE',
            retryable: false,
            threadId: 'thread-1',
          },
        },
      })
      expect(core.owner.pendingThreadCreations()).toEqual(['thread-1'])
      expect(Object.isFrozen(core.owner.pendingThreadCreations())).toBe(true)
      expect(await core.facade.createThread(caller(), {})).toMatchObject(
        unavailable,
      )
      expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
        status: 'incomplete',
        reason: 'wait-failed',
        snapshot: { phase: 'stopping' },
      })
      expect(h.calls.writes).toBe(1)
      expect(h.nextThreadId).toHaveBeenCalledTimes(1)
      expect(h.execute).not.toHaveBeenCalled()
    })
  }

  test('Turn 接纳提交未知继续使用 Controller 登记，不与 Thread 创建未知混用', async () => {
    const h = harness(),
      core = h.create()
    await core.start()
    await core.facade.createThread(caller(), {})
    h.control.unknown = true
    h.control.commitUnknown = true
    expect(await core.facade.startTurn(caller(), params())).toMatchObject({
      ok: false,
      error: { data: { code: 'RESULT_INDETERMINATE' } },
    })
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'incomplete',
      reason: 'unsettled',
      snapshot: { report: { admissions: [expect.anything()] } },
    })
    expect(core.owner.pendingThreadCreations()).toEqual([])
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.state.admissions).toHaveLength(1)
  })

  test('确认未提交不会产生未决登记或重试', async () => {
    const h = harness(),
      core = h.create()
    await core.start()
    h.control.failed = true
    await expect(core.facade.createThread(caller(), {})).rejects.toThrow(
      '确认未提交',
    )
    expect(core.owner.pendingThreadCreations()).toEqual([])
    expect(h.calls.writes).toBe(1)
    expect(await core.owner.shutdown(shutdownOptions())).toMatchObject({
      status: 'stopped',
    })
  })
})

describe('Core 构造严格接线', () => {
  for (const name of [
    'checkStartup',
    'resolveBinding',
    'resolveAdmissionPlan',
    'resolveOwnerScope',
    'authorizeDispatch',
    'verifySettlement',
    'scheduleDeadline',
  ] as const) {
    test(`缺少可信接线 ${name} 时同步拒绝`, () => {
      const h = harness()
      Reflect.deleteProperty(h.dependencies, name)
      expect(h.create).toThrow()
      expect(h.startup).not.toHaveBeenCalled()
      expect(h.calls.writes).toBe(0)
    })
  }
  for (const name of ['maxFacadeCalls', 'maxShutdownWaiters'] as const) {
    for (const value of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      test(`拒绝非法容量 ${name}=${value}`, () => {
        const h = harness()
        h.dependencies[name] = value
        expect(h.create).toThrow()
        expect(h.startup).not.toHaveBeenCalled()
      })
    }
  }
  test('Host 不匹配在任何启动/访问前拒绝', () => {
    const h = harness()
    h.dependencies.hostEpoch = 'other-host'
    expect(h.create).toThrow('同一 Host')
    expect(h.authorize).not.toHaveBeenCalled()
  })
  test('根参数 getter 不执行；隐藏字段、额外选项和显式 undefined verifyWait 拒绝', () => {
    const h = harness(),
      getter = mock(() => h.startup)
    const value = { ...h.dependencies }
    Object.defineProperty(value, 'checkStartup', {
      enumerable: true,
      configurable: true,
      get: getter,
    })
    expect(() => createHarnessCore(value)).toThrow()
    expect(getter).not.toHaveBeenCalled()
    Object.defineProperty(value, 'checkStartup', {
      enumerable: false,
      value: h.startup,
    })
    expect(() => createHarnessCore(value)).toThrow()
    expect(() =>
      createHarnessCore({ ...h.dependencies, container: {} } as never),
    ).toThrow()
    expect(() =>
      createHarnessCore({ ...h.dependencies, verifyWait: undefined } as never),
    ).toThrow()
  })
  test('服务 getter 不执行；Driver 重复由原注册器拒绝', () => {
    const h = harness(),
      getter = mock(() => h.now)
    h.dependencies.clock = Object.defineProperty({}, 'now', {
      get: getter,
    }) as never
    expect(h.create).toThrow()
    expect(getter).not.toHaveBeenCalled()
    h.dependencies.clock = { now: h.now }
    h.dependencies.drivers = [
      present(h.dependencies.drivers[0]),
      present(h.dependencies.drivers[0]),
    ]
    expect(h.create).toThrow()
    expect(h.execute).not.toHaveBeenCalled()
  })
})
