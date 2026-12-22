import { describe, expect, mock, test } from 'bun:test'
import {
  EXPERT_RESOURCE_NAMESPACE,
  EXPERT_TASK_CANCEL_SCOPE,
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_TOOL_NAME,
} from '@browseros/harness-core-api/ports/expert-task'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type AdmissionPlan,
  type AdmissionPlanResolver,
  type AdmissionRequest,
  createAdmissionResolver,
  type ResolvedAdmission,
} from '../../src/access/admission-resolver'
import {
  type CallerAccessAuthorizer,
  type CallerAccessResolver,
  createCallerAccess,
} from '../../src/access/caller-access'

/** 测试只改写独立 JSON 夹具，不把只读生产类型变成运行时可写能力。 */
type Mutable<T> = T extends readonly (infer I)[]
  ? Mutable<I>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T

/** 同一已创建 Thread 的原始文本请求，不带任何客户端自选执行配置。 */
function request(): Mutable<AdmissionRequest> {
  return {
    caller: {
      type: 'connection',
      hostEpoch: 'host-1',
      session: {
        connectionId: 'connection-1',
        profileId: 'profile-1',
        subjectId: 'subject-1',
      },
    },
    thread: {
      thread: {
        threadId: 'thread-1',
        profileId: 'profile-1',
        agentDefinitionId: 'agent-1',
        driver: 'native-loop',
        title: '',
        archived: false,
        origin: { type: 'root' },
        createdAt: 10,
        updatedAt: 10,
      },
      activeTurnId: null,
      throughSeq: 1,
    },
    params: {
      threadId: 'thread-1',
      clientRequestId: 'request-1',
      input: [{ type: 'text', text: '原始输入 😀' }],
    },
    execution: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      agentInstanceId: 'instance-1',
    },
  }
}

/** 全部预算字段显式存在；只提供非秘密元数据，不启动真实服务。 */
function plan(): Mutable<AdmissionPlan> {
  return {
    configuration: {
      revision: 'configuration-v1',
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
    resources: {
      scopeId: 'resources-1',
      workspace: { namespace: 'workspace', resourceId: 'workspace-1' },
      references: [{ namespace: 'browser', resourceId: 'browser-1' }],
    },
    deadlineAt: null,
    parent: null,
  }
}

/** 明确注入测试授权，工具资源只读不影响保存 Harness 事实的写权限。 */
function access(): CallerAccessResolver {
  return createCallerAccess('host-1', async () => ({
    allowed: true,
    authorization: {
      scopeId: 'storage-scope',
      policyRevision: 'storage-policy',
    },
  }))
}

/** 同一个原生 signal 贯穿准备和结果，owner 保留其控制器。 */
async function prepared(
  input: AdmissionRequest = request(),
  selected: AdmissionPlan = plan(),
  now = 1000,
): Promise<ResolvedAdmission> {
  const result = await createAdmissionResolver(
    access(),
    () => now,
    async () => ({ ok: true, value: selected }),
  ).resolve(input, new AbortController().signal)
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

test('只有内部管理入口的固定取消请求和完整原资源可保留非只读 ToolTask', async () => {
  const input = request()
  const selected = plan()
  const { thread } = input.thread
  input.source = 'tool-task'
  input.caller = {
    type: 'internal',
    hostEpoch: 'host-1',
    principal: { profileId: thread.profileId, subjectId: 'subject-1' },
  }
  thread.driver = 'tool-task'
  thread.agentDefinitionId = EXPERT_TASK_CONTROL_AGENT
  input.params.clientRequestId = `cancel:${'b'.repeat(64)}`
  input.params.input = [
    { type: 'text', text: `工具任务：${EXPERT_TASK_TOOL_NAME.cancel}` },
  ]
  selected.configuration.agent.agentDefinitionId = EXPERT_TASK_CONTROL_AGENT
  selected.configuration.driver = {
    kind: 'tool-task',
    capabilities: selected.configuration.driver.capabilities,
  }
  selected.authorization.scopeId = EXPERT_TASK_CANCEL_SCOPE
  selected.authorization.readOnly = false
  selected.resources.workspace = null
  selected.resources.references = [
    { namespace: EXPERT_TASK_NAMESPACE, resourceId: crypto.randomUUID() },
    {
      namespace: EXPERT_RESOURCE_NAMESPACE,
      resourceId: `expert:${crypto.randomUUID()}`,
    },
    { namespace: 'harness-a2a-source-thread', resourceId: 'source' },
    { namespace: 'harness-a2a-binding', resourceId: 'a'.repeat(64) },
  ]
  expect((await prepared(input, selected)).context.authorization.readOnly).toBe(
    false,
  )
  for (const mutate of [
    (p: Mutable<AdmissionPlan>) => {
      p.authorization.scopeId = 'native-expert-task-read'
    },
    (p: Mutable<AdmissionPlan>) => {
      p.authorization.readOnly = true
    },
    (p: Mutable<AdmissionPlan>) => {
      p.resources.workspace = plan().resources.workspace
    },
    (p: Mutable<AdmissionPlan>) => {
      p.resources.references.pop()
    },
    (p: Mutable<AdmissionPlan>) => {
      p.resources.references.reverse()
    },
    (p: Mutable<AdmissionPlan>) => {
      p.resources.references[3] = {
        namespace: 'harness-a2a-binding',
        resourceId: 'wrong',
      }
    },
  ]) {
    const other = structuredClone(selected)
    mutate(other)
    expect((await prepared(input, other)).context.authorization.readOnly).toBe(
      true,
    )
  }
  for (const change of [
    { clientRequestId: 'unknown' },
    { input: [{ type: 'text' as const, text: '工具任务：get_expert_task' }] },
    { input: [...input.params.input, ...input.params.input] },
  ])
    expect(
      (
        await prepared(
          { ...input, params: { ...input.params, ...change } },
          selected,
        )
      ).context.authorization.readOnly,
    ).toBe(true)
  const client = { ...input, caller: request().caller }
  await expect(prepared(client, selected)).rejects.toThrow()
  selected.configuration.agent.agentDefinitionId = thread.agentDefinitionId =
    'other'
  expect((await prepared(input, selected)).context.authorization.readOnly).toBe(
    true,
  )
})

/** 用明确握手制造异步窗口，避免依赖计时器或调度速度。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** 实际父工具 Item 与子执行成对；不以模型 call ID、RPC ID 或当前活跃 Turn 替代。 */
function delegation() {
  const input = request()
  input.thread.thread.origin = {
    type: 'delegation',
    delegationId: 'delegation-1',
    parentThreadId: 'parent-thread',
  }
  const selected = plan()
  selected.parent = {
    context: {
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'parent-subject' },
      execution: {
        threadId: 'parent-thread',
        turnId: 'parent-turn',
        agentInstanceId: 'parent-instance',
      },
      authorization: {
        scopeId: 'parent-scope',
        policyRevision: 'parent-policy',
        readOnly: true,
      },
      budget: structuredClone(selected.budget),
      deadlineAt: 1600,
    },
    item: {
      profileId: 'profile-1',
      threadId: 'parent-thread',
      turnId: 'parent-turn',
      itemId: 'parent-tool-item',
      createdSeq: 200,
      lastSeq: 200,
      createdAt: 20,
      updatedAt: 20,
      payload: {
        type: 'tool_call',
        invocationId: 'actual-invocation',
        toolName: 'delegate',
        argumentsDigest: 'digest',
        argumentsSummary: '',
        status: 'dispatched',
        resultSummary: null,
        error: null,
        artifactIds: [],
        delegation: {
          delegationId: 'delegation-1',
          targetAgentId: 'target-agent',
          childThreadId: 'thread-1',
          childTurnId: 'turn-1',
        },
      },
    },
  }
  return { input, selected, parent: selected.parent }
}

describe('接纳快照与可信委托', () => {
  test('固定 native 版本、资源与独立授权；不生成接纳事实', async () => {
    const input = request()
    const selected = plan()
    const controller = new AbortController()
    const provider = mock<AdmissionPlanResolver>(async (metadata, signal) => {
      expect(metadata).toEqual({
        hostEpoch: 'host-1',
        principal: { profileId: 'profile-1', subjectId: 'subject-1' },
        thread: input.thread,
        execution: input.execution,
        requestedBudget: {},
      })
      expect(Object.isFrozen(metadata.thread.thread)).toBe(true)
      expect(signal).toBe(controller.signal)
      return { ok: true, value: selected }
    })
    const clock = mock(() => 1000)
    const resolver = createAdmissionResolver(access(), clock, provider)
    const result = await resolver.resolve(input, controller.signal)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('应解析成功')
    const value = result.value
    expect(Object.keys(value).sort()).toEqual([
      'configuration',
      'context',
      'createdAt',
      'persistenceScope',
      'request',
      'thread',
    ])
    expect(value.configuration).toEqual(selected.configuration)
    expect(value.context.lineage).toEqual({ type: 'root' })
    expect(value.context.authorization).toEqual(selected.authorization)
    expect(value.persistenceScope).toEqual({
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
      authorization: {
        scopeId: 'storage-scope',
        policyRevision: 'storage-policy',
      },
      access: 'write',
    })
    expect(value.context.resources).toEqual(selected.resources)
    expect(value.context.signal).toBe(controller.signal)
    expect(value.createdAt).toBe(1000)
    expect(clock).toHaveBeenCalledTimes(1)
    expect(provider).toHaveBeenCalledTimes(1)
    expect(Object.isFrozen(value.context.resources.references)).toBe(true)
    expect(Object.isFrozen(controller.signal)).toBe(false)
    expect(Object.isFrozen(input.thread)).toBe(false)
    expect(Object.isFrozen(selected.configuration)).toBe(false)
    controller.abort('owner 停止')
    expect(value.context.signal.aborted).toBe(true)
    expect(value.context.signal.reason).toBe('owner 停止')
  })

  test('ACP 只固定外部配置引用，无本地模型或服务构造', async () => {
    const input = request()
    input.thread.thread.driver = 'acp'
    const selected = plan()
    selected.configuration.driver = {
      kind: 'acp',
      capabilities: {
        ...selected.configuration.driver.capabilities,
        contextInspection: 'opaque',
      },
      acp: { agentId: 'acp-1', revision: 'acp-v1' },
    }
    expect((await prepared(input, selected)).configuration.driver).toEqual(
      selected.configuration.driver,
    )
  })

  test('internal 同样授权，快照主体取自可信 Caller', async () => {
    const input = request()
    input.caller = {
      type: 'internal',
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'internal-subject' },
    }
    const authorize = mock(async () => ({
      allowed: true as const,
      authorization: { scopeId: 's', policyRevision: 'p' },
    }))
    const result = await createAdmissionResolver(
      createCallerAccess('host-1', authorize),
      () => 1000,
      async () => ({ ok: true, value: plan() }),
    ).resolve(input, new AbortController().signal)
    expect(result.ok && result.value.context.principal.subjectId).toBe(
      'internal-subject',
    )
    expect(authorize).toHaveBeenCalledTimes(1)
  })

  test('活跃槽位、归档与相同请求不在元数据解析中伪造互斥/幂等结论', async () => {
    const input = request()
    input.thread.activeTurnId = 'already-active'
    input.thread.thread.archived = true
    const resolver = createAdmissionResolver(
      access(),
      () => 1000,
      async () => ({ ok: true, value: plan() }),
    )
    for (let i = 0; i < 2; i++)
      expect(
        (await resolver.resolve(input, new AbortController().signal)).ok,
      ).toBe(true)
    expect(input.thread.activeTurnId).toBe('already-active')
  })

  test('原始请求不被有效预算覆盖；返回对象与外部可变数据隔离', async () => {
    const input = request()
    input.params.budget = { maxSteps: 100, maxToolCalls: 0 }
    const selected = plan()
    selected.budget.limits.maxSteps = 4
    const value = await prepared(input, selected)
    const text = input.params.input[0]
    const resource = selected.resources.references[0]
    if (!text || !resource) throw new Error('测试夹具缺少原始输入或资源')
    text.text = '后改'
    input.thread.thread.title = '后改'
    selected.configuration.agent.revision = 'agent-v2'
    resource.resourceId = 'other'
    expect(value.request.input[0]?.text).toBe('原始输入 😀')
    expect(value.request.budget).toEqual({ maxSteps: 100, maxToolCalls: 0 })
    expect(value.context.budget.limits.maxSteps).toBe(4)
    expect(value.context.budget.limits.maxToolCalls).toBe(0)
    expect(value.configuration.agent.revision).toBe('agent-v1')
    expect(value.context.resources.references[0]?.resourceId).toBe('browser-1')
    expect(value.thread.thread.title).toBe('')
    expect(Object.isFrozen(value.request.input[0])).toBe(true)
    expect(Object.isFrozen(value.context)).toBe(true)
    expect(Object.isFrozen(value.context.budget.limits)).toBe(true)
  })

  test('授权等待期间改写原输入不替换本次主体、目标、预算和配置查找输入', async () => {
    const input = request()
    const started = deferred<void>()
    const release = deferred<void>()
    const authority = createCallerAccess('host-1', async () => {
      started.resolve()
      await release.promise
      return {
        allowed: true,
        authorization: { scopeId: 's', policyRevision: 'p' },
      }
    })
    const provider = mock<AdmissionPlanResolver>(async (metadata) => {
      expect(metadata.principal.subjectId).toBe('subject-1')
      expect(metadata.execution.turnId).toBe('turn-1')
      expect(metadata.requestedBudget).toEqual({})
      return { ok: true, value: plan() }
    })
    const pending = createAdmissionResolver(
      authority,
      () => 1000,
      provider,
    ).resolve(input, new AbortController().signal)
    await started.promise
    if (input.caller.type === 'connection')
      input.caller.session.subjectId = 'changed'
    input.params.threadId = 'changed'
    input.params.budget = { maxSteps: 0 }
    input.execution.turnId = 'changed'
    release.resolve()
    const result = await pending
    expect(result.ok && result.value.request.threadId).toBe('thread-1')
    expect(provider).toHaveBeenCalledTimes(1)
  })
})

describe('预算、期限与父子关联', () => {
  test('全八项预算取服务端、请求与父上限交集，沿用共享账户', async () => {
    const { input, selected, parent } = delegation()
    selected.authorization.readOnly = false
    input.params.budget = {
      maxSteps: 3,
      maxModelAttempts: 8,
      maxToolCalls: 2,
      maxInputTokens: 200,
      maxOutputTokens: 40,
      timeoutMs: 700,
      maxConcurrency: 5,
      maxArtifactBytes: 1000,
    }
    selected.budget.limits = {
      maxSteps: 9,
      maxModelAttempts: 5,
      maxToolCalls: 0,
      maxInputTokens: null,
      maxOutputTokens: 80,
      timeoutMs: 900,
      maxConcurrency: 4,
      maxArtifactBytes: 800,
    }
    parent.context.budget.limits = {
      maxSteps: 5,
      maxModelAttempts: null,
      maxToolCalls: 4,
      maxInputTokens: 100,
      maxOutputTokens: null,
      timeoutMs: 800,
      maxConcurrency: 2,
      maxArtifactBytes: null,
    }
    const value = await prepared(input, selected)
    expect(value.context.budget).toEqual({
      accountId: 'account-1',
      limits: {
        maxSteps: 3,
        maxModelAttempts: 5,
        maxToolCalls: 0,
        maxInputTokens: 100,
        maxOutputTokens: 40,
        timeoutMs: 700,
        maxConcurrency: 2,
        maxArtifactBytes: 800,
      },
    })
    expect(value.context.deadlineAt).toBe(1600)
    expect(value.context.authorization.readOnly).toBe(true)
    expect(value.context.lineage).toEqual({
      type: 'delegation',
      delegationId: 'delegation-1',
      parentThreadId: 'parent-thread',
      parentTurnId: 'parent-turn',
      parentItemId: 'parent-tool-item',
      parentInvocationId: 'actual-invocation',
    })
    // 父 seq=200 与子 seq=1 分别合法，不进行跨 Thread 序号比较。
    expect(value.thread.throughSeq).toBe(1)
    expect(value.context.principal.subjectId).toBe('subject-1')
  })

  test('不设预算时显式保留 null，无伪造默认额度或期限', async () => {
    const value = await prepared()
    expect(Object.values(value.context.budget.limits)).toEqual(
      Array(8).fill(null),
    )
    expect(value.context.deadlineAt).toBeNull()
    expect(Object.hasOwn(value.request, 'budget')).toBe(false)
  })

  test.each([
    { owner: null, timeout: 500, expected: 1500 },
    { owner: 1200, timeout: 500, expected: 1200 },
    { owner: 1800, timeout: 500, expected: 1500 },
    { owner: 1900, timeout: null, expected: 1900 },
  ])(
    '绝对期限与相对 timeout 收紧：%j',
    async ({ owner, timeout, expected }) => {
      const selected = plan()
      selected.deadlineAt = owner
      selected.budget.limits.timeoutMs = timeout
      expect((await prepared(request(), selected)).context.deadlineAt).toBe(
        expected,
      )
    },
  )

  test('时钟在元数据查询完成后读取；无隐藏计时器', async () => {
    let time = 1000
    const clock = mock(() => time)
    const result = await createAdmissionResolver(access(), clock, async () => {
      expect(clock).not.toHaveBeenCalled()
      time = 1200
      const selected = plan()
      selected.budget.limits.timeoutMs = 100
      return { ok: true, value: selected }
    }).resolve(request(), new AbortController().signal)
    expect(result.ok && result.value.createdAt).toBe(1200)
    expect(result.ok && result.value.context.deadlineAt).toBe(1300)
  })

  test.each([0, 999, 1000])(
    '已过期绝对期限 %i 返回明确拒绝',
    async (expiry) => {
      const selected = plan()
      selected.deadlineAt = expiry
      const result = await createAdmissionResolver(
        access(),
        () => 1000,
        async () => ({ ok: true, value: selected }),
      ).resolve(request(), new AbortController().signal)
      expect(!result.ok && result.error.data.code).toBe('STALE_RESOURCE')
    },
  )

  test.each([
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ])('非法时钟 %s 拒绝', async (time) => {
    await expect(prepared(request(), plan(), time)).rejects.toThrow()
  })

  test('期限加法不能溢出；安全整数边界可用', async () => {
    const selected = plan()
    selected.budget.limits.timeoutMs = 1
    await expect(
      prepared(request(), selected, Number.MAX_SAFE_INTEGER),
    ).rejects.toThrow('安全整数')
    expect(
      (await prepared(request(), selected, Number.MAX_SAFE_INTEGER - 1)).context
        .deadlineAt,
    ).toBe(Number.MAX_SAFE_INTEGER)
  })

  const invalidParents: [
    string,
    (data: ReturnType<typeof delegation>) => void,
  ][] = [
    [
      '缺少父执行',
      ({ selected }) => {
        selected.parent = null
      },
    ],
    [
      '旧 Host',
      ({ parent }) => {
        parent.context.hostEpoch = 'old-host'
      },
    ],
    [
      '跨 Profile',
      ({ parent }) => {
        parent.context.principal.profileId = 'other-profile'
      },
    ],
    [
      '错误父 Thread',
      ({ parent }) => {
        parent.context.execution.threadId = 'other-parent'
      },
    ],
    [
      '复用父 Turn',
      ({ input, parent }) => {
        parent.context.execution.turnId = input.execution.turnId
        parent.item.turnId = input.execution.turnId
      },
    ],
    [
      '复用父实例',
      ({ input, parent }) => {
        parent.context.execution.agentInstanceId =
          input.execution.agentInstanceId
      },
    ],
    [
      '错误 Item Profile',
      ({ parent }) => {
        parent.item.profileId = 'other-profile'
      },
    ],
    [
      '错误 Item Thread',
      ({ parent }) => {
        parent.item.threadId = 'other-parent'
      },
    ],
    [
      '错误 Item Turn',
      ({ parent }) => {
        parent.item.turnId = 'other-turn'
      },
    ],
    [
      '非工具 Item',
      ({ parent }) => {
        parent.item.payload = {
          type: 'assistant_message',
          text: '',
          status: 'in_progress',
        }
      },
    ],
    [
      '缺少委派关联',
      ({ parent }) => {
        if (parent.item.payload.type === 'tool_call')
          delete parent.item.payload.delegation
      },
    ],
    [
      '错误委派身份',
      ({ input }) => {
        input.thread.thread.origin = {
          type: 'delegation',
          delegationId: 'wrong',
          parentThreadId: 'parent-thread',
        }
      },
    ],
    [
      '错误子 Thread',
      ({ input }) => {
        input.execution.threadId = 'other-child'
        input.params.threadId = 'other-child'
        input.thread.thread.threadId = 'other-child'
      },
    ],
    [
      '错误子 Turn',
      ({ input }) => {
        input.execution.turnId = 'other-child-turn'
      },
    ],
    [
      '新开预算账户',
      ({ selected }) => {
        selected.budget.accountId = 'new-account'
      },
    ],
  ]
  test.each(invalidParents)('拒绝不一致委派：%s', async (_, change) => {
    const data = delegation()
    change(data)
    await expect(prepared(data.input, data.selected)).rejects.toThrow()
  })

  test('根 Thread 拒绝附带父关联', async () => {
    await expect(prepared(request(), delegation().selected)).rejects.toThrow(
      '根 Thread',
    )
  })
})

describe('拒绝、异常与取消', () => {
  test.each(['old-host', 'denied', 'wrong-profile', 'tool-task'])(
    '在配置查询前拒绝 %s',
    async (reason) => {
      const input = request()
      if (reason === 'old-host') input.caller.hostEpoch = 'old-host'
      if (reason === 'wrong-profile')
        input.thread.thread.profileId = 'other-profile'
      if (reason === 'tool-task') input.thread.thread.driver = 'tool-task'
      const authorize = mock<CallerAccessAuthorizer>(async () =>
        reason === 'denied'
          ? { allowed: false }
          : {
              allowed: true,
              authorization: { scopeId: 's', policyRevision: 'p' },
            },
      )
      const authority = createCallerAccess('host-1', authorize)
      const provider = mock<AdmissionPlanResolver>(async () => ({
        ok: true,
        value: plan(),
      }))
      const result = await createAdmissionResolver(
        authority,
        () => 1000,
        provider,
      ).resolve(input, new AbortController().signal)
      expect(result.ok).toBe(false)
      if (result.ok) throw new Error('应拒绝')
      expect(result.error.data.code).toBe(
        reason === 'old-host'
          ? 'HOST_UNAVAILABLE'
          : reason === 'tool-task'
            ? 'CAPABILITY_UNSUPPORTED'
            : 'PERMISSION_DENIED',
      )
      expect(provider).not.toHaveBeenCalled()
      expect(authorize).toHaveBeenCalledTimes(reason === 'old-host' ? 0 : 1)
    },
  )

  test('解析器明确拒绝保留业务结果；不读取时钟', async () => {
    const failure = {
      ok: false as const,
      error: {
        message: '所需版本已失效',
        data: { code: 'STALE_RESOURCE' as const, retryable: false },
      },
    }
    const clock = mock(() => 1000)
    const result = await createAdmissionResolver(
      access(),
      clock,
      async () => failure,
    ).resolve(request(), new AbortController().signal)
    expect(result).toEqual(failure)
    expect(Object.isFrozen(result)).toBe(true)
    expect(result).not.toBe(failure)
    expect(clock).not.toHaveBeenCalled()
  })

  test('后端异常不伪装成业务拒绝或默认配置', async () => {
    const fault = new Error('测试后端错误')
    await expect(
      createAdmissionResolver(
        access(),
        () => 1000,
        async () => {
          throw fault
        },
      ).resolve(request(), new AbortController().signal),
    ).rejects.toBe(fault)
  })

  test('已取消时不开始授权或配置查询', async () => {
    const controller = new AbortController()
    controller.abort('already-stopped')
    const authorize = mock(async () => ({ allowed: false as const }))
    const provider = mock<AdmissionPlanResolver>(async () => ({
      ok: true,
      value: plan(),
    }))
    await expect(
      createAdmissionResolver(
        createCallerAccess('host-1', authorize),
        () => 1000,
        provider,
      ).resolve(request(), controller.signal),
    ).rejects.toBe('already-stopped')
    expect(authorize).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
  })

  test('等待计划期间取消须等查询退出，再 reject，不移交上下文', async () => {
    const controller = new AbortController()
    const started = deferred<void>()
    const release = deferred<void>()
    let exited = false
    const clock = mock(() => 1000)
    const pending = createAdmissionResolver(access(), clock, async () => {
      started.resolve()
      await release.promise
      exited = true
      return { ok: true, value: plan() }
    }).resolve(request(), controller.signal)
    await started.promise
    controller.abort('stop-preparation')
    expect(exited).toBe(false)
    release.resolve()
    await expect(pending).rejects.toBe('stop-preparation')
    expect(exited).toBe(true)
    expect(clock).not.toHaveBeenCalled()
  })

  test('等待授权期间取消不开始计划查询', async () => {
    const controller = new AbortController()
    const provider = mock<AdmissionPlanResolver>(async () => ({
      ok: true,
      value: plan(),
    }))
    const authority = createCallerAccess('host-1', async () => {
      controller.abort('stop-access')
      return { allowed: false }
    })
    await expect(
      createAdmissionResolver(authority, () => 1000, provider).resolve(
        request(),
        controller.signal,
      ),
    ).rejects.toBe('stop-access')
    expect(provider).not.toHaveBeenCalled()
  })

  test('最后同步步骤发生取消也不能移交成功', async () => {
    const controller = new AbortController()
    const resolver = createAdmissionResolver(
      access(),
      () => {
        controller.abort('stop-at-handoff')
        return 1000
      },
      async () => ({ ok: true, value: plan() }),
    )
    await expect(resolver.resolve(request(), controller.signal)).rejects.toBe(
      'stop-at-handoff',
    )
  })

  test('时钟触发取消时，不把取消改写为期限业务拒绝', async () => {
    const controller = new AbortController()
    const selected = plan()
    selected.deadlineAt = 1000
    const resolver = createAdmissionResolver(
      access(),
      () => {
        controller.abort('cancel-before-expiry-check')
        return 1000
      },
      async () => ({ ok: true, value: selected }),
    )
    await expect(resolver.resolve(request(), controller.signal)).rejects.toBe(
      'cancel-before-expiry-check',
    )
  })
})

describe('严格输入和可信返回值校验', () => {
  const invalidRequests: [
    string,
    (value: Mutable<AdmissionRequest>) => unknown,
  ][] = [
    [
      '参数选身份',
      (value) => {
        Object.assign(value.params, { profileId: 'other' })
        return value
      },
    ],
    [
      '空执行实例',
      (value) => {
        value.execution.agentInstanceId = ''
        return value
      },
    ],
    [
      '目标错配',
      (value) => {
        value.execution.threadId = 'other'
        return value
      },
    ],
    [
      '参数错配',
      (value) => {
        value.params.threadId = 'other'
        return value
      },
    ],
    [
      '未创建 Thread',
      (value) => {
        value.thread.throughSeq = 0
        return value
      },
    ],
    ['额外句柄', (value) => ({ ...value, dispose: () => {} })],
    [
      '非法原型',
      (value) => Object.assign(Object.create({ inherited: true }), value),
    ],
    [
      '隐藏字段',
      (value) => Object.defineProperty(value, 'hidden', { value: true }),
    ],
  ]
  test.each(invalidRequests)('拒绝请求：%s', async (_, change) => {
    const provider = mock<AdmissionPlanResolver>(async () => ({
      ok: true,
      value: plan(),
    }))
    await expect(
      createAdmissionResolver(access(), () => 1000, provider).resolve(
        change(request()) as AdmissionRequest,
        new AbortController().signal,
      ),
    ).rejects.toThrow()
    expect(provider).not.toHaveBeenCalled()
  })

  const invalidPlans: [string, (value: Mutable<AdmissionPlan>) => void][] = [
    [
      '配置 Profile',
      (value) => {
        value.configuration.profileId = 'other'
      },
    ],
    [
      '配置 Agent',
      (value) => {
        value.configuration.agent.agentDefinitionId = 'other'
      },
    ],
    [
      'Driver 错配',
      (value) => {
        value.configuration.driver = {
          kind: 'tool-task',
          capabilities: value.configuration.driver.capabilities,
        }
      },
    ],
    [
      '空配置版本',
      (value) => {
        value.configuration.revision = ''
      },
    ],
    [
      '空 Agent 版本',
      (value) => {
        value.configuration.agent.revision = ''
      },
    ],
    [
      '空 Provider 版本',
      (value) => {
        if (value.configuration.driver.kind === 'native-loop')
          value.configuration.driver.model.providerRevision = ''
      },
    ],
    [
      '空模型',
      (value) => {
        if (value.configuration.driver.kind === 'native-loop')
          value.configuration.driver.model.modelId = ''
      },
    ],
    [
      '双 Driver 选择',
      (value) => {
        Object.assign(value.configuration.driver, {
          acp: { agentId: 'a', revision: 'v' },
        })
      },
    ],
    [
      '附加秘密',
      (value) => {
        Object.assign(value.configuration, { apiKey: 'test-secret' })
      },
    ],
    [
      '预算缺项',
      (value) => {
        Reflect.deleteProperty(value.budget.limits, 'maxSteps')
      },
    ],
    [
      '预算附加项',
      (value) => {
        Object.assign(value.budget.limits, { extra: 1 })
      },
    ],
    [
      '预算负数',
      (value) => {
        value.budget.limits.maxToolCalls = -1
      },
    ],
    [
      '预算非整数',
      (value) => {
        value.budget.limits.maxSteps = 1.5
      },
    ],
    [
      '零并发',
      (value) => {
        value.budget.limits.maxConcurrency = 0
      },
    ],
    [
      '零超时',
      (value) => {
        value.budget.limits.timeoutMs = 0
      },
    ],
    [
      '空账户',
      (value) => {
        value.budget.accountId = ''
      },
    ],
    [
      '非布尔授权',
      (value) => {
        Object.assign(value.authorization, { readOnly: 'false' })
      },
    ],
    [
      '资源附加句柄',
      (value) => {
        Object.assign(value.resources, { dispose: () => {} })
      },
    ],
    [
      '资源附加字段',
      (value) => {
        if (!value.resources.workspace) throw new Error('测试夹具缺少工作区')
        Object.assign(value.resources.workspace, { path: 'test-path' })
      },
    ],
    [
      '稀疏引用',
      (value) => {
        value.resources.references.length = 2
      },
    ],
    [
      '非法期限',
      (value) => {
        value.deadlineAt = Number.POSITIVE_INFINITY
      },
    ],
  ]
  test.each(invalidPlans)('拒绝计划：%s', async (_, change) => {
    const selected = plan()
    change(selected)
    await expect(prepared(request(), selected)).rejects.toThrow()
  })

  test('校验不执行输入或计划 getter', async () => {
    const getter = mock(() => '不得读取')
    const input = request()
    Object.defineProperty(input.params, 'input', {
      enumerable: true,
      get: getter,
    })
    await expect(prepared(input)).rejects.toThrow()
    const selected = plan()
    Object.defineProperty(selected.configuration, 'revision', {
      enumerable: true,
      get: getter,
    })
    await expect(prepared(request(), selected)).rejects.toThrow()
    expect(getter).not.toHaveBeenCalled()
  })

  test.each([
    {
      ok: true,
      value: plan(),
      error: {
        message: 'both',
        data: { code: 'STALE_RESOURCE', retryable: false },
      },
    },
    {
      ok: false,
      error: { message: 'bad', data: { code: 'UNKNOWN', retryable: false } },
    },
    {
      ok: false,
      error: {
        message: 'cursor',
        data: { code: 'CURSOR_EXPIRED', retryable: false },
      },
    },
    { ok: 'true', value: plan() },
  ])('坏结果封装不能当成功 %j', async (raw) => {
    const resolver = createAdmissionResolver(
      access(),
      () => 1000,
      async () => raw as unknown as RuntimeResult<AdmissionPlan>,
    )
    await expect(
      resolver.resolve(request(), new AbortController().signal),
    ).rejects.toThrow()
  })

  test.each(['read', 'host', 'profile', 'subject'])(
    '访问委托不能替换写范围绑定：%s',
    async (field) => {
      const real = access()
      const altered: CallerAccessResolver = {
        hostEpoch: real.hostEpoch,
        resolve: async (...args) => {
          const result = await real.resolve(...args)
          if (!result.ok) return result
          const value = structuredClone(result.value)
          if (field === 'read') Object.assign(value.scope, { access: 'read' })
          if (field === 'host')
            Object.assign(value.scope, { hostEpoch: 'old-host' })
          if (field === 'profile')
            Object.assign(value.scope.principal, { profileId: 'other-profile' })
          if (field === 'subject')
            Object.assign(value.scope.principal, { subjectId: 'other-subject' })
          return { ok: true, value }
        },
      }
      const provider = mock<AdmissionPlanResolver>(async () => ({
        ok: true,
        value: plan(),
      }))
      await expect(
        createAdmissionResolver(altered, () => 1000, provider).resolve(
          request(),
          new AbortController().signal,
        ),
      ).rejects.toThrow()
      expect(provider).not.toHaveBeenCalled()
    },
  )
})
