import { describe, expect, mock, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ThreadCreateParams,
  ThreadListResult,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  type CallerAccessResolver,
  createCallerAccess,
} from '../../src/access/caller-access'
import { createDriverRegistry } from '../../src/drivers/driver-registry'
import {
  createThreadService,
  type ThreadBinding,
  type ThreadBindingResolver,
  type ThreadServiceDependencies,
} from '../../src/runtime/thread-service'

/** 泛型事件返回按端口的嵌套只读规则物化，不保留可变别名。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 固定可信身份，不构造认证、网络或连接表。 */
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

/** 已提交投影夹具；activeTurnId 可以非空，查询不会启动或取消该执行。 */
function snapshot(): ThreadSnapshot {
  return {
    thread: {
      profileId: 'profile-1',
      threadId: 'thread-1',
      agentDefinitionId: 'agent-1',
      driver: 'native-loop',
      title: '原始标题',
      archived: false,
      origin: { type: 'root' },
      createdAt: 1000,
      updatedAt: 1000,
    },
    activeTurnId: null,
    throughSeq: 1,
  }
}

/** 绑定只提供 Thread 的固定选择，不在测试中构造模型或工具服务。 */
function binding(): ThreadBinding {
  return {
    agentDefinitionId: 'agent-1',
    driver: {
      kind: 'native-loop',
      capabilities: {
        interrupt: true,
        resume: false,
        steer: false,
        approvalBridge: false,
        contextInspection: 'full',
      },
    },
  }
}

/** 未被消费的仓储入口立即失败，防止服务越界读取历史或操作 Turn。 */
async function unused(): Promise<never> {
  throw new Error('不应消费此端口')
}

/** 通过显式握手模拟等待，不依赖墙钟速度。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

type WriteMode =
  | 'committed'
  | 'failed'
  | 'indeterminate'
  | 'reject-before'
  | 'reject-after'
  | 'rolled-back'
type Step = 'insert' | 'append' | 'save' | 'checkpoint'

/**
 * 仅供协调测试的事务替身：暂存副本直到显式提交，未实现 SQLite、锁或真实 Host fencing。
 * 可注入确认失败、提交未知及意外 reject；只有被实际消费的仓储有行为。
 */
function storage() {
  const state: {
    snapshot: ThreadSnapshot | null
    events: HarnessLifecycleEvent[]
    checkpoints: ThreadProjectionCheckpoint[]
  } = { snapshot: null, events: [], checkpoints: [] }
  const control = {
    mode: 'committed' as WriteMode,
    faultAt: null as Step | null,
    version: 1,
    commitUnknown: false,
    fault: new Error('测试存储异常'),
    readValue: undefined as ThreadSnapshot | null | undefined,
    page: { items: [], nextCursor: null } as ThreadListResult,
    beforeCommit: undefined as (() => Promise<void>) | undefined,
    beforeRead: undefined as (() => Promise<void>) | undefined,
    mutatePosition: undefined as
      | ((value: Record<string, unknown>) => void)
      | undefined,
    mutateEvent: undefined as ((event: unknown) => unknown) | undefined,
    repeatFactory: false,
    repeatWork: false,
  }
  const calls = {
    write: 0,
    read: 0,
    work: 0,
    steps: [] as Step[],
    scopes: [] as PersistenceScope[],
    options: [] as (PersistenceOperationOptions | undefined)[],
    listParams: [] as unknown[],
  }
  function view(data: typeof state): PersistenceReadView {
    return {
      projectorVersion: control.version,
      events: { read: unused },
      threads: {
        read: async () => {
          await control.beforeRead?.()
          return control.readValue === undefined
            ? data.snapshot
            : control.readValue
        },
        list: async (params) => {
          calls.listParams.push(params)
          await control.beforeRead?.()
          return control.page
        },
      },
      turns: { read: unused },
      items: { read: unused, history: unused },
      admissions: { find: unused },
      // 本用例不访问私有模型记录。
      modelAttempts: { read: unused, history: unused, remainingBudget: unused },
      contextCompactions: { read: unused, list: unused },
      toolInvocations: { read: unused, evidence: unused },
      toolApprovals: { read: unused },
      checkpoints: { latest: unused },
    }
  }
  function step(value: Step) {
    calls.steps.push(value)
    if (control.faultAt === value) throw control.fault
  }
  const port: HarnessPersistence = {
    read: async (scope, work, options) => {
      calls.read++
      calls.scopes.push(scope)
      calls.options.push(options)
      return work(view(state))
    },
    write: async (scope, work, options) => {
      calls.write++
      calls.scopes.push(scope)
      calls.options.push(options)
      if (control.mode === 'reject-before') throw control.fault
      const staged = structuredClone(state)
      const base = view(staged)
      const transaction: PersistenceTransaction = {
        ...base,
        threads: {
          ...base.threads,
          insert: async (thread) => {
            step('insert')
            if (staged.snapshot !== null) throw new Error('测试唯一约束冲突')
            staged.snapshot = structuredClone({
              thread,
              throughSeq: 0,
              activeTurnId: null,
            })
          },
          save: async (value, expected) => {
            step('save')
            if (expected !== staged.snapshot?.throughSeq)
              throw new Error('测试 CAS 失败')
            staged.snapshot = structuredClone(value)
          },
        },
        events: {
          ...base.events,
          append: async (threadId, expected, create) => {
            step('append')
            if (expected !== staged.events.length)
              throw new Error('测试日志头不一致')
            const position = {
              schemaVersion: 1 as const,
              eventId: 'event-1',
              profileId: scope.principal.profileId,
              threadId,
              seq: staged.events.length + 1,
              occurredAt: '2026-11-14T00:00:00.000Z',
            }
            control.mutatePosition?.(position)
            const event = create(position)
            if (control.repeatFactory) create(position)
            staged.events.push(HarnessLifecycleEventSchema.parse(event))
            return structuredClone(
              control.mutateEvent ? control.mutateEvent(event) : event,
            ) as ReadonlyData<typeof event>
          },
        },
        turns: { ...base.turns, insert: unused, save: unused },
        items: { ...base.items, insert: unused, save: unused },
        admissions: { ...base.admissions, insert: unused },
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
            staged.checkpoints.push(structuredClone(value))
          },
        },
      }
      try {
        calls.work++
        const decision = await work(transaction)
        if (control.repeatWork) {
          calls.work++
          await work(transaction)
        }
        await control.beforeCommit?.()
        if (decision.action !== 'commit')
          throw new Error('Thread 创建应请求提交')
        if (control.mode === 'failed')
          return { status: 'failed', cause: control.fault }
        if (control.mode === 'rolled-back')
          return { status: 'rolled-back', value: decision.value, events: [] }
        if (control.mode === 'committed' || control.commitUnknown)
          Object.assign(state, staged)
        if (control.mode === 'reject-after') throw control.fault
        if (control.mode === 'indeterminate')
          return { status: 'indeterminate', cause: control.fault }
        return {
          status: 'committed',
          value: decision.value,
          events: staged.events,
        }
      } catch (cause) {
        if (control.mode === 'reject-after') throw cause
        return { status: 'failed', cause }
      }
    },
  }
  return { state, control, calls, port }
}

/** 每例独立注入测试授权与静态 Driver，不提供生产默认放行。 */
function harness() {
  const database = storage()
  const authorize = mock(async () => ({
    allowed: true as const,
    authorization: { scopeId: 'storage-scope', policyRevision: 'policy-v1' },
  }))
  const resolveBinding = mock<ThreadBindingResolver>(async () => ({
    ok: true,
    value: binding(),
  }))
  const nextThreadId = mock(() => 'thread-1')
  const now = mock(() => 1000)
  const execute = mock((): never => {
    throw new Error('不应启动 Driver')
  })
  const interrupt = mock(unused)
  const capabilities = binding().driver.capabilities
  const dependencies: ThreadServiceDependencies = {
    hostEpoch: 'host-1',
    callerAccess: createCallerAccess('host-1', authorize),
    persistence: database.port,
    clock: { now },
    ids: { nextThreadId },
    driverRegistry: createDriverRegistry([
      { kind: 'native-loop', capabilities, execute, interrupt },
    ]),
    resolveBinding,
  }
  return {
    ...database,
    authorize,
    resolveBinding,
    nextThreadId,
    now,
    execute,
    interrupt,
    dependencies,
    service: () => createThreadService(dependencies),
  }
}

describe('root Thread 同事务创建', () => {
  test('固定绑定、创建事实、公共投影和检查点同一回调提交', async () => {
    const h = harness()
    const result = await h.service().createThread(caller(), {
      title: '  保留原文 😀  ',
      agentDefinitionId: 'agent-1',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('应创建成功')
    expect(result.value).toEqual({
      ...snapshot(),
      thread: { ...snapshot().thread, title: '  保留原文 😀  ' },
    })
    expect(h.calls.steps).toEqual(['insert', 'append', 'save', 'checkpoint'])
    expect(h.calls.write).toBe(1)
    expect(h.calls.read).toBe(0)
    expect(h.calls.work).toBe(1)
    expect(h.calls.scopes[0]).toEqual({
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
      authorization: { scopeId: 'storage-scope', policyRevision: 'policy-v1' },
      access: 'write',
    })
    expect(h.calls.options).toEqual([undefined])
    expect(h.resolveBinding).toHaveBeenCalledWith({
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
      agentDefinitionId: 'agent-1',
      source: 'root',
    })
    expect(h.state.snapshot).toEqual(result.value)
    expect(h.state.events).toHaveLength(1)
    const fact = h.state.events[0]
    expect(fact?.type).toBe('thread/created')
    expect(fact?.seq).toBe(1)
    expect(h.state.checkpoints).toEqual([
      { projectorVersion: 1, snapshot: result.value, turns: [], items: [] },
    ])
    expect(Object.isFrozen(result.value.thread.origin)).toBe(true)
    expect(h.execute).not.toHaveBeenCalled()
    expect(h.interrupt).not.toHaveBeenCalled()
  })

  test('没有默认 Agent/Driver；省略标题固定为空原文，配置来自可信委托', async () => {
    const h = harness()
    const result = await h.service().createThread(caller(), {})
    expect(result.ok && result.value.thread.title).toBe('')
    expect(h.resolveBinding.mock.calls[0]?.[0]).toEqual({
      source: 'root',
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    })
  })

  test('提交确认前没有成功返回或可读取的新 Thread', async () => {
    const h = harness()
    const ready = deferred<void>()
    const release = deferred<void>()
    h.control.beforeCommit = async () => {
      ready.resolve()
      await release.promise
    }
    let returned = false
    const pending = h
      .service()
      .createThread(caller(), {})
      .then((result) => {
        returned = true
        return result
      })
    await ready.promise
    expect(returned).toBe(false)
    expect(h.state.snapshot).toBeNull()
    expect(h.state.events).toEqual([])
    release.resolve()
    expect((await pending).ok).toBe(true)
    expect(h.state.snapshot?.throughSeq).toBe(1)
  })

  test.each(['insert', 'append', 'save', 'checkpoint'] as const)(
    '中途 %s 失败不泄漏暂存结果，不重跑回调',
    async (step) => {
      const h = harness()
      h.control.faultAt = step
      await expect(h.service().createThread(caller(), {})).rejects.toBe(
        h.control.fault,
      )
      expect(h.state).toEqual({ snapshot: null, events: [], checkpoints: [] })
      expect(h.calls.write).toBe(1)
      expect(h.calls.work).toBe(1)
      expect(h.execute).not.toHaveBeenCalled()
    },
  )

  test.each([false, true])(
    '提交未知时可能实际提交=%s，返回原定位且不重做',
    async (committed) => {
      const h = harness()
      h.control.mode = 'indeterminate'
      h.control.commitUnknown = committed
      const result = await h.service().createThread(caller(), {})
      expect(result).toEqual({
        ok: false,
        error: {
          message: 'Thread 创建提交结果尚未确认，请核对原线程',
          data: {
            code: 'RESULT_INDETERMINATE',
            retryable: false,
            threadId: 'thread-1',
          },
        },
      })
      expect(h.state.snapshot !== null).toBe(committed)
      expect(h.calls.write).toBe(1)
      expect(h.nextThreadId).toHaveBeenCalledTimes(1)
      expect(h.execute).not.toHaveBeenCalled()
    },
  )

  test.each(['reject-before', 'reject-after'] as const)(
    '意外 %s 不能推导回滚或自动重试',
    async (mode) => {
      const h = harness()
      h.control.mode = mode
      h.control.commitUnknown = true
      const result = await h.service().createThread(caller(), {})
      expect(!result.ok && result.error.data.code).toBe('RESULT_INDETERMINATE')
      expect(!result.ok && result.error.data.threadId).toBe('thread-1')
      expect(h.calls.write).toBe(1)
    },
  )

  test('confirmed failed 与主动回滚结果不混作未知或假成功', async () => {
    const failed = harness()
    failed.control.mode = 'failed'
    await expect(failed.service().createThread(caller(), {})).rejects.toBe(
      failed.control.fault,
    )
    const rolledBack = harness()
    rolledBack.control.mode = 'rolled-back'
    await expect(
      rolledBack.service().createThread(caller(), {}),
    ).rejects.toThrow('主动回滚')
  })

  test('公共 create 没有幂等键，ID 冲突明确失败而非返回旧 Thread', async () => {
    const h = harness()
    const service = h.service()
    expect((await service.createThread(caller(), {})).ok).toBe(true)
    await expect(service.createThread(caller(), {})).rejects.toThrow('唯一约束')
    expect(h.state.events).toHaveLength(1)
  })
})

describe('创建前可信解析与冻结', () => {
  test.each(['denied', 'old-host'])(
    '拒绝 %s 后不解析绑定、不分配 ID、不写入',
    async (reason) => {
      const h = harness()
      const service =
        reason === 'denied'
          ? createThreadService({
              ...h.dependencies,
              callerAccess: createCallerAccess('host-1', async () => ({
                allowed: false,
              })),
            })
          : h.service()
      const input = caller()
      if (reason === 'old-host') Object.assign(input, { hostEpoch: 'old-host' })
      const result = await service.createThread(input, {})
      expect(!result.ok && result.error.data.code).toBe(
        reason === 'denied' ? 'PERMISSION_DENIED' : 'HOST_UNAVAILABLE',
      )
      expect(h.resolveBinding).not.toHaveBeenCalled()
      expect(h.nextThreadId).not.toHaveBeenCalled()
      expect(h.calls.write).toBe(0)
    },
  )

  test('internal 入口同样授权，可信 Profile 固定创建归属', async () => {
    const h = harness()
    const result = await h.service().createThread(
      {
        type: 'internal',
        hostEpoch: 'host-1',
        principal: { profileId: 'profile-1', subjectId: 'scheduler' },
      },
      {},
    )
    expect(result.ok && result.value.thread.profileId).toBe('profile-1')
    expect(h.authorize).toHaveBeenCalledTimes(1)
  })

  test('绑定拒绝和后端异常不构造默认配置', async () => {
    const h = harness()
    const error = {
      message: '定义已失效',
      data: { code: 'STALE_RESOURCE' as const, retryable: false },
    }
    h.resolveBinding.mockResolvedValue({ ok: false, error })
    expect(await h.service().createThread(caller(), {})).toEqual({
      ok: false,
      error,
    })
    h.resolveBinding.mockRejectedValue(h.control.fault)
    await expect(h.service().createThread(caller(), {})).rejects.toBe(
      h.control.fault,
    )
    expect(h.calls.write).toBe(0)
  })

  test.each(['kind', 'capabilities'])(
    '静态 Driver %s 不匹配时不创建 Thread',
    async (reason) => {
      const h = harness()
      const value = binding()
      const raw = structuredClone(value)
      if (reason === 'kind') Object.assign(raw.driver, { kind: 'acp' })
      else Object.assign(raw.driver.capabilities, { interrupt: false })
      h.resolveBinding.mockResolvedValue({ ok: true, value: raw })
      const result = await h.service().createThread(caller(), {})
      expect(!result.ok && result.error.data.code).toBe(
        reason === 'kind' ? 'CAPABILITY_UNSUPPORTED' : 'STALE_RESOURCE',
      )
      expect(h.calls.write).toBe(0)
      expect(h.nextThreadId).not.toHaveBeenCalled()
    },
  )

  test('等待绑定期间改写 Caller/参数/绑定原对象不影响拟提交内容', async () => {
    const h = harness()
    const inputCaller = caller()
    const params = { title: '原始标题', agentDefinitionId: 'agent-1' }
    const started = deferred<void>()
    const release = deferred<void>()
    const selected = structuredClone(binding())
    h.resolveBinding.mockImplementation(async (value) => {
      expect(Object.isFrozen(value.principal)).toBe(true)
      started.resolve()
      await release.promise
      return { ok: true, value: selected }
    })
    const pending = h.service().createThread(inputCaller, params)
    await started.promise
    params.title = '改写标题'
    params.agentDefinitionId = 'other'
    if (inputCaller.type === 'connection')
      Object.assign(inputCaller.session, { profileId: 'other' })
    h.control.beforeCommit = async () => {
      Object.assign(selected, { agentDefinitionId: 'changed-after-capture' })
    }
    release.resolve()
    const result = await pending
    expect(result.ok && result.value.thread.title).toBe('原始标题')
    expect(result.ok && result.value.thread.profileId).toBe('profile-1')
    expect(result.ok && result.value.thread.agentDefinitionId).toBe('agent-1')
    expect(Object.isFrozen(params)).toBe(false)
    expect(Object.isFrozen(selected)).toBe(false)
  })

  test.each(['', null, 123])('非法生成身份 %j 不进入事务', async (id) => {
    const h = harness()
    h.nextThreadId.mockReturnValue(id as string)
    await expect(h.service().createThread(caller(), {})).rejects.toThrow()
    expect(h.calls.write).toBe(0)
  })

  test.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])(
    '非法墙钟 %j 不进入事务',
    async (time) => {
      const h = harness()
      h.now.mockReturnValue(time)
      await expect(h.service().createThread(caller(), {})).rejects.toThrow()
      expect(h.calls.write).toBe(0)
    },
  )
})

describe('受控读取与分页', () => {
  test.each(['read', 'list'] as const)(
    '授权等待期间 %s 的 Caller/目标/选项不被外部改写',
    async (method) => {
      const h = harness()
      h.control.readValue = snapshot()
      const started = deferred<void>()
      const release = deferred<void>()
      const original = new AbortController()
      const options = { signal: original.signal }
      const inputCaller = caller()
      const params = { threadId: 'thread-1' }
      const listing = { cursor: 'original-cursor' }
      const callerAccess = createCallerAccess('host-1', async () => {
        started.resolve()
        await release.promise
        return {
          allowed: true,
          authorization: { scopeId: 's', policyRevision: 'p' },
        }
      })
      const service = createThreadService({ ...h.dependencies, callerAccess })
      const pending =
        method === 'read'
          ? service.readThread(inputCaller, params, options)
          : service.listThreads(inputCaller, listing, options)
      await started.promise
      if (inputCaller.type === 'connection')
        Object.assign(inputCaller.session, { profileId: 'other' })
      params.threadId = 'other-thread'
      listing.cursor = 'replacement-cursor'
      options.signal = new AbortController().signal
      release.resolve()
      expect((await pending).ok).toBe(true)
      expect(h.calls.options[0]?.signal).toBe(original.signal)
      expect(h.calls.scopes[0]?.principal.profileId).toBe('profile-1')
      if (method === 'list')
        expect(h.calls.listParams[0]).toEqual({ cursor: 'original-cursor' })
      expect(Object.isFrozen(options)).toBe(false)
    },
  )

  test('读取后端异常直接拒绝，不把失败包装成空列表', async () => {
    const h = harness()
    h.control.beforeRead = async () => {
      throw h.control.fault
    }
    await expect(h.service().listThreads(caller(), {})).rejects.toBe(
      h.control.fault,
    )
    expect(h.calls.read).toBe(1)
  })

  test('读取活跃/内部 Thread 只返回同一持久边界，不启动运行或恢复', async () => {
    const h = harness()
    const value = snapshot()
    value.activeTurnId = 'active-turn'
    value.throughSeq = 8
    value.thread.origin = {
      type: 'delegation',
      delegationId: 'delegation-1',
      parentThreadId: 'parent-thread',
    }
    h.control.readValue = value
    const result = await h
      .service()
      .readThread(caller(), { threadId: 'thread-1' })
    expect(result).toEqual({ ok: true, value })
    expect(h.calls.scopes[0]?.access).toBe('read')
    value.thread.title = '后改'
    expect(result.ok && result.value.thread.title).toBe('原始标题')
    expect(h.calls.write).toBe(0)
    expect(h.resolveBinding).not.toHaveBeenCalled()
    expect(h.execute).not.toHaveBeenCalled()
  })

  test('授权范围内不存在返回 STALE_RESOURCE，不伪造空快照', async () => {
    const h = harness()
    const result = await h
      .service()
      .readThread(caller(), { threadId: 'missing-thread' })
    expect(!result.ok && result.error.data.code).toBe('STALE_RESOURCE')
  })

  test('分页原样传递不透明 cursor/筛选，默认值不由 Core 硬编码', async () => {
    const h = harness()
    const params = {
      cursor: 'opaque-cursor',
      limit: 2,
      query: '历史原文',
      archived: true,
      includeInternal: true,
    }
    const thread = snapshot().thread
    thread.archived = true
    thread.origin = {
      type: 'delegation',
      delegationId: 'delegation-1',
      parentThreadId: 'parent',
    }
    h.control.page = { items: [thread], nextCursor: 'next-opaque' }
    const result = await h.service().listThreads(caller(), params)
    expect(result).toEqual({ ok: true, value: h.control.page })
    expect(h.calls.listParams[0]).toEqual(params)
    expect(Object.isFrozen(h.calls.listParams[0])).toBe(true)
    expect(h.calls.scopes[0]?.access).toBe('read')
    h.control.page.items.length = 0
    expect(result.ok && result.value.items.length).toBe(1)
    expect(h.calls.write).toBe(0)
  })

  test('允许带续页的空扫描页；不补造结果或递归拉取下一页', async () => {
    const h = harness()
    h.control.page = { items: [], nextCursor: 'scan-next' }
    expect(await h.service().listThreads(caller(), {})).toEqual({
      ok: true,
      value: { items: [], nextCursor: 'scan-next' },
    })
    expect(h.calls.read).toBe(1)
    expect(h.calls.listParams).toEqual([{}])
  })

  test.each(['profile', 'target', 'zero'])(
    '拒绝后端读取越界：%s',
    async (field) => {
      const h = harness()
      const value = snapshot()
      if (field === 'profile') value.thread.profileId = 'other'
      if (field === 'target') value.thread.threadId = 'other'
      if (field === 'zero') value.throughSeq = 0
      h.control.readValue = value
      await expect(
        h.service().readThread(caller(), { threadId: 'thread-1' }),
      ).rejects.toThrow('边界不一致')
    },
  )

  test.each(['profile', 'archived', 'internal', 'limit', 'duplicate'])(
    '坏列表 %s 直接拒绝，不内存裁剪',
    async (field) => {
      const h = harness()
      const thread = snapshot().thread
      h.control.page.items = [thread]
      if (field === 'profile') thread.profileId = 'other'
      if (field === 'archived') thread.archived = true
      if (field === 'internal')
        thread.origin = {
          type: 'delegation',
          delegationId: 'd',
          parentThreadId: 'p',
        }
      if (field === 'limit')
        h.control.page.items.push({ ...thread, threadId: 'thread-2' })
      if (field === 'duplicate')
        h.control.page.items.push(structuredClone(thread))
      await expect(
        h.service().listThreads(caller(), { limit: 1 }),
      ).rejects.toThrow()
      expect(h.calls.read).toBe(1)
    },
  )

  test.each(['read', 'list'] as const)(
    '取消已发生时不开始 %s 或授权',
    async (method) => {
      const h = harness()
      const controller = new AbortController()
      controller.abort('cancel-query')
      const service = h.service()
      const pending =
        method === 'read'
          ? service.readThread(
              caller(),
              { threadId: 'thread-1' },
              { signal: controller.signal },
            )
          : service.listThreads(caller(), {}, { signal: controller.signal })
      await expect(pending).rejects.toBe('cancel-query')
      expect(h.authorize).not.toHaveBeenCalled()
      expect(h.calls.read).toBe(0)
    },
  )

  test.each(['read', 'list'] as const)(
    '取消进行中的 %s 等本次读取收尾后拒绝，不误关 Thread',
    async (method) => {
      const h = harness()
      h.control.readValue = snapshot()
      const started = deferred<void>()
      const release = deferred<void>()
      const controller = new AbortController()
      h.control.beforeRead = async () => {
        started.resolve()
        await release.promise
      }
      const service = h.service()
      const pending =
        method === 'read'
          ? service.readThread(
              caller(),
              { threadId: 'thread-1' },
              { signal: controller.signal },
            )
          : service.listThreads(caller(), {}, { signal: controller.signal })
      await started.promise
      controller.abort('stop-read')
      expect(h.calls.options[0]?.signal).toBe(controller.signal)
      release.resolve()
      await expect(pending).rejects.toBe('stop-read')
      expect(Object.isFrozen(controller.signal)).toBe(false)
      expect(h.interrupt).not.toHaveBeenCalled()
      expect(h.calls.write).toBe(0)
    },
  )
})

describe('严格 DTO 和端口边界', () => {
  test('构造不取得资源，Host 接线必须相同，绑定委托不能缺失', () => {
    const h = harness()
    const service = h.service()
    expect(Object.keys(service).sort()).toEqual([
      'createThread',
      'listThreads',
      'readThread',
    ])
    expect(h.calls.write).toBe(0)
    expect(h.resolveBinding).not.toHaveBeenCalled()
    expect(() =>
      createThreadService({ ...h.dependencies, hostEpoch: 'other-host' }),
    ).toThrow('同一 Host')
    expect(() =>
      createThreadService({
        ...h.dependencies,
        resolveBinding: undefined,
      } as unknown as ThreadServiceDependencies),
    ).toThrow('可信绑定')
  })

  test.each(['profileId', 'origin', 'driver', 'signal'])(
    '创建参数不能自选 %s',
    async (key) => {
      const h = harness()
      const params = { [key]: 'client-choice' } as ThreadCreateParams
      await expect(h.service().createThread(caller(), params)).rejects.toThrow()
      expect(h.calls.write).toBe(0)
    },
  )

  test.each(['agent', 'extra', 'secret', 'caps', 'malformed-result'])(
    '拒绝坏绑定：%s',
    async (field) => {
      const h = harness()
      const raw = structuredClone(binding())
      if (field === 'agent')
        Object.assign(raw, { agentDefinitionId: 'different-agent' })
      if (field === 'extra') Object.assign(raw, { profileId: 'other' })
      if (field === 'secret')
        Object.assign(raw.driver, { apiKey: 'not-a-real-key' })
      if (field === 'caps') Object.assign(raw.driver, { capabilities: {} })
      h.resolveBinding.mockResolvedValue(
        field === 'malformed-result'
          ? ({ ok: true, value: raw, error: {} } as unknown as Awaited<
              ReturnType<ThreadBindingResolver>
            >)
          : { ok: true, value: raw },
      )
      await expect(
        h.service().createThread(caller(), { agentDefinitionId: 'agent-1' }),
      ).rejects.toThrow()
      expect(h.calls.write).toBe(0)
    },
  )

  test.each(['create', 'read', 'list'] as const)(
    '拒绝 %s 的未知投影版本，不自动修复',
    async (method) => {
      const h = harness()
      h.control.version = 2
      const service = h.service()
      const pending =
        method === 'create'
          ? service.createThread(caller(), {})
          : method === 'read'
            ? service.readThread(caller(), { threadId: 'thread-1' })
            : service.listThreads(caller(), {})
      await expect(pending).rejects.toThrow('投影版本')
      expect(h.state.events).toEqual([])
    },
  )

  test.each(['profileId', 'threadId', 'seq', 'schemaVersion'])(
    '创建事件分配的 %s 不能替换固定关联',
    async (key) => {
      const h = harness()
      h.control.mutatePosition = (position) => {
        position[key] = key === 'seq' || key === 'schemaVersion' ? 2 : 'other'
      }
      await expect(h.service().createThread(caller(), {})).rejects.toThrow()
      expect(h.state.snapshot).toBeNull()
    },
  )

  test('事件返回内容、工厂/事务回调重复均不能发布创建', async () => {
    for (const reason of ['returned-event', 'factory', 'work']) {
      const h = harness()
      if (reason === 'returned-event')
        h.control.mutateEvent = (input) => ({
          ...(input as object),
          eventId: 'replaced',
        })
      if (reason === 'factory') h.control.repeatFactory = true
      if (reason === 'work') h.control.repeatWork = true
      await expect(h.service().createThread(caller(), {})).rejects.toThrow()
      expect(h.state.events).toEqual([])
      expect(h.calls.steps.filter((step) => step === 'insert')).toHaveLength(1)
    }
  })

  test('DTO/选项 getter 不执行，拒绝非法原型和隐藏字段', async () => {
    const h = harness()
    const getter = mock(() => {
      throw new Error('不应读取')
    })
    const params = Object.defineProperty({}, 'title', {
      enumerable: true,
      get: getter,
    })
    await expect(h.service().createThread(caller(), params)).rejects.toThrow()
    const options = Object.defineProperty({}, 'signal', {
      enumerable: true,
      get: getter,
    })
    await expect(
      h.service().listThreads(caller(), {}, options),
    ).rejects.toThrow()
    await expect(
      h
        .service()
        .createThread(
          caller(),
          Object.assign(Object.create({ inherited: true }), { title: 'bad' }),
        ),
    ).rejects.toThrow()
    await expect(
      h
        .service()
        .createThread(
          caller(),
          Object.defineProperty({}, 'hidden', { value: true }),
        ),
    ).rejects.toThrow()
    expect(getter).not.toHaveBeenCalled()
  })

  test('查询返回的 getter 同样拒绝，异常不变成空列表', async () => {
    const h = harness()
    const getter = mock(() => {
      throw new Error('不应读取')
    })
    h.control.page = Object.defineProperty({ nextCursor: null }, 'items', {
      enumerable: true,
      get: getter,
    }) as ThreadListResult
    await expect(h.service().listThreads(caller(), {})).rejects.toThrow()
    expect(getter).not.toHaveBeenCalled()
  })

  test('访问委托不能换目标或主体，即使返回结果类型伪装正确', async () => {
    const h = harness()
    const real = h.dependencies.callerAccess
    const swapped: CallerAccessResolver = {
      hostEpoch: real.hostEpoch,
      resolve: async (...args) => {
        const result = await real.resolve(...args)
        if (!result.ok) return result
        const raw = structuredClone(result.value)
        Object.assign(raw.scope.principal, { subjectId: 'other-subject' })
        return { ok: true, value: raw }
      },
    }
    const service = createThreadService({
      ...h.dependencies,
      callerAccess: swapped,
    })
    await expect(
      service.readThread(caller(), { threadId: 'thread-1' }),
    ).rejects.toThrow('范围')
    expect(h.calls.read).toBe(0)
  })
})
