import { describe, expect, expectTypeOf, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import {
  authorizeModelList,
  type CallerAccessDecision,
  type CallerAccessMethod,
  type CallerAccessRequest,
  type CallerAuthorizationRequest,
  createCallerAccess,
} from '../../src/access/caller-access'

/** 仅测试可信入口后的绑定，不构造 HTTP、连接表或真实认证后端。 */
function caller(): Extract<CallerContext, { type: 'connection' }> {
  return {
    type: 'connection',
    hostEpoch: 'host-1',
    session: {
      connectionId: 'connection-1',
      profileId: 'profile-1',
      subjectId: 'subject-1',
    },
  }
}
const read: CallerAccessRequest = {
  method: 'thread/read',
  params: { threadId: 'thread-1' },
}

/** 覆盖 Core 门面及目录授权。 */
const cases: {
  request: CallerAccessRequest
  access: 'read' | 'write'
  target: Record<string, string>
}[] = [
  {
    request: { method: 'thread/create', params: { title: '私有标题' } },
    access: 'write',
    target: {},
  },
  {
    request: { method: 'thread/list', params: {} },
    access: 'read',
    target: {},
  },
  { request: { method: 'model/list', params: {} }, access: 'read', target: {} },
  { request: read, access: 'read', target: { threadId: 'thread-1' } },
  {
    request: { method: 'thread/resume', params: { threadId: 'thread-1' } },
    access: 'write',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'turn/start',
      params: {
        threadId: 'thread-1',
        clientRequestId: 'request-1',
        input: [{ type: 'text', text: '私有输入' }],
      },
    },
    access: 'write',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'turn/read',
      params: { threadId: 'thread-1', turnId: 'turn-1' },
    },
    access: 'read',
    target: { threadId: 'thread-1', turnId: 'turn-1' },
  },
  {
    request: {
      method: 'turn/interrupt',
      params: { threadId: 'thread-1', turnId: 'turn-1' },
    },
    access: 'write',
    target: { threadId: 'thread-1', turnId: 'turn-1' },
  },
  {
    request: {
      method: 'approval/respond',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        approvalId: 'approval-1',
        invocationId: 'invocation-1',
        decision: 'reject',
      },
    },
    access: 'write',
    target: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      approvalId: 'approval-1',
      invocationId: 'invocation-1',
    },
  },
  {
    request: {
      method: 'events/read',
      params: { threadId: 'thread-1', afterSeq: 0, throughSeq: 10 },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'history/read',
      params: { threadId: 'thread-1', cursor: 'opaque-cursor' },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'thread/subscribe',
      params: { threadId: 'thread-1', afterSeq: 0 },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
]

/** 固定测试范围引用，不代表生产环境可以默认放行。 */
const allowed = (): CallerAccessDecision => ({
  allowed: true,
  authorization: { scopeId: 'storage-scope-1', policyRevision: 'policy-1' },
})

/** 模拟 JavaScript、存储或 Host 适配器返回的坏数据。 */
function unchecked(
  authorize: unknown,
  context: unknown,
  request: unknown,
  options?: unknown,
) {
  const resolver = Reflect.apply(createCallerAccess, undefined, [
    'host-1',
    authorize,
  ])
  return Reflect.apply(resolver.resolve, undefined, [context, request, options])
}

describe('方法目标与可信 Caller 绑定', () => {
  test.each(cases)(
    '$request.method 核对方法、最小目标与持久化访问种类',
    async ({ request, access, target }) => {
      let observed: CallerAuthorizationRequest | undefined
      const resolver = createCallerAccess('host-1', async (value) => {
        observed = value
        return allowed()
      })
      const input = caller()
      const result = await resolver.resolve(input, request)
      expect(observed?.caller).toEqual(input)
      expect(observed?.access).toBe(access)
      expect(observed?.operation.method).toBe(request.method)
      expect(Object.entries(observed?.operation.target ?? {})).toEqual(
        Object.entries(target),
      )
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('测试授权应成功')
      expect(result.value.scope).toEqual({
        hostEpoch: 'host-1',
        principal: { profileId: 'profile-1', subjectId: 'subject-1' },
        authorization: {
          scopeId: 'storage-scope-1',
          policyRevision: 'policy-1',
        },
        access,
      })
      expect(result.value.request).toEqual(request)
      expect(result.value.caller).not.toBe(input)
      expect(Object.isFrozen(result.value.scope.principal)).toBe(true)
    },
  )
  test('internal 与 connection 都进入授权器，内部调用没有默认豁免', async () => {
    const seen: CallerContext[] = []
    const resolver = createCallerAccess('host-1', async (value) => {
      seen.push(value.caller)
      return { allowed: false }
    })
    const internal: CallerContext = {
      type: 'internal',
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    }
    const a = await resolver.resolve(caller(), read)
    const b = await resolver.resolve(internal, read)
    expect(seen.map((value) => value.type)).toEqual(['connection', 'internal'])
    expect(a).toEqual(b)
    expect(b).toEqual({
      ok: false,
      error: {
        message: '当前主体没有此操作权限',
        data: { code: 'PERMISSION_DENIED', retryable: false },
      },
    })
  })
  test('可信内部主体可获独立范围，不伪造连接身份', async () => {
    const internal: CallerContext = {
      type: 'internal',
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-internal', subjectId: 'service-1' },
    }
    const result = await createCallerAccess('host-1', async () =>
      allowed(),
    ).resolve(internal, read)
    expect(result.ok && result.value.scope.principal).toEqual(
      internal.principal,
    )
    expect(result.ok && result.value.caller).toEqual(internal)
  })
  test.each(['connection', 'internal'] as const)(
    '旧 Host 的 %s 不进入授权器',
    async (type) => {
      let calls = 0
      const context: CallerContext =
        type === 'connection'
          ? { ...caller(), hostEpoch: 'old-host' }
          : {
              type,
              hostEpoch: 'old-host',
              principal: { profileId: 'profile-1', subjectId: 'subject-1' },
            }
      const result = await createCallerAccess('host-1', async () => {
        calls += 1
        return allowed()
      }).resolve(context, read)
      expect(result).toEqual({
        ok: false,
        error: {
          message: '调用所属 Host 已失效',
          data: { code: 'HOST_UNAVAILABLE', retryable: true },
        },
      })
      expect(calls).toBe(0)
    },
  )
  test('每次调用重新授权，连接撤权后不沿用上次成功', async () => {
    let active = true
    let calls = 0
    const resolver = createCallerAccess('host-1', async () => {
      calls += 1
      return active ? allowed() : { allowed: false }
    })
    expect((await resolver.resolve(caller(), read)).ok).toBe(true)
    active = false
    expect((await resolver.resolve(caller(), read)).ok).toBe(false)
    expect(calls).toBe(2)
  })
  test('外键归属检查由授权器作出，错误目标不会产生范围', async () => {
    const resolver = createCallerAccess('host-1', async (request) =>
      'threadId' in request.operation.target &&
      request.operation.target.threadId === 'thread-owned'
        ? allowed()
        : { allowed: false },
    )
    expect((await resolver.resolve(caller(), read)).ok).toBe(false)
    expect(
      (
        await resolver.resolve(caller(), {
          method: 'thread/read',
          params: { threadId: 'thread-owned' },
        })
      ).ok,
    ).toBe(true)
  })
  test('授权器查询收尾时核对当前撤权状态，而不保留查询开始时的允许', async () => {
    let active = true
    let finish!: () => void
    const lookup = new Promise<void>((resolve) => {
      finish = resolve
    })
    const resolver = createCallerAccess('host-1', async () => {
      await lookup
      return active ? allowed() : { allowed: false }
    })
    const pending = resolver.resolve(caller(), read)
    active = false
    finish()
    expect((await pending).ok).toBe(false)
  })
  test('构造必须显式提供非空 Host 和授权器', () => {
    const resolver = createCallerAccess('host-1', async () => allowed())
    expect(resolver.hostEpoch).toBe('host-1')
    expect(Object.isFrozen(resolver)).toBe(true)
    expect(() => createCallerAccess('', async () => allowed())).toThrow('非空')
    expect(() =>
      Reflect.apply(createCallerAccess, undefined, ['host-1']),
    ).toThrow('必须注入')
  })
})

describe('访问请求和结果的严格边界', () => {
  test.each(['profileId', 'subjectId', 'connectionId', 'hostEpoch'] as const)(
    '业务参数不能选择 %s',
    async (field) => {
      let calls = 0
      await expect(
        unchecked(
          async () => {
            calls += 1
            return allowed()
          },
          caller(),
          {
            method: 'thread/read',
            params: { threadId: 'thread-1', [field]: 'forged' },
          },
        ),
      ).rejects.toThrow()
      expect(calls).toBe(0)
    },
  )
  test.each([
    'initialize',
    'health/ping',
    'capabilities/read',
    'thread/unsubscribe',
    'constructor',
    'future/method',
  ])('不接管 %s', async (method) => {
    await expect(
      unchecked(async () => allowed(), caller(), { method, params: {} }),
    ).rejects.toThrow('Core 访问入口')
  })
  test('方法参数必须配对，不能靠目标字段忽略非法参数', async () => {
    await expect(
      unchecked(async () => allowed(), caller(), {
        method: 'turn/interrupt',
        params: { threadId: 'thread-1' },
      }),
    ).rejects.toThrow()
    await expect(
      unchecked(async () => allowed(), caller(), {
        method: 'events/read',
        params: { threadId: 'thread-1', afterSeq: 10, throughSeq: 5 },
      }),
    ).rejects.toThrow()
    await expect(
      unchecked(async () => allowed(), caller(), {
        method: 'thread/read',
        params: { threadId: 'thread-1' },
        paramsExtra: true,
      }),
    ).rejects.toThrow()
  })
  test.each(['caller', 'session', 'request', 'params', 'decision'] as const)(
    '%s 的 getter 被拒绝且不执行',
    async (target) => {
      let calls = 0
      const input = caller()
      const request = {
        method: 'thread/read',
        params: { threadId: 'thread-1' },
      }
      const decision = allowed()
      const object =
        target === 'caller'
          ? input
          : target === 'session'
            ? input.session
            : target === 'request'
              ? request
              : target === 'params'
                ? request.params
                : decision
      const key =
        target === 'caller'
          ? 'type'
          : target === 'session'
            ? 'subjectId'
            : target === 'request'
              ? 'method'
              : target === 'params'
                ? 'threadId'
                : 'allowed'
      Object.defineProperty(object, key, {
        enumerable: true,
        get() {
          calls += 1
          return undefined
        },
      })
      await expect(
        unchecked(async () => decision, input, request),
      ).rejects.toThrow()
      expect(calls).toBe(0)
    },
  )
  test('拒绝非法 Caller、未知字段、隐藏属性和非法原型', async () => {
    const authorize = async () => allowed()
    await expect(
      unchecked(authorize, { ...caller(), extra: true }, read),
    ).rejects.toThrow()
    await expect(
      unchecked(authorize, { ...caller(), type: 'anonymous' }, read),
    ).rejects.toThrow()
    await expect(
      unchecked(
        authorize,
        {
          type: 'internal',
          hostEpoch: 'host-1',
          principal: { profileId: 'p', subjectId: '' },
        },
        read,
      ),
    ).rejects.toThrow()
    await expect(
      unchecked(
        authorize,
        Object.defineProperty(caller(), 'hidden', { value: true }),
        read,
      ),
    ).rejects.toThrow()
    await expect(
      unchecked(
        authorize,
        Object.setPrototypeOf(caller(), { inherited: true }),
        read,
      ),
    ).rejects.toThrow()
  })
  test.each([
    { allowed: 'yes' },
    { allowed: true },
    { allowed: false, authorization: {} },
    { allowed: true, authorization: { scopeId: '', policyRevision: 'v1' } },
    {
      allowed: true,
      authorization: { scopeId: 's', policyRevision: 'v1', access: 'write' },
    },
    {
      allowed: true,
      authorization: { scopeId: 's', policyRevision: 'v1' },
      principal: { profileId: 'other', subjectId: 'other' },
    },
  ])('拒绝坏授权结果 %j', async (decision) => {
    await expect(
      unchecked(() => Promise.resolve(decision), caller(), read),
    ).rejects.toThrow()
  })
  test('授权后端异常继续 reject，不改造成成功或带原始消息的业务结果', async () => {
    const failure = new Error('后端私有诊断')
    const resolver = createCallerAccess('host-1', async () => {
      throw failure
    })
    await expect(resolver.resolve(caller(), read)).rejects.toBe(failure)
  })
})

describe('稳定快照与取消边界', () => {
  test('等待期间输入被改写，也不能改变已捕获目标和主体', async () => {
    let finish!: (value: CallerAccessDecision) => void
    const decision = new Promise<CallerAccessDecision>((resolve) => {
      finish = resolve
    })
    let observed: CallerAuthorizationRequest | undefined
    const resolver = createCallerAccess('host-1', (value) => {
      observed = value
      return decision
    })
    const input = caller()
    const params = { threadId: 'thread-1' }
    const pending = resolver.resolve(input, { method: 'thread/read', params })
    // 模拟没有 TypeScript 限制的调用者在异步等待期间修改原对象。
    Reflect.set(input.session, 'profileId', 'changed-profile')
    params.threadId = 'changed-thread'
    finish(allowed())
    const result = await pending
    expect(observed?.operation.target).toEqual({ threadId: 'thread-1' })
    expect(result.ok && result.value.scope.principal.profileId).toBe(
      'profile-1',
    )
    expect(result.ok && result.value.request.params).toEqual({
      threadId: 'thread-1',
    })
    expect(Object.isFrozen(input)).toBe(false)
    expect(Object.isFrozen(params)).toBe(false)
  })
  test('输入冻结可消费，授权器返回对象与结果不共享引用', async () => {
    const input = caller()
    Object.freeze(input.session)
    Object.freeze(input)
    const decision = {
      allowed: true as const,
      authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
    }
    const result = await createCallerAccess('host-1', async (value) => {
      expect(Object.isFrozen(value)).toBe(true)
      expect(Object.isFrozen(value.caller)).toBe(true)
      expect(Object.isFrozen(value.operation.target)).toBe(true)
      return decision
    }).resolve(input, read)
    decision.authorization.scopeId = 'changed'
    expect(result.ok && result.value.scope.authorization.scopeId).toBe(
      'scope-1',
    )
    expect(result.ok && Object.isFrozen(result.value.request.params)).toBe(true)
  })
  test('已取消时不开始授权，等待期间取消则不移交访问快照', async () => {
    const controller = new AbortController()
    const reason = new Error('取消本次查询')
    controller.abort(reason)
    let calls = 0
    const resolver = createCallerAccess('host-1', async () => {
      calls += 1
      return allowed()
    })
    await expect(
      resolver.resolve(caller(), read, { signal: controller.signal }),
    ).rejects.toBe(reason)
    expect(calls).toBe(0)
    const next = new AbortController()
    let finish!: (value: CallerAccessDecision) => void
    const backend = new Promise<CallerAccessDecision>((resolve) => {
      finish = resolve
    })
    const waiting = createCallerAccess('host-1', async (_value, options) => {
      expect(options?.signal).toBe(next.signal)
      return backend
    })
    const pending = waiting.resolve(caller(), read, { signal: next.signal })
    next.abort(reason)
    finish(allowed())
    await expect(pending).rejects.toBe(reason)
  })
  test('成功后准备 signal 取消不改变快照，也不控制已接纳 Turn', async () => {
    const controller = new AbortController()
    const result = await createCallerAccess('host-1', async () =>
      allowed(),
    ).resolve(caller(), read, { signal: controller.signal })
    controller.abort()
    expect(result.ok).toBe(true)
    expect(result.ok && Reflect.has(result.value, 'signal')).toBe(false)
    expect(Object.isFrozen(result)).toBe(true)
  })
  test('读取选项拒绝 getter、附加属性和伪造 signal', async () => {
    let calls = 0
    const options = Object.defineProperty({}, 'signal', {
      enumerable: true,
      get() {
        calls += 1
        return new AbortController().signal
      },
    })
    await expect(
      unchecked(async () => allowed(), caller(), read, options),
    ).rejects.toThrow()
    expect(calls).toBe(0)
    await expect(
      unchecked(async () => allowed(), caller(), read, { signal: {} }),
    ).rejects.toThrow()
    await expect(
      unchecked(async () => allowed(), caller(), read, { extra: true }),
    ).rejects.toThrow()
  })
  test('访问方法覆盖真实门面，公共请求保持方法/参数联合', () => {
    const mapping = {
      listModels: 'model/list',
      createThread: 'thread/create',
      readThread: 'thread/read',
      listThreads: 'thread/list',
      resumeThread: 'thread/resume',
      startTurn: 'turn/start',
      readTurn: 'turn/read',
      interruptTurn: 'turn/interrupt',
      respondApproval: 'approval/respond',
      readEvents: 'events/read',
      readHistory: 'history/read',
      openThreadEvents: 'thread/subscribe',
    } satisfies Record<keyof RuntimeFacade | 'listModels', CallerAccessMethod>
    expect(new Set(Object.values(mapping)).size).toBe(cases.length)
    expectTypeOf<
      Extract<CallerAccessRequest, { method: 'turn/interrupt' }>['params']
    >().toEqualTypeOf<Readonly<{ threadId: string; turnId: string }>>()
  })
})

test('目录授权拒绝解析器替换当前 Profile', async () => {
  const resolver = createCallerAccess('host-1', async () => allowed())
  await expect(
    authorizeModelList(
      {
        ...resolver,
        async resolve(...args) {
          const result = await resolver.resolve(...args)
          if (!result.ok) return result
          const { value } = result
          return {
            ok: true,
            value: {
              ...value,
              scope: {
                ...value.scope,
                principal: {
                  ...value.scope.principal,
                  profileId: 'another-profile',
                },
              },
            },
          }
        },
      },
      caller(),
      {},
    ),
  ).rejects.toThrow('范围与已授权入口不一致')
})

test('目录授权等待期间取消时不交付访问范围', async () => {
  const controller = new AbortController()
  const held = Promise.withResolvers<void>()
  const resolver = createCallerAccess('host-1', async (_request, options) => {
    expect(options?.signal).toBe(controller.signal)
    await held.promise
    return allowed()
  })
  const read = authorizeModelList(
    resolver,
    caller(),
    {},
    { signal: controller.signal },
  )
  controller.abort(new Error('连接已关闭'))
  held.resolve()
  await expect(read).rejects.toThrow('连接已关闭')
})
