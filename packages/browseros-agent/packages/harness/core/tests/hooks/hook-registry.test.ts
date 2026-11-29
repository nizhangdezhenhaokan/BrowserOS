import { expect, test } from 'bun:test'
import type {
  ExecutionContext,
  TurnExecutionContext,
} from '@browseros/harness-core-api/execution-context'
import {
  TurnSettledEventSchema,
  TurnStartedEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import facts from '../../../protocol/tests/events/fixtures/lifecycle.json'
import { createHookRegistry } from '../../src/hooks/hook-registry'
import type { HookDefinition, HookDiagnostic } from '../../src/hooks/hook-types'
import { createToolRegistry } from '../../src/tools/tool-registry'

const definition: HookDefinition<'tool/before-execute'> = {
  hookName: 'tool/before-execute',
  handlerId: 'first',
  ownerId: 'owner',
  profileId: 'profile',
  scopeId: 'tools',
  capabilities: [],
  priority: 0,
  timeoutMs: 1000,
}
const descriptor = createToolRegistry().register(
  {
    toolName: 'counter',
    revision: '1',
    namespace: 'test',
    ownerId: 'tool-owner',
    scopeId: 'tools',
    schemaVersion: 1,
    description: '',
    inputSchema: { type: 'integer' },
    outputSchema: { type: 'integer' },
    effects: ['read'],
    requiredCapabilities: ['counter'],
    timeoutMs: 1000,
    concurrencyKey: null,
    idempotency: 'none',
  },
  {
    execute: async () => {
      throw new Error('本测试不派发工具')
    },
  },
).descriptor

function fixture(maxPendingObservers = 2) {
  const diagnostics: HookDiagnostic[] = []
  const registry = createHookRegistry({
    hostEpoch: 'host',
    maxRegistrations: 8,
    maxPendingObservers,
    onDiagnostic: (event) => {
      diagnostics.push(event)
    },
  })
  const signal = new AbortController().signal
  const context: ExecutionContext = {
    hostEpoch: 'host',
    signal,
    principal: { profileId: 'profile', subjectId: 'subject' },
    authorization: { scopeId: 'policy', policyRevision: '1', readOnly: true },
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
    deadlineAt: null,
    resources: { scopeId: 'resources', workspace: null, references: [] },
  }
  return { registry, context, diagnostics }
}

test('Turn 观察共享容量，原任务退出前保留排队的注册和冻结事实', async () => {
  const { registry, context, diagnostics } = fixture(1)
  const started = TurnStartedEventSchema.parse({
    ...facts.turnStarted,
    profileId: definition.profileId,
  })
  const settled = TurnSettledEventSchema.parse({
    ...facts.turnSettled,
    profileId: definition.profileId,
  })
  const live: TurnExecutionContext = {
    ...context,
    lineage: { type: 'root' },
    execution: {
      threadId: started.threadId,
      turnId: started.turnId,
      agentInstanceId: 'instance',
    },
  }
  const base = {
    ...definition,
    hookName: 'turn/started',
    scopeId: 'agent',
  } as const
  const release = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<AbortSignal>()
  const tailCalled = Promise.withResolvers<void>()
  const seen: string[] = []
  registry.register({ ...base, timeoutMs: 20 }, ({ signal }) => {
    entered.resolve(signal)
    return release.promise
  })
  const tail = registry.register(
    { ...base, handlerId: 'tail' },
    ({ event }) => {
      seen.push(event.eventId)
      tailCalled.resolve()
    },
  )
  registry.register({ ...base, hookName: 'turn/settled' }, async () => {
    seen.push('settled')
    throw new Error('测试拒绝正文')
  })
  expect(() =>
    registry.register({ ...base, capabilities: ['tool'] }, () => {}),
  ).toThrow('元数据')
  const snapshot = registry.captureTurn(live.signal)
  snapshot.bind(live, 'agent')
  try {
    expect(() =>
      registry.observeTurn(live, { ...started, turnId: 'other' }),
    ).toThrow('执行')
    registry.observeTurn(live, started)
    started.eventId = '调用方事后修改'
    const signal = await entered.promise
    let tailReleased = false
    const disposing = tail.dispose().then(() => {
      tailReleased = true
    })
    // 第一个观察者已超时，后继已执行；共享槽仍由原 Promise 占用。
    await tailCalled.promise
    expect(signal.aborted).toBe(true)
    registry.observeTurn(live, settled)
    expect(seen).toEqual([facts.turnStarted.eventId])
    expect(diagnostics.map((d) => d.code)).toEqual(['timeout', 'capacity'])
    snapshot.dispose()
    await Bun.sleep(0)
    expect(tailReleased).toBe(false)
    release.resolve()
    await Promise.all([disposing, registry.drain()])
    expect(tailReleased).toBe(true)
    const next = { ...live, signal: new AbortController().signal }
    const nextSnapshot = registry.captureTurn(next.signal)
    nextSnapshot.bind(next, 'agent')
    try {
      registry.observeTurn(next, settled)
      await registry.drain()
      expect(seen).toEqual([facts.turnStarted.eventId, 'settled'])
      expect(diagnostics.at(-1)).toEqual({
        hookName: 'turn/settled',
        handlerId: 'first',
        ownerId: 'owner',
        code: 'failed',
      })
    } finally {
      nextSnapshot.dispose()
    }
  } finally {
    release.resolve()
    snapshot.dispose()
    await registry.drain()
  }
})

test('Hook 固定 priority/handlerId 顺序并隔离 Profile、scope 和能力', async () => {
  const f = fixture()
  const trace: string[] = []
  for (const [handlerId, priority] of [
    ['b', 0],
    ['a', 0],
    ['z', -1],
  ] as const)
    f.registry.register(
      { ...definition, handlerId, priority },
      ({ arguments: value }) => {
        trace.push(handlerId)
        return Number(value) + 1
      },
    )
  for (const extra of [
    { profileId: 'other' },
    { scopeId: 'other' },
    { capabilities: ['missing'] },
  ])
    f.registry.register(
      { ...definition, ...extra, handlerId: JSON.stringify(extra) },
      () => {
        throw new Error('不应跨范围调用')
      },
    )
  const snapshot = f.registry.captureTurn(f.context.signal)
  snapshot.bind(f.context)
  try {
    expect(
      await f.registry
        .beginTool(f.context)
        .transform(descriptor, 1, f.context.signal, 128),
    ).toBe(4)
    expect(trace).toEqual(['z', 'a', 'b'])
    expect(f.diagnostics).toEqual([])
  } finally {
    snapshot.dispose()
    await f.registry.drain()
  }
})

test('旧 Turn 持有原集合，撤销与同名重注册仅影响新 Turn', async () => {
  const f = fixture()
  const old = f.registry.register(
    definition,
    ({ arguments: value }) => Number(value) + 1,
  )
  const snapshot = f.registry.captureTurn(f.context.signal)
  snapshot.bind(f.context)
  let disposed = false
  const disposing = old.dispose().then(() => {
    disposed = true
  })
  f.registry.register(definition, ({ arguments: value }) => Number(value) + 10)
  const next = { ...f.context, signal: new AbortController().signal }
  const newer = f.registry.captureTurn(next.signal)
  newer.bind(next)
  try {
    expect(newer.revision).toBeGreaterThan(snapshot.revision)
    expect(
      await f.registry
        .beginTool(f.context)
        .transform(descriptor, 1, f.context.signal, 128),
    ).toBe(2)
    expect(
      await f.registry
        .beginTool(next)
        .transform(descriptor, 1, next.signal, 128),
    ).toBe(11)
    expect(disposed).toBe(false)
  } finally {
    snapshot.dispose()
    newer.dispose()
    await disposing
  }
  expect(disposed).toBe(true)
  await old.dispose()
})

test('上下文 Hook 绑定已接纳 Agent，捕获冻结的文本贡献并累计容量', async () => {
  const { registry, context, diagnostics } = fixture()
  const live: TurnExecutionContext = {
    ...context,
    execution: {
      threadId: 'thread',
      turnId: 'turn',
      agentInstanceId: 'instance',
    },
    lineage: { type: 'root' },
  }
  const base: HookDefinition<'context/assemble'> = {
    ...definition,
    hookName: 'context/assemble',
    scopeId: 'agent',
  }
  const contribution = {
    revision: 'source-v1',
    digest: 'a'.repeat(64),
    content: [{ type: 'text', text: '事实' }],
  } as const
  registry.register({ ...base, handlerId: 'b' }, () => [contribution])
  registry.register({ ...base, handlerId: 'a' }, () => [contribution])
  registry.register({ ...base, scopeId: 'other' }, () => {
    throw new Error('不得跨 Agent 取值')
  })
  expect(() =>
    registry.register({ ...base, capabilities: ['tools'] }, () => []),
  ).toThrow('元数据')
  const snapshot = registry.captureTurn(live.signal)
  snapshot.bind(live, 'agent')
  try {
    await expect(
      registry.assembleContext(
        {
          ...live,
          execution: {
            ...live.execution,
            agentInstanceId: 'other',
          },
        },
        1,
        live.signal,
        1024,
      ),
    ).rejects.toThrow('快照')
    const result = await registry.assembleContext(live, 1, live.signal, 1024)
    expect(result.map((item) => item.source)).toEqual(
      ['a', 'b'].map((contributorId) => ({
        type: 'runtime-fact',
        contributorId,
        revision: 'source-v1',
        digest: contribution.digest,
      })),
    )
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result[0]?.content[0])).toBe(true)
    const one = Buffer.byteLength(JSON.stringify([contribution]), 'utf8')
    await expect(
      registry.assembleContext(live, 2, live.signal, one),
    ).rejects.toThrow('容量')
    expect(diagnostics).toEqual([
      {
        hookName: 'context/assemble',
        handlerId: 'b',
        ownerId: base.ownerId,
        code: 'capacity',
      },
    ])
  } finally {
    snapshot.dispose()
    await registry.drain()
  }
})

test.each(['timeout', 'cancelled'] as const)(
  '%s 不抛弃原任务，也不继续后续变换',
  async (code) => {
    const f = fixture()
    const entered = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<number>()
    const registration = f.registry.register(
      { ...definition, timeoutMs: code === 'timeout' ? 15 : 1000 },
      ({ signal }) => {
        entered.resolve(signal)
        return release.promise
      },
    )
    let later = false
    f.registry.register(
      { ...definition, handlerId: 'later', priority: 1 },
      () => {
        later = true
        return 0
      },
    )
    const snapshot = f.registry.captureTurn(f.context.signal)
    snapshot.bind(f.context)
    const run = f.registry.beginTool(f.context)
    const cancelled = new AbortController()
    const failed = run
      .transform(descriptor, 1, cancelled.signal, 128)
      .catch((error) => error)
    const signal = await entered.promise
    if (code === 'cancelled') cancelled.abort()
    expect(await failed).toBeInstanceOf(Error)
    expect(signal.aborted).toBe(true)
    expect(later).toBe(false)
    expect(f.diagnostics.map((d) => d.code)).toEqual([code])
    snapshot.dispose()
    let drained = false
    const closing = Promise.all([
      run.finished(),
      f.registry.drain(),
      registration.dispose(),
    ]).then(() => {
      drained = true
    })
    await Bun.sleep(5)
    expect(drained).toBe(false)
    release.resolve(5)
    await closing
    expect(drained).toBe(true)
  },
)

test.each([undefined, { value: () => {} }, 'x'.repeat(129)])(
  '变换非法或超限输出失败且不继续',
  async (output) => {
    const f = fixture()
    f.registry.register(definition, () => output)
    const snapshot = f.registry.captureTurn(f.context.signal)
    snapshot.bind(f.context)
    try {
      await expect(
        f.registry
          .beginTool(f.context)
          .transform(descriptor, 1, f.context.signal, 128),
      ).rejects.toThrow('Hook 变换结果')
      expect(f.diagnostics.map((d) => d.code)).toEqual(['invalid-output'])
    } finally {
      snapshot.dispose()
      await f.registry.drain()
    }
  },
)

test('缺少快照、跨 Host、重复注册和非法期限明确拒绝', async () => {
  const f = fixture()
  expect(() => f.registry.beginTool(f.context)).toThrow('快照')
  f.registry.register(definition, () => 1)
  expect(() => f.registry.register(definition, () => 2)).toThrow('重复')
  expect(() =>
    f.registry.register({ ...definition, timeoutMs: 0 }, () => 2),
  ).toThrow('元数据')
  const snapshot = f.registry.captureTurn(f.context.signal)
  snapshot.bind(f.context)
  expect(() =>
    f.registry.beginTool({
      ...f.context,
      principal: { ...f.context.principal, profileId: 'other' },
    }),
  ).toThrow('快照')
  expect(() => f.registry.captureTurn(f.context.signal)).toThrow('独立')
  expect(() =>
    f.registry.beginTool({ ...f.context, hostEpoch: 'other' }),
  ).toThrow('快照')
  snapshot.dispose()
})
