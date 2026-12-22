import { describe, expect, expectTypeOf, test } from 'bun:test'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import {
  authorizeAgentDiscoveryRefresh,
  authorizeAgentExpertEnabled,
  authorizeAgentExpertSettings,
  authorizeAgentExpertSkills,
  authorizeAgentList,
  authorizeBrowserTurnAdmission,
  authorizeBrowserTurnDelegationRead,
  authorizeBrowserTurnDelegationWatch,
  authorizeBrowserTurnOutlineRead,
  authorizeChatTurn,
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

const originalRegistration = {
  expertId: 'archive',
  configRevision: 'v2',
  registrationId: crypto.randomUUID(),
}
const removal = {
  ...originalRegistration,
  expectedRevision: 2,
  requestId: crypto.randomUUID(),
  afterDiscoveryId: crypto.randomUUID(),
}

const configTarget = { ...originalRegistration, targetConfigRevision: 'v3' }
const change = { ...removal, ...configTarget }

/** 覆盖 Core 门面及目录授权。 */
const cases: {
  request: CallerAccessRequest
  access: 'read' | 'write'
  target: Record<string, string | boolean>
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
  { request: { method: 'agent/list', params: {} }, access: 'read', target: {} },
  {
    request: {
      method: 'agent/expert/skills/read',
      params: {
        expertId: 'archive',
        expertRevision: '461d0b13-6a29-4d5b-94dc-429ac47a12a0',
      },
    },
    access: 'read',
    target: {
      expertId: 'archive',
      expertRevision: '461d0b13-6a29-4d5b-94dc-429ac47a12a0',
    },
  },
  {
    request: { method: 'agent/expert/candidates/read', params: {} },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'agent/expert/register',
      params: {
        expertId: 'archive',
        configRevision: 'v2',
        afterDiscoveryId: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
      },
    },
    access: 'write',
    target: { expertId: 'archive', configRevision: 'v2' },
  },
  {
    request: {
      method: 'agent/expert/registration/read',
      params: {
        expertId: 'archive',
        configRevision: 'v2',
        afterDiscoveryId: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
      },
    },
    access: 'read',
    target: { expertId: 'archive', configRevision: 'v2' },
  },
  {
    request: { method: 'agent/expert/registration/list', params: {} },
    access: 'read',
    target: {},
  },
  {
    request: { method: 'agent/expert/config/candidates/read', params: {} },
    access: 'read',
    target: {},
  },
  {
    request: { method: 'agent/expert/config/change', params: change },
    access: 'write',
    target: configTarget,
  },
  {
    request: { method: 'agent/expert/config/change/read', params: change },
    access: 'read',
    target: configTarget,
  },
  {
    request: { method: 'agent/expert/unregister', params: removal },
    access: 'write',
    target: originalRegistration,
  },
  {
    request: { method: 'agent/expert/unregistration/read', params: removal },
    access: 'read',
    target: originalRegistration,
  },
  {
    request: { method: 'agent/expert/settings/read', params: {} },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'agent/expert/enabled/set',
      params: {
        afterDiscoveryId: crypto.randomUUID(),
        expertId: 'known',
        configRevision: 'a',
        enabled: false,
        expectedRevision: 0,
      },
    },
    access: 'write',
    target: { expertId: 'known', configRevision: 'a', enabled: false },
  },
  {
    request: {
      method: 'agent/discovery/refresh',
      params: { afterDiscoveryId: crypto.randomUUID() },
    },
    access: 'write',
    target: {},
  },
  {
    request: { method: 'ui/contributions/read', params: {} },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'ui/presentation/set',
      params: {
        pluginId: 'browseros.reports',
        version: '1',
        side: 'client',
        generation: crypto.randomUUID(),
        expectedRevision: 1,
        enabled: true,
        configRevision: 'a'.repeat(64),
        clientRequestId: crypto.randomUUID(),
        expertId: 'reports',
        expertRevision: '01888b0c-b2c7-4cac-822b-f5f5903d6671',
        registration: 'b'.repeat(64),
        key: 'reports.text',
        schemaVersion: 1,
        slot: 'sidebar.expert-result',
        catalogRevision: 1,
      },
    },
    access: 'write',
    target: {
      pluginId: 'browseros.reports',
      version: '1',
      side: 'client',
      configRevision: 'a'.repeat(64),
      enabled: true,
      expertId: 'reports',
      expertRevision: '01888b0c-b2c7-4cac-822b-f5f5903d6671',
    },
  },
  {
    request: { method: 'plugins/settings/read', params: {} },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'plugins/enabled/set',
      params: {
        pluginId: 'browseros.page-outline',
        version: '1',
        side: 'host',
        enabled: true,
        configRevision: 'a'.repeat(64),
        expectedRevision: 0,
        generation: crypto.randomUUID(),
        clientRequestId: crypto.randomUUID(),
      },
    },
    access: 'write',
    target: {
      pluginId: 'browseros.page-outline',
      version: '1',
      side: 'host',
      configRevision: 'a'.repeat(64),
      enabled: true,
    },
  },
  {
    request: {
      method: 'plugins/mutation/read',
      params: {
        pluginId: 'browseros.page-outline',
        version: '1',
        side: 'host',
        enabled: true,
        configRevision: 'a'.repeat(64),
        expectedRevision: 0,
        generation: crypto.randomUUID(),
        clientRequestId: crypto.randomUUID(),
      },
    },
    access: 'read',
    target: {
      pluginId: 'browseros.page-outline',
      version: '1',
      side: 'host',
      configRevision: 'a'.repeat(64),
      enabled: true,
    },
  },
  { request: { method: 'mcp/list', params: {} }, access: 'read', target: {} },
  {
    request: {
      method: 'mcp/discover',
      params: {
        serverId: 'notes',
        serverRevision: 'r1',
        expectedBatch: '4415c767-3402-4c1c-89c3-868c5be4409f',
      },
    },
    access: 'write',
    target: {
      serverId: 'notes',
      serverRevision: 'r1',
      expectedBatch: '4415c767-3402-4c1c-89c3-868c5be4409f',
    },
  },
  {
    request: { method: 'jobs/list', params: { cursor: 'hidden', limit: 2 } },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'diagnostics/access',
      params: { threadId: 'thread-1', throughSeq: 7 },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'context/read',
      params: { threadId: 'thread-1', throughSeq: 7 },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'artifact/release',
      params: {
        threadId: 'thread-1',
        artifactId: '2349aaec-b3e1-41ef-a1a8-e10f03d05372',
      },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'artifact/read',
      params: {
        threadId: 'thread-1',
        artifactId: '2349aaec-b3e1-41ef-a1a8-e10f03d05372',
        offset: 0,
      },
    },
    access: 'read',
    target: { threadId: 'thread-1' },
  },
  {
    request: {
      method: 'workflow/list',
      params: { limit: 2, cursor: 'opaque' },
    },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'workflow/read',
      params: { threadId: 'thread-1', workflowRunId: 'run-1' },
    },
    access: 'read',
    target: { threadId: 'thread-1', workflowRunId: 'run-1' },
  },
  {
    request: {
      method: 'workflow/submit',
      params: {
        requestId: 'fc758793-8aa5-4fa8-8243-5f54b8104005',
        revision:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        choice: 'summary',
        text: 'hidden',
      },
    },
    access: 'write',
    target: {},
  },
  {
    request: {
      method: 'workflow/admission/read',
      params: {
        requestId: 'fc758793-8aa5-4fa8-8243-5f54b8104005',
        revision:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        choice: 'summary',
        textDigest:
          'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
    },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'workflow/cancel',
      params: { threadId: 'thread-1', workflowRunId: 'run-1' },
    },
    access: 'write',
    target: { threadId: 'thread-1', workflowRunId: 'run-1' },
  },
  { request: { method: 'jobs/watch', params: {} }, access: 'read', target: {} },
  {
    request: {
      method: 'jobs/submit',
      params: {
        target: 'new-root',
        revision: 'a'.repeat(64),
        jobRequestId: 'fc758793-8aa5-4fa8-8243-5f54b8104005',
        text: 'hidden',
      },
    },
    access: 'write',
    target: {},
  },
  {
    request: {
      method: 'jobs/admission/read',
      params: {
        target: 'new-root',
        revision: 'a'.repeat(64),
        jobRequestId: 'fc758793-8aa5-4fa8-8243-5f54b8104005',
        textDigest: 'b'.repeat(64),
      },
    },
    access: 'read',
    target: {},
  },
  {
    request: {
      method: 'jobs/events/read',
      params: { threadId: 'thread-1', jobId: 'job-1', afterSeq: 1 },
    },
    access: 'read',
    target: { threadId: 'thread-1', jobId: 'job-1' },
  },
  {
    request: {
      method: 'jobs/cancel',
      params: { threadId: 'thread-1', jobId: 'job-1' },
    },
    access: 'write',
    target: { threadId: 'thread-1', jobId: 'job-1' },
  },
  {
    request: {
      method: 'jobs/read',
      params: { threadId: 'thread-1', jobId: 'job-1' },
    },
    access: 'read',
    target: { threadId: 'thread-1', jobId: 'job-1' },
  },
  { request: { method: 'skill/list', params: {} }, access: 'read', target: {} },
  {
    request: {
      method: 'skill/read',
      params: {
        skillId: 'demo',
        revision: 'a'.repeat(64),
        digest: 'b'.repeat(64),
        catalogRevision: 1,
      },
    },
    access: 'read',
    target: { skillId: 'demo' },
  },
  {
    request: { method: 'service/catalog/watch', params: {} },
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
  test('普通会话创建、提交与接纳核对分别授权，策略不能获取原文、指纹、水位或幂等键', async () => {
    const observed: CallerAuthorizationRequest[] = []
    const resolver = createCallerAccess('host-1', async (request) => {
      observed.push(request)
      return request.access === 'read' ? allowed() : { allowed: false }
    })
    const address = {
      threadId: 'root',
      expectedThroughSeq: 7,
      clientRequestId: crypto.randomUUID(),
    }
    const write = {
      method: 'chat/turn/start',
      params: { ...address, text: '测试文本' },
    } as const
    expect(
      (
        await authorizeChatTurn(resolver, caller(), {
          method: 'chat/turn/thread/create',
          params: {},
        })
      ).ok,
    ).toBe(false)
    expect((await authorizeChatTurn(resolver, caller(), write)).ok).toBe(false)
    expect(
      (
        await authorizeChatTurn(resolver, caller(), {
          method: 'chat/turn/admission',
          params: { ...address, textDigest: 'a'.repeat(64) },
        })
      ).ok,
    ).toBe(true)
    await expect(
      authorizeChatTurn(resolver, caller(), {
        ...write,
        params: { ...write.params, expectedThroughSeq: 0 },
      }),
    ).rejects.toThrow('expectedThroughSeq')
    expect(
      observed.map(({ access, operation }) => ({ access, ...operation })),
    ).toEqual([
      { access: 'write', method: 'chat/turn/thread/create', target: {} },
      {
        access: 'write',
        method: 'chat/turn/start',
        target: { threadId: 'root' },
      },
      {
        access: 'read',
        method: 'chat/turn/admission',
        target: { threadId: 'root' },
      },
    ])
  })
  test.each([
    ['browser/turn/outline/read', authorizeBrowserTurnOutlineRead],
    ['browser/turn/delegation/read', authorizeBrowserTurnDelegationRead],
    ['browser/turn/delegation/watch', authorizeBrowserTurnDelegationWatch],
  ] as const)(
    '%s 只授权原根 Thread 和 Turn，接纳序号由读取事务核对',
    async (method, authorize) => {
      const target = { threadId: 'root', turnId: 'turn' }
      const signal = new AbortController().signal
      const resolver = createCallerAccess(
        'host-1',
        async (request, options) => {
          expect(options?.signal).toBe(signal)
          expect(request.access).toBe('read')
          expect(request.operation).toEqual({
            method,
            target,
          })
          return allowed()
        },
      )
      const result = await authorize(
        resolver,
        caller(),
        { ...target, acceptedSeq: 3 },
        { signal },
      )
      expect(result).toMatchObject({ ok: true, value: { access: 'read' } })
    },
  )

  test('网页摘要接纳查询只按原 Thread 申请读权，策略不接收输入或授予指纹', async () => {
    let observed: CallerAuthorizationRequest | undefined
    const resolver = createCallerAccess('host-1', async (request) => {
      observed = request
      return allowed()
    })
    const result = await authorizeBrowserTurnAdmission(resolver, caller(), {
      threadId: 'thread-1',
      clientRequestId: 'request-1',
      input: [{ type: 'text', text: '原指令' }],
      browserGrantFingerprint: 'a'.repeat(64),
    })
    expect(result).toMatchObject({ ok: true, value: { access: 'read' } })
    expect(observed?.access).toBe('read')
    expect(observed?.operation).toEqual({
      method: 'browser/turn/admission',
      target: { threadId: 'thread-1' },
    })
  })

  test('目录观察单独核权，不借用目录、正文或历史观察授权', async () => {
    const seen: CallerAuthorizationRequest[] = []
    const access = createCallerAccess('host-1', async (input) => {
      seen.push(input)
      return input.operation.method === 'thread/list'
        ? allowed()
        : { allowed: false }
    })
    for (const method of ['thread/list', 'thread/list/watch'] as const)
      expect((await access.resolve(caller(), { method, params: {} })).ok).toBe(
        method === 'thread/list',
      )
    expect(
      seen.map(({ access, operation }) => ({ access, ...operation })),
    ).toEqual([
      { access: 'read', method: 'thread/list', target: {} },
      { access: 'read', method: 'thread/list/watch', target: {} },
    ])
  })

  test('观察与正文分别核权，只收到原 Thread 与快照边界', async () => {
    const seen: CallerAuthorizationRequest[] = []
    const access = createCallerAccess('host-1', async (input) => {
      seen.push(input)
      return input.operation.method === 'history/read'
        ? allowed()
        : { allowed: false }
    })
    const params = { threadId: 'thread-1', throughSeq: 10 }
    expect(
      (await access.resolve(caller(), { method: 'history/read', params })).ok,
    ).toBe(true)
    expect(
      (await access.resolve(caller(), { method: 'history/watch', params })).ok,
    ).toBe(false)
    const turn = { ...params, turnId: 'turn-1' }
    expect(
      (
        await access.resolve(caller(), {
          method: 'thread/turn/read',
          params: turn,
        })
      ).ok,
    ).toBe(false)
    expect(
      seen.map(({ access, operation }) => ({ access, ...operation })),
    ).toEqual([
      { access: 'read', method: 'history/read', target: params },
      { access: 'read', method: 'history/watch', target: params },
      { access: 'read', method: 'thread/turn/read', target: turn },
    ])
  })

  test('驱动配置与普通执行状态独立授权，拒绝附加身份和错误水位', async () => {
    const seen: CallerAuthorizationRequest[] = []
    const access = createCallerAccess('host-1', async (input) => {
      seen.push(input)
      return input.operation.method === 'thread/turn/read'
        ? allowed()
        : { allowed: false }
    })
    const resolution = { threadId: 'r', turnId: 'a', throughSeq: 8 }
    expect(
      (
        await access.resolve(caller(), {
          method: 'thread/turn/read',
          params: resolution,
        })
      ).ok,
    ).toBe(true)
    const method = 'agent/execution/read'
    const params = { ...resolution, acceptedSeq: 2 }
    expect((await access.resolve(caller(), { method, params })).ok).toBe(false)
    for (const bad of [
      { ...params, profileId: 'other' },
      { ...params, acceptedSeq: 9 },
    ])
      await expect(
        access.resolve(caller(), { method, params: bad }),
      ).rejects.toThrow()
    expect(
      seen.map(({ access, operation }) => ({ access, ...operation })),
    ).toEqual([
      { access: 'read', method: 'thread/turn/read', target: resolution },
      { access: 'read', method, target: params },
    ])
  })

  test('专家历史观察独立核权，只允许原接纳三元组，拒绝调用方补入猜测身份', async () => {
    const observed: CallerAuthorizationRequest[] = []
    const resolver = createCallerAccess('host-1', async (input) => {
      observed.push(input)
      return input.operation.method === 'expert/turn/watch'
        ? { allowed: false }
        : allowed()
    })
    const params = { threadId: 'thread-1', turnId: 'turn-1', acceptedSeq: 3 }
    expect(
      (
        await resolver.resolve(caller(), {
          method: 'expert/turn/watch',
          params,
        })
      ).ok,
    ).toBe(false)
    for (const patch of [
      { clientRequestId: 'other' },
      { profileId: 'other' },
      { acceptedSeq: 0 },
      { expertId: 'injected' },
    ]) {
      await expect(
        resolver.resolve(caller(), {
          method: 'expert/turn/watch',
          params: { ...params, ...patch },
        }),
      ).rejects.toThrow()
    }
    expect(
      observed.map(({ access, operation }) => ({ access, ...operation })),
    ).toEqual([{ access: 'read', method: 'expert/turn/watch', target: params }])
  })
  test('历史授权只携带原线程和显式窗口边界，不传分页游标和预算', async () => {
    const observed: CallerAuthorizationRequest[] = []
    const resolver = createCallerAccess('host-1', async (input) => {
      observed.push(input)
      return allowed()
    })
    const params = {
      threadId: 'thread-1',
      throughSeq: 19,
      limit: 8,
      cursor: 'opaque',
    }
    expect(
      (await resolver.resolve(caller(), { method: 'history/read', params })).ok,
    ).toBe(true)
    expect(observed.map((input) => input.operation)).toEqual([
      {
        method: 'history/read',
        target: { threadId: 'thread-1', throughSeq: 19 },
      },
    ])
  })

  test('列表授权区分内部线程和历史检索，不传查询内容或游标', async () => {
    const requests: CallerAuthorizationRequest[] = []
    const resolver = createCallerAccess('host-1', async (input) => {
      requests.push(input)
      return allowed()
    })
    for (const params of [
      { includeInternal: false, archived: true, cursor: 'secret' },
      { query: 'sensitive' },
      { includeInternal: true },
      { includeInternal: true, query: 'sensitive' },
    ])
      await resolver.resolve(caller(), { method: 'thread/list', params })
    expect(requests.map((input) => input.operation.target)).toEqual([
      {},
      { searchHistory: true },
      { includeInternal: true },
      { searchHistory: true, includeInternal: true },
    ])
  })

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
      listAgents: 'agent/list',
      readExpertSkills: 'agent/expert/skills/read',
      refreshAgents: 'agent/discovery/refresh',
      readExpertSettings: 'agent/expert/settings/read',
      setExpertEnabled: 'agent/expert/enabled/set',
      readExpertCandidates: 'agent/expert/candidates/read',
      registerExpert: 'agent/expert/register',
      readExpertRegistration: 'agent/expert/registration/read',
      listExpertRegistrations: 'agent/expert/registration/list',
      unregisterExpert: 'agent/expert/unregister',
      readExpertUnregistration: 'agent/expert/unregistration/read',
      readExpertConfigCandidates: 'agent/expert/config/candidates/read',
      changeExpertConfig: 'agent/expert/config/change',
      readExpertConfigChange: 'agent/expert/config/change/read',
      readInspection: 'diagnostics/access',
      readContext: 'context/read',
      readArtifact: 'artifact/read',
      releaseArtifact: 'artifact/release',
      listWorkflows: 'workflow/list',
      readWorkflow: 'workflow/read',
      submitWorkflow: 'workflow/submit',
      readWorkflowAdmission: 'workflow/admission/read',
      cancelWorkflow: 'workflow/cancel',
      listJobs: 'jobs/list',
      readJob: 'jobs/read',
      readJobEvents: 'jobs/events/read',
      submitJob: 'jobs/submit',
      readJobAdmission: 'jobs/admission/read',
      cancelJob: 'jobs/cancel',
      watchJobs: 'jobs/watch',
      contributions: 'ui/contributions/read',
      presentation: 'ui/presentation/set',
      pluginSettings: 'plugins/settings/read',
      pluginSet: 'plugins/enabled/set',
      pluginReceipt: 'plugins/mutation/read',
      listMcp: 'mcp/list',
      discoverMcp: 'mcp/discover',
      listSkills: 'skill/list',
      readSkill: 'skill/read',
      watchServices: 'service/catalog/watch',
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
    } satisfies Record<
      | keyof RuntimeFacade
      | 'readInspection'
      | 'readContext'
      | 'readArtifact'
      | 'releaseArtifact'
      | 'listWorkflows'
      | 'readWorkflow'
      | 'submitWorkflow'
      | 'readWorkflowAdmission'
      | 'cancelWorkflow'
      | 'listJobs'
      | 'readJob'
      | 'readJobEvents'
      | 'submitJob'
      | 'readJobAdmission'
      | 'cancelJob'
      | 'watchJobs'
      | 'contributions'
      | 'presentation'
      | 'pluginSettings'
      | 'pluginSet'
      | 'pluginReceipt'
      | 'listMcp'
      | 'discoverMcp'
      | 'listSkills'
      | 'readSkill'
      | 'watchServices'
      | 'listModels'
      | 'listAgents'
      | 'readExpertSkills'
      | 'refreshAgents'
      | 'readExpertSettings'
      | 'setExpertEnabled'
      | 'readExpertCandidates'
      | 'registerExpert'
      | 'listExpertRegistrations'
      | 'unregisterExpert'
      | 'readExpertUnregistration'
      | 'readExpertConfigCandidates'
      | 'changeExpertConfig'
      | 'readExpertConfigChange'
      | 'readExpertRegistration',
      CallerAccessMethod
    >
    expect(new Set(Object.values(mapping)).size).toBe(cases.length)
    expectTypeOf<
      Extract<CallerAccessRequest, { method: 'turn/interrupt' }>['params']
    >().toEqualTypeOf<Readonly<{ threadId: string; turnId: string }>>()
  })
})

test('重新发现单独申请写许可，拒绝只读授权、替换批次或降级返回的访问种类', async () => {
  const params = { afterDiscoveryId: crypto.randomUUID() }
  const readOnly = createCallerAccess('host-1', async ({ access }) =>
    access === 'read' ? allowed() : { allowed: false },
  )
  expect((await authorizeAgentList(readOnly, caller(), {})).ok).toBe(true)
  expect(
    (await authorizeAgentDiscoveryRefresh(readOnly, caller(), params)).ok,
  ).toBe(false)
  const resolver = createCallerAccess('host-1', async () => allowed())
  expect(
    await authorizeAgentDiscoveryRefresh(resolver, caller(), params),
  ).toMatchObject({ ok: true, value: { access: 'write' } })
  for (const change of ['batch', 'read']) {
    await expect(
      authorizeAgentDiscoveryRefresh(
        {
          ...resolver,
          async resolve(...args) {
            const result = await resolver.resolve(...args)
            if (!result.ok) return result
            const { value } = result
            return change === 'batch'
              ? {
                  ok: true,
                  value: {
                    ...value,
                    request: {
                      method: 'agent/discovery/refresh',
                      params: { afterDiscoveryId: crypto.randomUUID() },
                    },
                  },
                }
              : {
                  ok: true,
                  value: {
                    ...value,
                    scope: { ...value.scope, access: 'read' },
                  },
                }
          },
        },
        caller(),
        params,
      ),
    ).rejects.toThrow()
  }
})

test('启停独立于查询和重新发现授权，不能改变原配置、批次、版本和目标状态', async () => {
  const params = {
    afterDiscoveryId: crypto.randomUUID(),
    expertId: 'known',
    configRevision: 'a',
    enabled: false,
    expectedRevision: 0,
  }
  const prior = createCallerAccess('host-1', async ({ operation }) =>
    operation.method === 'agent/list' ||
    operation.method === 'agent/discovery/refresh'
      ? allowed()
      : { allowed: false },
  )
  expect((await authorizeAgentExpertSettings(prior, caller(), {})).ok).toBe(
    false,
  )
  expect((await authorizeAgentExpertEnabled(prior, caller(), params)).ok).toBe(
    false,
  )
  const resolver = createCallerAccess('host-1', async () => allowed())
  for (const change of [
    { enabled: true },
    { expertId: 'other' },
    { configRevision: 'b' },
    { expectedRevision: 1 },
    { afterDiscoveryId: crypto.randomUUID() },
  ]) {
    await expect(
      authorizeAgentExpertEnabled(
        {
          ...resolver,
          resolve: (caller, _, options) =>
            resolver.resolve(
              caller,
              {
                method: 'agent/expert/enabled/set',
                params: { ...params, ...change },
              },
              options,
            ),
        },
        caller(),
        params,
      ),
    ).rejects.toThrow()
  }
})

test('读取技能不能仅凭目录权，也不接受解析器替换专家或版本', async () => {
  const params = { expertId: 'archive', expertRevision: crypto.randomUUID() }
  const directory = createCallerAccess('host-1', async ({ operation }) =>
    operation.method === 'agent/list' ? allowed() : { allowed: false },
  )
  expect(
    (await authorizeAgentExpertSkills(directory, caller(), params)).ok,
  ).toBe(false)
  const resolver = createCallerAccess('host-1', async () => allowed())
  for (const change of [
    { expertId: 'other' },
    { expertRevision: crypto.randomUUID() },
  ]) {
    await expect(
      authorizeAgentExpertSkills(
        {
          ...resolver,
          resolve: (source, _, opts) =>
            resolver.resolve(
              source,
              {
                method: 'agent/expert/skills/read',
                params: { ...params, ...change },
              },
              opts,
            ),
        },
        caller(),
        params,
      ),
    ).rejects.toThrow()
  }
})

const directoryReads = [
  ['agent/expert/settings/read', authorizeAgentExpertSettings],
  ['agent/list', authorizeAgentList],
  ['model/list', authorizeModelList],
] as const

test.each(directoryReads)(
  '%s 目录授权拒绝解析器替换当前 Profile',
  async (_, authorize) => {
    const resolver = createCallerAccess('host-1', async () => allowed())
    await expect(
      authorize(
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
  },
)

test.each(directoryReads)(
  '%s 目录授权等待期间取消时不交付访问范围',
  async (_, authorize) => {
    const controller = new AbortController()
    const held = Promise.withResolvers<void>()
    const resolver = createCallerAccess('host-1', async (_request, options) => {
      expect(options?.signal).toBe(controller.signal)
      await held.promise
      return allowed()
    })
    const read = authorize(
      resolver,
      caller(),
      {},
      { signal: controller.signal },
    )
    controller.abort(new Error('连接已关闭'))
    held.resolve()
    await expect(read).rejects.toThrow('连接已关闭')
  },
)
