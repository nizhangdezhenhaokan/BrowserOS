/** 用可变权威快照验证 Boot 适配，并用真实 PolicyService 验证权限拒绝。 */
import { expect, mock, test } from 'bun:test'
import {
  createReadCurrentToolPolicy,
  type ReadCurrentToolPolicyDependencies,
  type ResourceOwnerToolPolicy,
} from '@browseros/harness-boot/factories/read-current-tool-policy'
import {
  createThreadToolPolicyOwner,
  THREAD_RESOURCE_NAMESPACE,
} from '@browseros/harness-boot/factories/thread-tool-policy-owner'
import {
  captureToolPolicyBinding,
  createPolicyService,
  type PolicyServiceDependencies,
} from '@browseros/harness-core/policy/policy-service'
import { createScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import {
  createResolveToolPolicy,
  type HostToolPolicyScope,
  type HostToolPolicySnapshot,
  type ResolveToolPolicyDependencies,
} from '../src/factories/resolve-tool-policy'

type Resolve = PolicyServiceDependencies['resolvePolicy']
type Request = Parameters<Resolve>[0]
type Read = ResolveToolPolicyDependencies['readCurrent']
const hostEpoch = 'current-host'
const principal = { profileId: 'profile', subjectId: 'subject' } as const
const resource = { namespace: 'documents', resourceId: 'record' }
const turn = {
  threadId: 'child-thread',
  turnId: 'child-turn',
  agentInstanceId: 'child-instance',
}
const parentTurn = {
  threadId: 'parent-thread',
  turnId: 'parent-turn',
  agentInstanceId: 'parent-instance',
}
const lineage = {
  type: 'delegation',
  delegationId: 'delegate',
  parentThreadId: parentTurn.threadId,
  parentTurnId: parentTurn.turnId,
  parentItemId: 'parent-item',
  parentInvocationId: 'parent-call',
} as const

function fixture(source: 'root' | 'delegation' | 'external-mcp' = 'root') {
  let at = 100
  const stop = new AbortController()
  const origin: Request['intent']['origin'] =
    source === 'external-mcp'
      ? ({ source, clientId: 'client', auditId: 'audit' } as const)
      : ({
          source: 'tool-task',
          turn,
          lineage: source === 'delegation' ? lineage : { type: 'root' },
          itemId: 'item',
        } as const)
  const intent = {
    invocationId: 'call',
    revision: 'intent-revision',
    origin,
    context: {
      hostEpoch,
      principal,
      authorization: {
        scopeId: 'leaf',
        policyRevision: 'admission-revision',
        readOnly: false,
      },
      budget: {
        accountId: 'budget',
        limits: {
          maxSteps: null,
          maxModelAttempts: null,
          maxToolCalls: 4,
          maxInputTokens: null,
          maxOutputTokens: null,
          timeoutMs: null,
          maxConcurrency: 1,
          maxArtifactBytes: null,
        },
      },
      resources: {
        scopeId: 'leaf-resources',
        workspace: null,
        references: [resource],
      },
      deadlineAt: 190,
    },
    descriptor: {
      reference: {
        registrationId: 'registration',
        revision: 'tool-version',
        toolName: 'document',
      },
      namespace: 'documents',
      ownerId: 'tool-owner',
      scopeId: 'tool-registry',
      schemaVersion: 1,
      description: '读取记录',
      inputSchema: { type: 'string' },
      outputSchema: { type: 'string' },
      effects: ['read'],
      requiredCapabilities: ['document.read'],
      timeoutMs: 100,
      concurrencyKey: null,
      idempotency: 'none',
    },
    arguments: 'document-arguments',
    argumentsDigest: 'digest',
    effects: ['read'],
    resources: [resource],
    deadlineAt: 180,
    limits: {
      maxArgumentsBytes: 128,
      maxResultBytes: 1024,
      maxModelContentBytes: 128,
      maxArtifacts: 0,
      maxResourceEffects: 1,
    },
  } satisfies Request['intent']
  const request: Request = {
    phase: 'preparation',
    binding: captureToolPolicyBinding(intent),
    intent,
    signal: stop.signal,
  }
  const leaf: HostToolPolicyScope = {
    hostEpoch,
    principal,
    scopeId: 'leaf',
    resourceScopeId: 'leaf-resources',
    owner:
      source === 'external-mcp'
        ? { type: 'external-mcp', clientId: 'client', auditId: 'audit' }
        : {
            type: 'turn',
            turn,
            lineage: source === 'delegation' ? lineage : { type: 'root' },
          },
    active: true,
    expiresAt: null,
    parentScopeId: source === 'delegation' ? 'parent' : null,
    limits: {
      readOnly: false,
      effects: ['read'],
      capabilities: ['document.read'],
    },
    resourceGrants: [
      {
        resource,
        resourceScopeId: 'leaf-resources',
        active: true,
        expiresAt: null,
      },
    ],
    approval: null,
  }
  const parent: HostToolPolicyScope = {
    ...leaf,
    principal: { ...principal, subjectId: 'parent-subject' },
    scopeId: 'parent',
    owner: { type: 'turn', turn: parentTurn, lineage: { type: 'root' } },
    resourceScopeId: 'parent-resources',
    parentScopeId: null,
    resourceGrants: [
      {
        resource,
        resourceScopeId: 'parent-resources',
        active: true,
        expiresAt: null,
      },
    ],
  }
  const snapshot: HostToolPolicySnapshot = {
    invocationId: intent.invocationId,
    intentRevision: intent.revision,
    policyRevision: 'current-policy-1',
    scopes: source === 'delegation' ? [parent, leaf] : [leaf],
  }
  const readCurrent = mock<Read>(async () => snapshot)
  const now = () => at
  const resolvePolicy = createResolveToolPolicy({ hostEpoch, readCurrent, now })
  return {
    request,
    leaf,
    parent,
    snapshot,
    resolvePolicy,
    readCurrent,
    now,
    stop,
    setTime(value: number) {
      at = value
    },
  }
}

test('按当前调用读取权威版本，产出独立冻结的策略快照', async () => {
  const f = fixture()
  const resolved = await f.resolvePolicy(f.request)
  expect(f.readCurrent).toHaveBeenCalledWith(f.request)
  expect(resolved).toEqual({
    binding: f.request.binding,
    policyRevision: 'current-policy-1',
    limits: { ...f.leaf.limits, resources: [resource] },
    ancestors: [],
    approval: null,
  })
  expect(Object.isFrozen(resolved?.limits.resources[0])).toBe(true)
  expect(resolved?.limits.resources[0]).not.toBe(resource)
  expect(Object.isFrozen(resolved?.binding.origin)).toBe(true)
})

function hostReaderFixture() {
  const f = fixture()
  const scopes = createScopeRegistry(hostEpoch)
  const target = {
    hostEpoch,
    principal,
    execution: turn,
    resourceScopeId: f.leaf.resourceScopeId,
  }
  const facts: ResourceOwnerToolPolicy = {
    binding: f.request.binding,
    policyRevision: f.snapshot.policyRevision,
    limits: f.leaf.limits,
    approval: f.leaf.approval,
    resourceGrants: f.leaf.resourceGrants,
    active: true,
    expiresAt: null,
  }
  const readOwnerPolicy = mock<
    ReadCurrentToolPolicyDependencies['readOwnerPolicy']
  >(async () => facts)
  const readCurrent = createReadCurrentToolPolicy({
    hostEpoch,
    scopes,
    now: f.now,
    readOwnerPolicy,
  })
  return { ...f, scopes, target, facts, readOwnerPolicy, readCurrent }
}

test('Host 查询先核实执行登记、最终绑定及根调用来源，再访问资源 owner', async () => {
  const f = hostReaderFixture()
  expect(await f.readCurrent(f.request)).toBeNull()
  f.scopes.register(f.target)
  expect(
    await f.readCurrent({
      ...f.request,
      binding: { ...f.request.binding, scopeId: 'other' },
    }),
  ).toBeNull()
  expect(await f.readCurrent(fixture('delegation').request)).toBeNull()
  expect(await f.readCurrent(fixture('external-mcp').request)).toBeNull()
  expect(f.readOwnerPolicy).not.toHaveBeenCalled()
  const snapshot = await f.readCurrent(f.request)
  expect(snapshot).toEqual(f.snapshot)
  expect(snapshot?.scopes[0]?.resourceGrants).not.toBe(f.facts.resourceGrants)
})

test.each(['撤销', '同名重注册', '取消', '超期'] as const)(
  '资源查询在途发生%s时丢弃旧读结果',
  async (change) => {
    const f = hostReaderFixture()
    const registration = f.scopes.register(f.target)
    const pending = Promise.withResolvers<ResourceOwnerToolPolicy>()
    f.readOwnerPolicy.mockReturnValueOnce(pending.promise)
    const reading = f.readCurrent(f.request)
    expect(f.readOwnerPolicy).toHaveBeenCalledTimes(1)
    if (change === '撤销' || change === '同名重注册') registration.dispose()
    if (change === '同名重注册') f.scopes.register(f.target)
    if (change === '取消') f.stop.abort()
    if (change === '超期') f.setTime(f.request.intent.deadlineAt)
    pending.resolve(f.facts)
    expect(await reading).toBeNull()
  },
)

test('资源 owner 缺失、故障、返回其他 intent 或跨资源范围时拒绝', async () => {
  const f = hostReaderFixture()
  f.scopes.register(f.target)
  const grant = f.facts.resourceGrants[0]
  if (!grant) throw new Error('测试缺少资源授予')
  f.readOwnerPolicy
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('不可用'))
    .mockResolvedValueOnce({
      ...f.facts,
      binding: { ...f.facts.binding, intentRevision: 'other' },
    })
    .mockResolvedValueOnce({
      ...f.facts,
      resourceGrants: [{ ...grant, resourceScopeId: 'other' }],
    })
  for (let i = 0; i < 4; i++) expect(await f.readCurrent(f.request)).toBeNull()
})

function threadOwnerFixture() {
  const f = hostReaderFixture()
  const owner = createThreadToolPolicyOwner({
    hostEpoch,
    scopes: f.scopes,
    now: f.now,
  })
  const threadResource = {
    namespace: THREAD_RESOURCE_NAMESPACE,
    resourceId: turn.threadId,
  }
  const intent = { ...f.request.intent, resources: [threadResource] }
  const request = {
    ...f.request,
    intent,
    binding: captureToolPolicyBinding(intent),
  }
  const options = {
    scopeId: request.binding.scopeId,
    expiresAt: 150,
    approval: null,
  }
  return { ...f, threadResource, owner, request, options }
}

test('Thread owner 仅授予已登记的执行，撤销和重新授予产生独立版本', async () => {
  const f = threadOwnerFixture()
  expect(() => f.owner.grant(f.target, f.options)).toThrow()
  f.scopes.register(f.target)
  const live = f.scopes.resolve(f.target)
  if (!live) throw new Error('缺少活跃登记')
  expect(await f.owner.readOwnerPolicy(live, f.request)).toBeNull()
  const first = f.owner.grant(f.target, f.options)
  expect(() => f.owner.grant(f.target, f.options)).toThrow()
  expect(await f.owner.readOwnerPolicy(live, f.request)).toMatchObject({
    policyRevision: first.policyRevision,
    resourceGrants: [{ resource: f.threadResource }],
  })
  first.revoke()
  expect(await f.owner.readOwnerPolicy(live, f.request)).toBeNull()
  const next = f.owner.grant(f.target, f.options)
  expect(next.policyRevision).not.toBe(first.policyRevision)
  first.revoke()
  expect(await f.owner.readOwnerPolicy(live, f.request)).toMatchObject({
    policyRevision: next.policyRevision,
  })
})

test('Thread owner 拒绝其他主体、范围、目标、写入和未声明资源', async () => {
  const f = threadOwnerFixture()
  f.scopes.register(f.target)
  f.owner.grant(f.target, f.options)
  const live = f.scopes.resolve(f.target)
  if (!live) throw new Error('缺少活跃登记')
  const { intent } = f.request
  for (const changed of [
    {
      ...intent,
      context: {
        ...intent.context,
        principal: { ...principal, subjectId: 'other' },
      },
    },
    {
      ...intent,
      context: {
        ...intent.context,
        authorization: { ...intent.context.authorization, scopeId: 'other' },
      },
    },
    {
      ...intent,
      resources: [{ ...f.threadResource, resourceId: 'other-thread' }],
    },
    { ...intent, resources: [] },
    {
      ...intent,
      effects: ['write'],
      descriptor: { ...intent.descriptor, effects: ['write'] },
    },
  ] satisfies Request['intent'][]) {
    expect(
      await f.owner.readOwnerPolicy(live, {
        ...f.request,
        intent: changed,
        binding: captureToolPolicyBinding(changed),
      }),
    ).toBeNull()
  }
})

test('Thread 登记撤销后，同名重注册和过期授予均不能恢复权限', async () => {
  const f = threadOwnerFixture()
  const initial = f.scopes.register(f.target)
  f.owner.grant(f.target, f.options)
  const oldLive = f.scopes.resolve(f.target)
  if (!oldLive) throw new Error('缺少活跃登记')
  initial.dispose()
  f.scopes.register(f.target)
  const live = f.scopes.resolve(f.target)
  if (!live) throw new Error('缺少替换登记')
  expect(await f.owner.readOwnerPolicy(oldLive, f.request)).toBeNull()
  expect(await f.owner.readOwnerPolicy(live, f.request)).toBeNull()
  f.owner.grant(f.target, f.options)
  f.setTime(150)
  expect(await f.owner.readOwnerPolicy(live, f.request)).toBeNull()
})

test('伪造范围或旧 Host 的请求在权威读取前拒绝', async () => {
  const f = fixture()
  const { request } = f
  expect(
    await f.resolvePolicy({
      ...request,
      binding: { ...request.binding, scopeId: 'sibling' },
    }),
  ).toBeNull()
  const stale = {
    ...request.intent,
    context: { ...request.intent.context, hostEpoch: 'old-host' },
  }
  expect(
    await f.resolvePolicy({
      ...request,
      intent: stale,
      binding: captureToolPolicyBinding(stale),
    }),
  ).toBeNull()
  expect(f.readCurrent).not.toHaveBeenCalled()
})

test('来自其他调用、旧执行实例、不同主体或资源 owner 的记录都拒绝', async () => {
  const f = fixture()
  f.readCurrent.mockResolvedValueOnce({
    ...f.snapshot,
    intentRevision: 'other-revision',
  })
  expect(await f.resolvePolicy(f.request)).toBeNull()
  f.readCurrent.mockResolvedValueOnce({
    ...f.snapshot,
    invocationId: 'other-call',
  })
  expect(await f.resolvePolicy(f.request)).toBeNull()
  for (const scope of [
    { ...f.leaf, principal: { ...principal, subjectId: 'other' } },
    { ...f.leaf, principal: { ...principal, profileId: 'foreign' } },
    { ...f.leaf, hostEpoch: 'old-host' },
    { ...f.leaf, resourceScopeId: 'foreign-owner' },
    {
      ...f.leaf,
      owner: {
        type: 'turn',
        turn: { ...turn, agentInstanceId: 'stale-instance' },
        lineage: { type: 'root' },
      },
    },
  ] satisfies readonly HostToolPolicyScope[]) {
    f.readCurrent.mockResolvedValueOnce({ ...f.snapshot, scopes: [scope] })
    expect(await f.resolvePolicy(f.request)).toBeNull()
  }
})

test('派发阶段重新读取，返回新版本并阻止已撤销的作用域', async () => {
  const f = fixture()
  const request = { ...f.request, phase: 'dispatch' } as const
  expect((await f.resolvePolicy(f.request))?.policyRevision).toBe(
    'current-policy-1',
  )
  f.readCurrent.mockResolvedValueOnce({
    ...f.snapshot,
    policyRevision: 'current-policy-2',
  })
  expect((await f.resolvePolicy(request))?.policyRevision).toBe(
    'current-policy-2',
  )
  f.readCurrent.mockResolvedValueOnce({
    ...f.snapshot,
    scopes: [{ ...f.leaf, active: false }],
  })
  expect(await f.resolvePolicy(request)).toBeNull()
  expect(f.readCurrent.mock.calls.map(([input]) => input.phase)).toEqual([
    'preparation',
    'dispatch',
    'dispatch',
  ])
})

test('委派匹配父 Turn，保留祖先限制及人审要求的最早期限', async () => {
  const f = fixture('delegation')
  const approval = {
    reason: '当前执行要求确认',
    argumentsSummary: '读取记录',
    resourceScopeSummary: '选中的记录',
    expiresAt: 175,
  }
  const leaf = { ...f.leaf, approval }
  const parent = {
    ...f.parent,
    expiresAt: 150,
    limits: { ...f.parent.limits, readOnly: true },
    approval: {
      ...approval,
      reason: '祖先也要求确认',
      resourceScopeSummary: '父级资源范围',
      expiresAt: 160,
    },
  }
  f.readCurrent.mockResolvedValueOnce({ ...f.snapshot, scopes: [parent, leaf] })
  expect(await f.resolvePolicy(f.request)).toMatchObject({
    ancestors: [{ readOnly: true, resources: [resource] }],
    approval: {
      reason: '当前执行要求确认；祖先也要求确认',
      argumentsSummary: '读取记录',
      resourceScopeSummary: '选中的记录；父级资源范围',
      expiresAt: 150,
    },
  })
})

test('缺少父范围、父范围失效、跨 Profile、错配父工具绑定或祖先循环时拒绝', async () => {
  const f = fixture('delegation')
  const cycle = {
    ...f.parent,
    parentScopeId: f.leaf.scopeId,
    owner: {
      type: 'turn',
      turn: parentTurn,
      lineage: {
        ...lineage,
        parentThreadId: turn.threadId,
        parentTurnId: turn.turnId,
      },
    },
  } satisfies HostToolPolicyScope
  for (const scopes of [
    [f.leaf],
    [f.leaf, { ...f.parent, active: false }],
    [
      f.leaf,
      { ...f.parent, principal: { ...principal, profileId: 'foreign' } },
    ],
    [
      f.leaf,
      {
        ...f.parent,
        owner: {
          type: 'turn',
          turn: { ...parentTurn, turnId: 'other-turn' },
          lineage: { type: 'root' },
        },
      },
    ],
    [
      {
        ...f.leaf,
        owner: {
          type: 'turn',
          turn,
          lineage: { ...lineage, parentInvocationId: 'other-call' },
        },
      },
      f.parent,
    ],
    [f.leaf, cycle],
  ] satisfies readonly (readonly HostToolPolicyScope[])[]) {
    f.readCurrent.mockResolvedValueOnce({ ...f.snapshot, scopes })
    expect(await f.resolvePolicy(f.request)).toBeNull()
  }
})

test('独立入口绑定客户端和实际审计记录', async () => {
  const f = fixture('external-mcp')
  expect(await f.resolvePolicy(f.request)).toMatchObject({ ancestors: [] })
  const owner = {
    type: 'external-mcp',
    clientId: 'client',
    auditId: 'old-audit',
  } as const
  f.readCurrent.mockResolvedValueOnce({
    ...f.snapshot,
    scopes: [{ ...f.leaf, owner }],
  })
  expect(await f.resolvePolicy(f.request)).toBeNull()
})

test('过期、撤权和相同资源 ID 的不同命名空间均无法让真实 PolicyService 放行', async () => {
  const f = fixture()
  const { intent, signal } = f.request
  const { origin } = intent
  if (origin.source !== 'tool-task') throw new Error('测试需要实际 Turn')
  const unused = async (): Promise<never> => {
    throw new Error('准备评估不读账本且不派发')
  }
  const policy = createPolicyService({
    clock: { now: f.now },
    persistence: { read: unused },
    registry: {
      resolve: () => ({
        descriptor: intent.descriptor,
        execute: unused,
        lifetime: signal,
      }),
    },
    resolvePolicy: f.resolvePolicy,
  })
  const input = {
    source: origin.source,
    intent: { ...intent, origin },
    signal,
    context: {
      ...intent.context,
      execution: origin.turn,
      lineage: origin.lineage,
      signal,
    },
  }
  expect(await policy.evaluate(input)).toMatchObject({ decision: 'allow' })
  const grant = f.leaf.resourceGrants[0]
  if (!grant) throw new Error('缺少测试授权')
  for (const resourceGrants of [
    [{ ...grant, active: false }],
    [{ ...grant, expiresAt: 100 }],
    [{ ...grant, resource: { ...resource, namespace: 'foreign' } }],
  ]) {
    f.readCurrent.mockResolvedValueOnce({
      ...f.snapshot,
      scopes: [{ ...f.leaf, resourceGrants }],
    })
    expect(await policy.evaluate(input)).toMatchObject({
      decision: 'deny',
      error: { code: 'resource-denied' },
    })
  }
  f.readCurrent.mockResolvedValueOnce({
    ...f.snapshot,
    scopes: [
      {
        ...f.leaf,
        resourceGrants: [{ ...grant, resourceScopeId: 'foreign' }],
      },
    ],
  })
  expect(await f.resolvePolicy(f.request)).toBeNull()
})

test.each(['abort', 'deadline', 'scope-expiry'] as const)(
  '等待查询的 %s 阻断晚到快照',
  async (mode) => {
    const f = fixture()
    const answer = Promise.withResolvers<HostToolPolicySnapshot>()
    f.readCurrent.mockImplementationOnce(() => answer.promise)
    const resolving = f.resolvePolicy(f.request)
    if (mode === 'abort') f.stop.abort()
    else f.setTime(mode === 'deadline' ? 180 : 140)
    answer.resolve({
      ...f.snapshot,
      scopes: [{ ...f.leaf, expiresAt: mode === 'scope-expiry' ? 140 : null }],
    })
    expect(await resolving).toBeNull()
    expect(f.readCurrent).toHaveBeenCalledTimes(1)
  },
)

test('缺失策略、查询异常和访问器均拒绝，访问器不会执行', async () => {
  const f = fixture()
  f.readCurrent
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('权威读取失败'))
  expect(await f.resolvePolicy(f.request)).toBeNull()
  expect(await f.resolvePolicy(f.request)).toBeNull()
  const getter = mock(() => 'policy')
  const malformed = Object.defineProperty({ ...f.snapshot }, 'policyRevision', {
    get: getter,
  })
  f.readCurrent.mockResolvedValueOnce(malformed)
  expect(await f.resolvePolicy(f.request)).toBeNull()
  expect(getter).not.toHaveBeenCalled()
})
