import { expect, test } from 'bun:test'
import { isDeepStrictEqual } from 'node:util'
import type { SandboxIntent } from '../src/api'
import { satisfiesIsolation } from '../src/capabilities/resolve'
import { createSandboxService } from '../src/service'

const hostEpoch = 'host'
const principal = { profileId: 'profile', subjectId: 'subject' }
const execution = {
  threadId: 'thread',
  turnId: 'turn',
  agentInstanceId: 'agent',
}
const resourceScopeId = 'execution-scope'
const target = { hostEpoch, principal, execution, resourceScopeId }
const intent: SandboxIntent = {
  context: {
    hostEpoch,
    principal,
    authorization: {
      scopeId: 'authorization',
      policyRevision: 'v1',
      readOnly: true,
    },
    resources: { scopeId: resourceScopeId, workspace: null, references: [] },
    deadlineAt: null,
    budget: {
      accountId: 'budget',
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
  },
  origin: {
    source: 'tool-task',
    turn: execution,
    lineage: { type: 'root' },
    itemId: 'item',
  },
}

function fixture() {
  let live = target
  const service = createSandboxService({
    hostEpoch,
    scopes: {
      resolve: (binding) =>
        isDeepStrictEqual(binding, live) ? live : undefined,
    },
  })
  const caller = new AbortController()
  const grant = new AbortController()
  function acquire(grantSignal = grant.signal) {
    const result = service.acquire(
      intent,
      'trusted-local',
      caller.signal,
      grantSignal,
    )
    if (result.status === 'denied') throw new Error('没有取得预期的本地租约')
    return result.lease
  }
  return {
    service,
    caller,
    grant,
    acquire,
    rebind: () => {
      live = { ...target }
    },
  }
}

test('当前只提供可信本地执行，缺少任一 OS 约束均不能满足 required', () => {
  const { service, caller, grant } = fixture()
  const report = service.capabilities
  expect(report).toEqual({
    trustedLocal: true,
    osIsolation: {
      fileRead: false,
      fileWrite: false,
      network: false,
      process: false,
    },
  })
  expect(
    service.acquire(intent, 'required', caller.signal, grant.signal),
  ).toEqual({ status: 'denied', reason: 'isolation' })
  // 用混合约束验证判定规则，不向生产服务注入虚报的原生后端。
  const required = {
    fileRead: true,
    fileWrite: true,
    network: true,
    process: true,
  }
  for (const capability of Object.keys(required)) {
    expect(
      satisfiesIsolation(
        {
          trustedLocal: true,
          osIsolation: { ...required, [capability]: false },
        },
        'required',
      ),
    ).toBe(false)
  }
})

test('现行授予必须对应原 Host、主体和 Turn 作用域', () => {
  const { service, caller, grant } = fixture()
  for (const context of [
    { ...intent.context, hostEpoch: 'other-host' },
    {
      ...intent.context,
      principal: { ...principal, profileId: 'other-profile' },
    },
    {
      ...intent.context,
      principal: { ...principal, subjectId: 'other-subject' },
    },
    {
      ...intent.context,
      resources: { ...intent.context.resources, scopeId: 'other-scope' },
    },
  ]) {
    expect(
      service.acquire(
        { ...intent, context },
        'trusted-local',
        caller.signal,
        grant.signal,
      ),
    ).toEqual({ status: 'denied', reason: 'authorization' })
  }
  expect(
    service.acquire(
      intent,
      'trusted-local',
      caller.signal,
      AbortSignal.abort(),
    ),
  ).toEqual({ status: 'denied', reason: 'authorization' })
  expect(
    service.acquire(intent, 'trusted-local', AbortSignal.abort(), grant.signal),
  ).toEqual({ status: 'denied', reason: 'cancelled' })
})

test('原授予撤权与同值重授、作用域重登记均保留各自所有权', () => {
  const f = fixture()
  using original = f.acquire()
  f.grant.abort()
  expect(original.signal.aborted).toBe(true)
  expect(original.check()).toBe('authorization')
  const replacement = new AbortController()
  using next = f.acquire(replacement.signal)
  expect(next.check()).toBeNull()
  expect(original.check()).toBe('authorization')
  f.rebind()
  using rebound = f.acquire(replacement.signal)
  expect(next.check()).toBe('authorization')
  expect(rebound.check()).toBeNull()
  original[Symbol.dispose]()
  next[Symbol.dispose]()
  expect(rebound.check()).toBeNull()
})

test('取消和停机通知原租约，共享排空一直等到所有租约释放', async () => {
  const f = fixture()
  using first = f.acquire()
  using second = f.acquire()
  f.caller.abort()
  expect(first.check()).toBe('cancelled')
  expect(first.signal.aborted).toBe(true)
  const otherCaller = new AbortController()
  const result = f.service.acquire(
    intent,
    'trusted-local',
    otherCaller.signal,
    f.grant.signal,
  )
  if (result.status !== 'acquired') throw new Error('预期第二个调用获准')
  using last = result.lease
  const pending = f.service.drain()
  expect(last.signal.aborted).toBe(true)
  expect(last.check()).toBe('cancelled')
  expect(f.service.drain()).toBe(pending)
  expect(
    f.service.acquire(
      intent,
      'trusted-local',
      otherCaller.signal,
      f.grant.signal,
    ),
  ).toEqual({ status: 'denied', reason: 'stopped' })
  first[Symbol.dispose]()
  first[Symbol.dispose]()
  second[Symbol.dispose]()
  let drained = false
  void pending.then(() => {
    drained = true
  })
  await Bun.sleep(0)
  expect(drained).toBe(false)
  last[Symbol.dispose]()
  await pending
  expect(drained).toBe(true)
})
