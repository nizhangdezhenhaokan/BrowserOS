/** 验证公共历史协调与失败边界；读取替身不证明真实数据库的版本保留或游标安全。 */
import { describe, expect, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import type {
  HistoryReadParams,
  HistoryReadResult,
} from '@browseros/harness-protocol/app/history'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  type CallerAccessResolver,
  createCallerAccess,
} from '../../src/access/caller-access'
import {
  createHistoryService,
  type HistoryServiceDependencies,
} from '../../src/history/history-service'

/** 两种可信入口使用同一主体；不构造认证后端。 */
function caller(connection = false): CallerContext {
  return connection
    ? {
        type: 'connection',
        hostEpoch: 'host-1',
        session: {
          profileId: 'profile-1',
          subjectId: 'subject-1',
          connectionId: 'connection-1',
        },
      }
    : {
        type: 'internal',
        hostEpoch: 'host-1',
        principal: { profileId: 'profile-1', subjectId: 'subject-1' },
      }
}

/** 当前水位可以高于续页绑定的旧水位；活跃槽位不受查询影响。 */
function snapshot(): ThreadSnapshot {
  return {
    thread: {
      threadId: 'thread-1',
      profileId: 'profile-1',
      agentDefinitionId: 'agent-1',
      driver: 'native-loop',
      title: '',
      archived: false,
      origin: { type: 'root' },
      createdAt: 100,
      updatedAt: 110,
    },
    throughSeq: 10,
    activeTurnId: 'turn-active',
  }
}

/** 公开助手投影仅含展示文本，不承担完整模型历史职责。 */
function item(seq = 2, text = '旧文本'): ThreadItem {
  return {
    profileId: 'profile-1',
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: `item-${seq}`,
    createdAt: 100,
    updatedAt: 100,
    createdSeq: seq,
    lastSeq: seq,
    payload: { type: 'assistant_message', text, status: 'in_progress' },
  }
}

function page(): HistoryReadResult {
  return {
    profileId: 'profile-1',
    threadId: 'thread-1',
    throughSeq: 10,
    items: [item()],
    nextCursor: null,
  }
}

/** 仅用于故障注入的可变副本；生产授权结果保持原只读契约。 */
type MutableData<T> = T extends readonly (infer I)[]
  ? MutableData<I>[]
  : T extends object
    ? { -readonly [K in keyof T]: MutableData<T[K]> }
    : T
type AccessSuccess = MutableData<
  Extract<Awaited<ReturnType<CallerAccessResolver['resolve']>>, { ok: true }>
>

/** 显式握手控制取消时点，不用 sleep 猜异步顺序。 */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function unused(): Promise<never> {
  throw new Error('历史服务不得消费执行、写入或其他仓储')
}

/** 只实现实际消费的 read/Thread/history；其他入口一旦被调用即失败。 */
function harness() {
  const calls = {
    authorize: 0,
    read: 0,
    thread: 0,
    history: 0,
    released: 0,
    scopes: [] as PersistenceScope[],
    params: [] as HistoryReadParams[],
    options: [] as (RuntimeReadOptions | undefined)[],
  }
  const control = {
    allowed: true,
    version: 1,
    repeatRead: false,
    bypassRead: false,
    snapshot: snapshot() as unknown,
    page: page() as unknown,
    mutateAccess: undefined as ((access: unknown) => unknown) | undefined,
    atAuthorization: undefined as (() => Promise<void>) | undefined,
    atRead: undefined as (() => Promise<void>) | undefined,
    atThread: undefined as (() => Promise<void>) | undefined,
    atHistory: undefined as (() => Promise<void>) | undefined,
    afterRead: undefined as (() => Promise<void>) | undefined,
  }
  const access = createCallerAccess('host-1', async (_request, options) => {
    calls.authorize++
    calls.options.push(options)
    await control.atAuthorization?.()
    return control.allowed
      ? {
          allowed: true,
          authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
        }
      : { allowed: false }
  })
  const callerAccess: CallerAccessResolver = {
    hostEpoch: 'host-1',
    resolve: async (...args) => {
      const result = await access.resolve(...args)
      return (control.mutateAccess?.(structuredClone(result)) ??
        result) as typeof result
    },
  }
  const view: PersistenceReadView = {
    get projectorVersion() {
      return control.version
    },
    threads: {
      read: async () => {
        calls.thread++
        await control.atThread?.()
        return control.snapshot as ThreadSnapshot | null
      },
      list: unused,
    },
    items: {
      read: unused,
      history: async (params) => {
        calls.history++
        calls.params.push(structuredClone(params))
        await control.atHistory?.()
        return control.page as HistoryReadResult
      },
    },
    events: { read: unused },
    turns: { read: unused },
    admissions: { find: unused },
    // 本用例不访问私有模型记录。
    modelAttempts: { read: unused, history: unused, remainingBudget: unused },
    contextCompactions: { read: unused, list: unused },
    toolInvocations: { read: unused, evidence: unused },
    toolApprovals: { read: unused },
    checkpoints: { latest: unused },
  }
  const persistence: HistoryServiceDependencies['persistence'] = {
    read: async (scope, work, options) => {
      calls.read++
      calls.scopes.push(scope)
      calls.options.push(options)
      await control.atRead?.()
      try {
        if (control.bypassRead) return undefined as never
        const result = await work(view)
        if (control.repeatRead) await work(view)
        await control.afterRead?.()
        return result
      } finally {
        calls.released++
      }
    },
  }
  const dependencies: HistoryServiceDependencies = {
    hostEpoch: 'host-1',
    callerAccess,
    persistence,
    limits: { defaultPageSize: 2, maxPageSize: 3 },
  }
  return {
    calls,
    control,
    dependencies,
    service: () => createHistoryService(dependencies),
  }
}

describe('公共历史的可信范围与固定边界', () => {
  for (const connection of [false, true]) {
    test(`${connection ? '连接' : '内部'}入口逐次授权，只读取原范围`, async () => {
      const h = harness()
      const service = h.service()
      const result = await service.readHistory(caller(connection), {
        threadId: 'thread-1',
      })
      expect(result).toEqual({ ok: true, value: page() })
      expect(h.calls.params).toEqual([
        { threadId: 'thread-1', limit: 2, throughSeq: 10 },
      ])
      expect(h.calls.scopes[0]).toEqual({
        hostEpoch: 'host-1',
        principal: { profileId: 'profile-1', subjectId: 'subject-1' },
        authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
        access: 'read',
      })
      h.control.allowed = false
      expect(
        await service.readHistory(caller(connection), { threadId: 'thread-1' }),
      ).toMatchObject({
        ok: false,
        error: { data: { code: 'PERMISSION_DENIED' } },
      })
      expect(h.calls.authorize).toBe(2)
      expect(h.calls.read).toBe(1)
      expect(h.calls.released).toBe(1)
      expect(Object.keys(service)).toEqual(['readHistory'])
      expect(Object.isFrozen(service)).toBe(true)
    })
  }

  test('旧 Host 在授权后端和存储之前拒绝', async () => {
    const h = harness()
    expect(
      await h.service().readHistory(
        { ...caller(), hostEpoch: 'old' },
        {
          threadId: 'thread-1',
        },
      ),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    })
    expect(h.calls.authorize).toBe(0)
    expect(h.calls.read).toBe(0)
  })

  test('没有线程返回明确失效，不读取或伪造空历史', async () => {
    const h = harness()
    h.control.snapshot = null
    expect(
      await h.service().readHistory(caller(), { threadId: 'thread-1' }),
    ).toMatchObject({
      ok: false,
      error: { data: { code: 'STALE_RESOURCE', threadId: 'thread-1' } },
    })
    expect(h.calls.history).toBe(0)
    expect(h.calls.released).toBe(1)
  })

  test('未来边界明确拒绝，不默默收紧到当前水位', async () => {
    const h = harness()
    expect(
      await h
        .service()
        .readHistory(caller(), { threadId: 'thread-1', throughSeq: 11 }),
    ).toMatchObject({ ok: false, error: { data: { code: 'STALE_RESOURCE' } } })
    expect(h.calls.history).toBe(0)
  })

  for (const throughSeq of [0, 5, 10]) {
    test(`显式固定边界 ${throughSeq} 原样读取`, async () => {
      const h = harness()
      h.control.page = { ...page(), throughSeq, items: [] }
      const result = await h
        .service()
        .readHistory(caller(), { threadId: 'thread-1', throughSeq })
      expect(result).toMatchObject({
        ok: true,
        value: { throughSeq, items: [] },
      })
      expect(h.calls.params[0]?.throughSeq).toBe(throughSeq)
    })
  }

  test('续页未给边界时不注入当前水位，不解码或转换不透明 cursor', async () => {
    const h = harness()
    h.control.page = { ...page(), throughSeq: 5 }
    const cursor = ' opaque/非数字:token '
    expect(
      await h.service().readHistory(caller(), { threadId: 'thread-1', cursor }),
    ).toMatchObject({ ok: true, value: { throughSeq: 5 } })
    expect(h.calls.params[0]).toEqual({
      threadId: 'thread-1',
      cursor,
      limit: 2,
    })
    expect(Object.hasOwn(h.calls.params[0] ?? {}, 'throughSeq')).toBe(false)
  })

  test('续页显式边界保留，不能覆盖游标的存储校验', async () => {
    const h = harness()
    h.control.page = { ...page(), throughSeq: 5 }
    await h.service().readHistory(caller(), {
      threadId: 'thread-1',
      cursor: 'c1',
      throughSeq: 5,
    })
    expect(h.calls.params[0]).toEqual({
      threadId: 'thread-1',
      cursor: 'c1',
      throughSeq: 5,
      limit: 2,
    })
  })

  for (const [limit, expected] of [
    [1, 1],
    [3, 3],
    [100, 3],
    [Number.MAX_SAFE_INTEGER, 3],
  ] as const) {
    test(`请求页大小 ${limit} 受服务上限约束`, async () => {
      const h = harness()
      await h.service().readHistory(caller(), { threadId: 'thread-1', limit })
      expect(h.calls.params[0]?.limit).toBe(expected)
    })
  }
})

describe('坏存储结果与替换授权一律拒绝', () => {
  const invalidPages: [string, () => unknown][] = [
    ['其他 Profile', () => ({ ...page(), profileId: 'other', items: [] })],
    ['其他 Thread', () => ({ ...page(), threadId: 'other', items: [] })],
    [
      '混入其他范围 Item',
      () => ({ ...page(), items: [{ ...item(), profileId: 'other' }] }),
    ],
    ['超过固定边界', () => ({ ...page(), throughSeq: 11 })],
    ['第一页少应用事件', () => ({ ...page(), throughSeq: 9 })],
    [
      '已更新到边界之后的 Item',
      () => ({ ...page(), items: [{ ...item(), lastSeq: 11 }] }),
    ],
    ['重复 Item', () => ({ ...page(), items: [item(), item()] })],
    ['逆序 Item', () => ({ ...page(), items: [item(3), item(2)] })],
    ['空页续页', () => ({ ...page(), items: [], nextCursor: 'more' })],
    ['超出页大小', () => ({ ...page(), items: [item(2), item(3), item(4)] })],
    ['未知字段泄漏', () => ({ ...page(), privateHistory: 'secret' })],
    [
      '私有模型字段',
      () => ({
        ...page(),
        items: [
          { ...item(), payload: { ...item().payload, reasoning: 'secret' } },
        ],
      }),
    ],
    ['非法原型', () => Object.assign(Object.create({ hidden: true }), page())],
  ]
  for (const [name, make] of invalidPages) {
    test(name, async () => {
      const h = harness()
      h.control.page = make()
      const before = JSON.stringify(h.control.page)
      await expect(
        h.service().readHistory(caller(), { threadId: 'thread-1' }),
      ).rejects.toThrow()
      expect(JSON.stringify(h.control.page)).toBe(before)
      expect(h.calls.released).toBe(1)
    })
  }

  test('相同续页 cursor 被拒绝，不能产生无进展循环', async () => {
    const h = harness()
    h.control.page = { ...page(), nextCursor: 'c1' }
    await expect(
      h.service().readHistory(caller(), { threadId: 'thread-1', cursor: 'c1' }),
    ).rejects.toThrow('续页进展')
  })

  test('带 cursor 的返回页也必须匹配显式 throughSeq', async () => {
    const h = harness()
    h.control.page = { ...page(), throughSeq: 6 }
    await expect(
      h.service().readHistory(caller(), {
        threadId: 'thread-1',
        cursor: 'c1',
        throughSeq: 5,
      }),
    ).rejects.toThrow('固定边界')
    expect(h.calls.released).toBe(1)
  })

  for (const bad of [
    { ...snapshot(), throughSeq: 0, activeTurnId: null },
    { ...snapshot(), thread: { ...snapshot().thread, profileId: 'other' } },
    { ...snapshot(), thread: { ...snapshot().thread, threadId: 'other' } },
  ]) {
    test(`Thread 快照坏范围或未提交水位 ${JSON.stringify(bad.thread)} / ${bad.throughSeq}`, async () => {
      const h = harness()
      h.control.snapshot = bad
      await expect(
        h.service().readHistory(caller(), { threadId: 'thread-1' }),
      ).rejects.toThrow('边界不一致')
      expect(h.calls.history).toBe(0)
    })
  }

  test('不支持的投影版本拒绝，不尝试修复或回退读取', async () => {
    const h = harness()
    h.control.version = 2
    await expect(
      h.service().readHistory(caller(), { threadId: 'thread-1' }),
    ).rejects.toThrow('投影版本')
    expect(h.calls.thread).toBe(0)
    expect(h.calls.history).toBe(0)
  })

  const accessMutations: [string, (raw: AccessSuccess) => void][] = [
    [
      'Caller',
      (raw) => {
        raw.value.caller = { ...caller(), hostEpoch: 'other' }
      },
    ],
    [
      '请求方法',
      (raw) => {
        raw.value.request.method = 'thread/read'
      },
    ],
    [
      '请求 Thread',
      (raw) => {
        Object.assign(raw.value.request.params, { threadId: 'other' })
      },
    ],
    [
      '请求 cursor',
      (raw) => {
        Object.assign(raw.value.request.params, { cursor: 'injected' })
      },
    ],
    [
      'Host',
      (raw) => {
        raw.value.scope.hostEpoch = 'other'
      },
    ],
    [
      '主体',
      (raw) => {
        raw.value.scope.principal.subjectId = 'other'
      },
    ],
    [
      'Profile',
      (raw) => {
        raw.value.scope.principal.profileId = 'other'
      },
    ],
    [
      '持久化写权限',
      (raw) => {
        raw.value.scope.access = 'write'
      },
    ],
    [
      '附加工具授权',
      (raw) => {
        Object.assign(raw.value.scope.authorization, { grant: 'hidden' })
      },
    ],
  ]
  for (const [name, mutate] of accessMutations) {
    test(`拒绝访问解析器替换${name}`, async () => {
      const h = harness()
      h.control.mutateAccess = (raw) => {
        mutate(raw as AccessSuccess)
        return raw
      }
      await expect(
        h.service().readHistory(caller(), { threadId: 'thread-1' }),
      ).rejects.toThrow()
      expect(h.calls.read).toBe(0)
    })
  }

  test('读取失败与游标拒绝保留异常，不重试或伪造空页', async () => {
    const h = harness()
    const cause = new Error('游标范围/版本失效或历史版本不可用')
    h.control.atHistory = async () => {
      throw cause
    }
    await expect(
      h
        .service()
        .readHistory(caller(), { threadId: 'thread-1', cursor: 'invalid' }),
    ).rejects.toBe(cause)
    expect(h.calls.history).toBe(1)
    expect(h.calls.released).toBe(1)
  })
})

describe('查询取消、物化与 ownership', () => {
  for (const phase of [
    'atAuthorization',
    'atRead',
    'atThread',
    'atHistory',
    'afterRead',
  ] as const) {
    test(`${phase} 取消仍监督原操作收尾，拒绝晚到成功`, async () => {
      const h = harness()
      const entered = deferred()
      const release = deferred()
      h.control[phase] = async () => {
        entered.resolve()
        await release.promise
      }
      const abort = new AbortController()
      const pending = h
        .service()
        .readHistory(
          caller(),
          { threadId: 'thread-1' },
          { signal: abort.signal },
        )
      let settled = false
      const observed = pending.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        },
      )
      await entered.promise
      abort.abort('cancel-this-query')
      await Promise.resolve()
      expect(settled).toBe(false)
      release.resolve()
      await expect(pending).rejects.toBe('cancel-this-query')
      await observed
      expect(h.calls.released).toBe(phase === 'atAuthorization' ? 0 : 1)
      if (phase === 'atThread' || phase === 'atRead')
        expect(h.calls.history).toBe(0)
      expect((h.control.snapshot as ThreadSnapshot).activeTurnId).toBe(
        'turn-active',
      )
    })
  }

  test('已取消的查询不开始授权或读取', async () => {
    const h = harness()
    const abort = new AbortController()
    abort.abort('already-cancelled')
    await expect(
      h
        .service()
        .readHistory(
          caller(),
          { threadId: 'thread-1' },
          { signal: abort.signal },
        ),
    ).rejects.toBe('already-cancelled')
    expect(h.calls.authorize).toBe(0)
    expect(h.calls.read).toBe(0)
  })

  test('取消选项到授权和存储，取消一个查询不影响另一个', async () => {
    const h = harness()
    const abort = new AbortController()
    const service = h.service()
    await service.readHistory(
      caller(),
      { threadId: 'thread-1' },
      { signal: abort.signal },
    )
    expect(
      h.calls.options.every((options) => options?.signal === abort.signal),
    ).toBe(true)
    abort.abort()
    expect(
      await service.readHistory(caller(), { threadId: 'thread-1' }),
    ).toMatchObject({ ok: true })
  })

  test('首次 await 前捕获 Caller/参数/选项，并返回冻结的独立 Item 副本', async () => {
    const h = harness()
    const entered = deferred()
    const release = deferred()
    h.control.atAuthorization = async () => {
      entered.resolve()
      await release.promise
    }
    const source = caller()
    const params = { threadId: 'thread-1', throughSeq: 10 }
    const abort = new AbortController()
    const options = { signal: abort.signal }
    const pending = h.service().readHistory(source, params, options)
    await entered.promise
    params.threadId = 'changed'
    options.signal = new AbortController().signal
    if (source.type === 'internal')
      Object.assign(source.principal, { profileId: 'changed' })
    release.resolve()
    const result = await pending
    if (!result.ok) throw new Error('应读取原请求')
    expect(result.value).toEqual(page())
    expect(Object.isFrozen(result.value)).toBe(true)
    expect(Object.isFrozen(result.value.items[0]?.payload)).toBe(true)
    expect(Object.isFrozen(h.control.page)).toBe(false)
    expect(Object.isFrozen(abort.signal)).toBe(false)
    expect(
      h.calls.options.every((value) => value?.signal === abort.signal),
    ).toBe(true)
    const raw = h.control.page as HistoryReadResult
    const firstItem = raw.items[0]
    if (firstItem === undefined) throw new Error('夹具必须有 Item')
    firstItem.payload = {
      type: 'assistant_message',
      status: 'completed',
      text: 'changed',
    }
    expect(result.value.items[0]?.payload).toMatchObject({ text: '旧文本' })
  })

  test('同一读取回调不能重跑，也不能跳过回调冒充读取成功', async () => {
    for (const mode of ['repeatRead', 'bypassRead'] as const) {
      const h = harness()
      h.control[mode] = true
      await expect(
        h.service().readHistory(caller(), { threadId: 'thread-1' }),
      ).rejects.toThrow()
      expect(h.calls.released).toBe(1)
    }
  })

  test('不同页使用不同读事务，旧边界和旧文本保持固定', async () => {
    const h = harness()
    const versions = [item(2, '边界5的文本'), item(4, '第二条旧文本')]
    const token = 'provider-owned-token'
    h.control.snapshot = { ...snapshot(), throughSeq: 5 }
    h.control.page = {
      ...page(),
      throughSeq: 5,
      items: [versions[0]],
      nextCursor: token,
    }
    const service = h.service()
    const first = await service.readHistory(caller(), {
      threadId: 'thread-1',
      limit: 1,
    })
    if (!first.ok || first.value.nextCursor === null)
      throw new Error('应返回续页')
    // 新事件更新旧 Item；续页替身按原 token 读取历史版本，不读当前 Item 过滤。
    h.control.snapshot = snapshot()
    h.control.page = {
      ...page(),
      throughSeq: 5,
      items: [versions[1]],
      nextCursor: null,
    }
    const second = await service.readHistory(caller(), {
      threadId: 'thread-1',
      limit: 1,
      cursor: first.value.nextCursor,
    })
    expect(second).toMatchObject({
      ok: true,
      value: { throughSeq: 5, items: [versions[1]] },
    })
    expect(first.value.items[0]?.payload).toMatchObject({ text: '边界5的文本' })
    expect(h.calls.read).toBe(2)
    expect(h.calls.authorize).toBe(2)
    expect(h.calls.released).toBe(2)
    expect(h.calls.params[1]?.throughSeq).toBeUndefined()
  })
})

describe('严格输入和最小构造', () => {
  for (const limits of [
    { defaultPageSize: 0, maxPageSize: 3 },
    { defaultPageSize: 4, maxPageSize: 3 },
    { defaultPageSize: 1.5, maxPageSize: 3 },
    { defaultPageSize: 1, maxPageSize: Infinity },
    { defaultPageSize: 1, maxPageSize: Number.MAX_SAFE_INTEGER + 1 },
    { defaultPageSize: 1, maxPageSize: 3, hiddenPolicy: true },
  ]) {
    test(`拒绝坏页大小配置 ${JSON.stringify(limits)}`, () => {
      const h = harness()
      expect(() =>
        createHistoryService({ ...h.dependencies, limits }),
      ).toThrow()
      expect(h.calls.read).toBe(0)
    })
  }

  test('构造只借用读取方法，保留原 this，不触碰写入/关闭 getter', async () => {
    const h = harness()
    const original = h.dependencies.persistence
    const backend = {
      read<T>(
        scope: PersistenceScope,
        work: (view: PersistenceReadView) => Promise<T>,
        options?: RuntimeReadOptions,
      ): Promise<T> {
        expect(this).toBe(backend)
        return original.read(scope, work, options)
      },
      get write() {
        throw new Error('不得读取写入面')
      },
      get dispose() {
        throw new Error('不得读取关闭权')
      },
    }
    const borrowed = createHistoryService({
      ...h.dependencies,
      persistence: backend,
    })
    await borrowed.readHistory(caller(), { threadId: 'thread-1' })
    expect(h.calls.read).toBe(1)
  })

  test('不同 Host 接线与构造方法 getter 在取得资源前拒绝', () => {
    const h = harness()
    expect(() =>
      createHistoryService({ ...h.dependencies, hostEpoch: 'other' }),
    ).toThrow('同一 Host')
    const backend = Object.defineProperty({}, 'read', {
      get() {
        throw new Error('getter 不应运行')
      },
    })
    expect(() =>
      createHistoryService({
        ...h.dependencies,
        persistence: backend as typeof h.dependencies.persistence,
      }),
    ).toThrow('访问器')
  })

  for (const bad of [
    { threadId: 'thread-1', profileId: 'other' },
    { threadId: 'thread-1', limit: 0 },
    { threadId: 'thread-1', cursor: '' },
    { threadId: 'thread-1', throughSeq: NaN },
    { threadId: 'thread-1', throughSeq: Number.MAX_SAFE_INTEGER + 1 },
    { threadId: 'thread-1', cursor: undefined },
  ]) {
    test(`坏参数不进入授权或存储 ${Object.keys(bad)}`, async () => {
      const h = harness()
      await expect(
        h.service().readHistory(caller(), bad as HistoryReadParams),
      ).rejects.toThrow()
      expect(h.calls.authorize).toBe(0)
      expect(h.calls.read).toBe(0)
    })
  }

  test('getter/隐藏属性不会在参数、选项或结果校验中执行', async () => {
    const h = harness()
    let getters = 0
    const params = Object.defineProperty({}, 'threadId', {
      enumerable: true,
      get() {
        getters++
        return 'thread-1'
      },
    })
    const options = Object.defineProperty({}, 'signal', {
      enumerable: true,
      get() {
        getters++
        return new AbortController().signal
      },
    })
    await expect(
      h.service().readHistory(caller(), params as HistoryReadParams),
    ).rejects.toThrow()
    await expect(
      h.service().readHistory(caller(), { threadId: 'thread-1' }, options),
    ).rejects.toThrow()
    h.control.page = Object.defineProperty(page(), 'secret', {
      value: 'private',
      enumerable: false,
    })
    await expect(
      h.service().readHistory(caller(), { threadId: 'thread-1' }),
    ).rejects.toThrow()
    h.control.page = Object.defineProperty(page(), 'items', {
      enumerable: true,
      get() {
        getters++
        return []
      },
    })
    await expect(
      h.service().readHistory(caller(), { threadId: 'thread-1' }),
    ).rejects.toThrow()
    expect(getters).toBe(0)
  })
})
