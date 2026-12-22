import { expect, mock, spyOn, test } from 'bun:test'
import assert from 'node:assert/strict'
import { A2ANetworkPolicy } from '@browseros/harness-experts/a2a-client/network-policy'
import {
  createNativeAgentList,
  createNativeAgentWatch,
} from '../../src/harness/native-agent-list'
import {
  createNativeExpertRefresh,
  refreshAuthorization,
} from '../../src/harness/native-expert-refresh'
import { runNativeHost } from '../../src/harness/native-host'
import { createNativeProductOptions } from '../../src/harness/native-product-bootstrap'
import { readNativeProductExpertOptions } from '../../src/harness/native-product-expert-config'
import { directoryAuthorization } from '../../src/harness/native-product-experts'

const principal = { profileId: 'profile', subjectId: 'subject' }
const endpoint = 'https://expert.test/tasks'
const launch = {
  database: ':memory:',
  extensionId: 'a'.repeat(32),
  identity: {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding: principal,
  },
}
const entry = {
  expertId: 'reports',
  configRevision: 'v1',
  cardUrl: 'https://expert.test/card',
  endpoints: [endpoint],
  authentication: 'bearer',
  credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_REPORTS',
}
const second = {
  ...entry,
  expertId: 'public',
  cardUrl: 'https://expert.test/public',
  authentication: 'none',
  credentialRef: undefined,
}
function card(name: string, url = endpoint) {
  return Response.json({
    name,
    description: 'Reports',
    version: '1',
    capabilities: { streaming: true },
    supportedInterfaces: [
      { url, protocolVersion: '1.0', protocolBinding: 'JSONRPC' },
    ],
    defaultInputModes: [],
    defaultOutputModes: [],
    skills: [],
    securitySchemes: { auth: { description: 'internal' } },
  })
}

async function setup(
  respond: (path: string) => Response | Promise<Response>,
  allowPrivate = true,
) {
  const config = await readNativeProductExpertOptions(
    {
      HARNESS_NATIVE_EXPERTS: '1',
      HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
        profileBinding: principal,
        experts: [entry, second],
      }),
      HARNESS_NATIVE_EXPERT_TOKEN_REPORTS: 'only-card',
    },
    principal,
  )
  assert(config)
  const events: string[] = []
  const requests: Array<{
    url: string
    host: string | null
    auth: string | null
    redirect?: string | undefined
  }> = []
  const options = {
    ...config,
    network: new A2ANetworkPolicy({
      allowedPrivateHosts: allowPrivate ? ['expert.test'] : [],
      async lookup() {
        events.push('dns')
        return [{ address: '127.0.0.1', family: 4 }]
      },
    }),
    credentialSource: ((ref, signal) => {
      events.push('resolve')
      return config.credentialSource(ref, signal)
    }) satisfies typeof config.credentialSource,
    fetch: (async (input, init) => {
      events.push('fetch')
      const headers = new Headers(init?.headers)
      const url = new URL(String(input))
      requests.push({
        url: url.href,
        host: headers.get('Host'),
        auth: headers.get('Authorization'),
        redirect: init?.redirect,
      })
      return respond(url.pathname)
    }) as typeof fetch,
  }
  const product = createNativeProductOptions(launch, undefined, options)
  const { expertDiscovery: discovery, bootstrap } = product
  assert(discovery)
  const caller = {
    type: 'connection',
    hostEpoch: bootstrap.hostEpoch,
    session: { ...principal, connectionId: 'connection' },
  } as const
  const list = createNativeAgentList(bootstrap, principal, {
    workspace: true,
    orchestrator: false,
  })
  const read = async () => {
    const result = await list(caller, {}, {})
    assert(result.ok)
    return result.value
  }
  return { discovery, events, requests, read, options, bootstrap, caller }
}

test('启动仅发现一次，完整候选同时可见，后续读取不持有发现凭据或触发网络请求', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const { discovery, events, requests, read, bootstrap, caller } = await setup(
    async (path) => {
      if (path === '/public') {
        entered.resolve()
        await release.promise
      }
      return card(path)
    },
  )
  const signal = new AbortController()
  try {
    const watch = createNativeAgentWatch(
      bootstrap,
      principal,
      discovery.observe,
    )
    const changed = mock(() => {})
    expect(await watch(caller, {}, changed, {})).toMatchObject({
      ok: false,
      error: { data: { code: 'PERMISSION_DENIED' } },
    })
    const before = await read()
    expect(before.data.experts).toEqual([])
    expect(events).toEqual([])
    discovery.start(signal.signal)
    discovery.start(new AbortController().signal)
    await entered.promise
    const removed = await watch(caller, {}, changed, {})
    assert(removed.ok && removed.value.unsubscribe)
    removed.value.unsubscribe()
    const waiting = await watch(
      caller,
      {},
      () => {
        throw new Error('bad listener')
      },
      {},
    )
    assert(waiting.ok && waiting.value.unsubscribe)
    const active = await watch(caller, {}, changed, {})
    assert(active.ok && active.value.unsubscribe)
    expect(active.value.data).toEqual({
      status: 'discovering',
      catalogRevision: 0,
    })
    expect(changed).not.toHaveBeenCalled()
    expect((await read()).data).toEqual({
      builtins: ['native-workspace-read'],
      catalogRevision: 0,
      experts: [],
    })
    release.resolve()
    await discovery.experts.drain()
    expect(before.canDeliver()).toBe(false)
    const result = await read()
    const finished = {
      status: 'ready',
      catalogRevision: result.data.catalogRevision,
    }
    expect<unknown>(changed.mock.calls).toEqual([[finished]])
    expect(await watch(caller, {}, changed, {})).toMatchObject({
      ok: true,
      value: { data: finished },
    })
    active.value.unsubscribe()
    waiting.value.unsubscribe()
    expect(result.data.catalogRevision).toBe(1)
    expect(result.data.experts.map(({ expertId }) => expertId)).toEqual([
      'reports',
      'public',
    ])
    for (const hidden of [
      'expert.test',
      'only-card',
      'internal',
      entry.credentialRef,
    ])
      expect(JSON.stringify(result.data)).not.toContain(hidden)
    discovery.start(signal.signal)
    expect((await read()).data).toEqual(result.data)
    expect(events).toEqual([
      'dns',
      'resolve',
      'fetch',
      'dns',
      'dns',
      'fetch',
      'dns',
    ])
    expect(requests).toEqual([
      {
        url: 'https://127.0.0.1/card',
        host: 'expert.test',
        auth: 'Bearer only-card',
        redirect: 'error',
      },
      {
        url: 'https://127.0.0.1/public',
        host: 'expert.test',
        auth: null,
        redirect: 'error',
      },
    ])
    const scope = await bootstrap.core.callerAccess.resolve(caller, {
      method: 'thread/list',
      params: {},
    })
    assert(scope.ok)
    for (const authorization of [
      scope.value.scope.authorization,
      { ...directoryAuthorization, policyRevision: 'other' },
      { ...directoryAuthorization, scopeId: 'native-expert-discovery' },
    ]) {
      expect(
        discovery.experts.readDirectory({ principal, authorization }).experts,
      ).toEqual([])
      expect(
        discovery.observe({ principal, authorization }, changed),
      ).toBeNull()
    }
    expect(bootstrap.expertTasks).toBeUndefined()
    expect(result.canDeliver()).toBe(true)
    signal.abort()
    expect(await watch(caller, {}, changed, {})).toMatchObject({ ok: false })
    expect(result.canDeliver()).toBe(false)
    expect((await read()).data.experts).toEqual([])
  } finally {
    release.resolve()
    discovery.experts.stop()
    await discovery.experts.drain()
  }
})

test('重新发现要求本代主体和独立授权，拒绝时不进行 DNS、取密或网络访问', async () => {
  const { discovery, caller, bootstrap, events } = await setup(() =>
    card('old'),
  )
  const control = createNativeExpertRefresh(bootstrap, principal, discovery)
  const lifetime = new AbortController()
  try {
    const request = { afterDiscoveryId: crypto.randomUUID() }
    expect(await control.refreshAgents(caller, request, {})).toMatchObject({
      ok: false,
    })
    expect(events).toEqual([])
    discovery.start(lifetime.signal)
    await discovery.experts.drain()
    const current = await control.watchDiscovery(caller, {}, () => {}, {})
    assert(current.ok)
    request.afterDiscoveryId = current.value.data.discoveryId
    events.length = 0
    for (const override of [
      { hostEpoch: 'other' },
      { session: { ...caller.session, profileId: 'foreign' } },
      { session: { ...caller.session, subjectId: 'another' } },
    ]) {
      const source = { ...caller, ...override }
      expect(await control.refreshAgents(source, request, {})).toMatchObject({
        ok: false,
      })
      expect(
        await control.watchDiscovery(source, {}, () => {}, {}),
      ).toMatchObject({ ok: false })
    }
    for (const [read, write] of [
      [directoryAuthorization, directoryAuthorization],
      [
        directoryAuthorization,
        { ...refreshAuthorization, policyRevision: 'old' },
      ],
      [
        { ...directoryAuthorization, policyRevision: 'old' },
        refreshAuthorization,
      ],
      [refreshAuthorization, refreshAuthorization],
    ] as const) {
      expect(
        discovery.refresh(
          {
            read: { principal, authorization: read },
            write: { principal, authorization: write },
          },
          request.afterDiscoveryId,
        ),
      ).toMatchObject({ ok: false })
    }
    expect(
      discovery.observeBatch(
        { principal, authorization: refreshAuthorization },
        () => {},
      ),
    ).toBeNull()
    await expect(
      control.refreshAgents(caller, request, { signal: AbortSignal.abort() }),
    ).rejects.toThrow()
    lifetime.abort()
    expect(await control.refreshAgents(caller, request, {})).toMatchObject({
      ok: false,
    })
    expect(events).toEqual([])
  } finally {
    lifetime.abort()
    discovery.experts.stop()
    await discovery.experts.drain()
  }
})

test('末项失败保留全部原条目，下一批只轮换变化项，重复前驱与迟到回执均不再发包', async () => {
  let version = 'old'
  let invalid = false
  const { discovery, caller, bootstrap, requests, read } = await setup(
    (path) =>
      path === '/card'
        ? card(version)
        : invalid
          ? Response.json({})
          : card('stable'),
  )
  const lifetime = new AbortController()
  const { refreshAgents, watchDiscovery } = createNativeExpertRefresh(
    bootstrap,
    principal,
    discovery,
  )
  const run = (afterDiscoveryId: string) =>
    refreshAgents(caller, { afterDiscoveryId }, {})
  const current = async () => {
    const result = await watchDiscovery(caller, {}, () => {}, {})
    assert(result.ok)
    result.value.unsubscribe?.()
    return result.value.data
  }
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    discovery.start(lifetime.signal)
    await discovery.experts.drain()
    const first = await current()
    const original = await read()
    expect(first).toMatchObject({
      previousDiscoveryId: null,
      status: 'ready',
      catalogRevision: 1,
    })
    version = 'second'
    invalid = true
    const failed = await run(first.discoveryId)
    assert(failed.ok)
    await discovery.experts.drain()
    expect(await current()).toEqual({
      ...failed.value,
      status: 'failed',
      catalogRevision: 1,
    })
    expect(await run(first.discoveryId)).toEqual(failed)
    expect(requests).toHaveLength(4)
    expect((await read()).data).toEqual(original.data)
    expect(original.canDeliver()).toBe(true)
    expect(
      discovery.observe(
        { principal, authorization: directoryAuthorization },
        () => {},
      ),
    ).toEqual({
      data: { status: 'ready', catalogRevision: 1 },
    })
    invalid = false
    const next = await run(failed.value.discoveryId)
    assert(next.ok)
    await discovery.experts.drain()
    expect(await current()).toEqual({
      ...next.value,
      status: 'ready',
      catalogRevision: 2,
    })
    const updated = await read()
    expect(updated.data.experts[0]?.name).toBe('second')
    expect(updated.data.experts[0]?.expertRevision).not.toBe(
      original.data.experts[0]?.expertRevision,
    )
    expect(updated.data.experts[1]).toEqual(original.data.experts[1])
    expect(original.canDeliver()).toBe(false)
    expect(await run(first.discoveryId)).toMatchObject({
      ok: false,
      error: { data: { code: 'STALE_RESOURCE' } },
    })
    expect(requests).toHaveLength(6)
    expect(requests.map((r) => r.auth)).toEqual(
      Array(3).fill(['Bearer only-card', null]).flat(),
    )
    expect(warn.mock.calls).toEqual([['Native Host 专家目录发现失败']])
  } finally {
    warn.mockRestore()
    lifetime.abort()
    discovery.experts.stop()
    await discovery.experts.drain()
  }
})

test('其他启动身份不能复用已解析的配置', async () => {
  const { discovery, options } = await setup(() => card('unused'))
  try {
    expect(() =>
      createNativeProductOptions(
        {
          ...launch,
          identity: {
            ...launch.identity,
            profileBinding: { ...principal, subjectId: 'other' },
          },
        },
        undefined,
        options,
      ),
    ).toThrow('专家配置与启动主体不匹配')
  } finally {
    discovery.experts.stop()
  }
})

test('本代 Boot 拒绝同主体旧目录或其他启动主体，拒绝发生在打开存储之前', async () => {
  const previous = await setup(() => card('old'))
  const current = await setup(() => card('current'))
  try {
    expect(previous.bootstrap.hostEpoch).not.toBe(current.bootstrap.hostEpoch)
    for (const expertDiscovery of [
      previous.discovery,
      {
        ...current.discovery,
        principal: { ...principal, profileId: 'other' },
      },
    ]) {
      await expect(
        runNativeHost({
          identity: launch.identity,
          bootstrap: current.bootstrap,
          expertDiscovery,
          async createHost() {
            throw new Error('不应进入 Boot')
          },
        }),
      ).rejects.toThrow('专家目录与启动 Host 不匹配')
    }
    expect(previous.events).toEqual([])
    expect(current.events).toEqual([])
  } finally {
    previous.discovery.experts.stop()
    current.discovery.experts.stop()
  }
})

test.each(['private', 'invalid', 'route', 'throw'])(
  '发现失败 %s 保留内置入口，零部分发布且不会自动重试',
  async (reason) => {
    const { discovery, events, requests, read } = await setup((path) => {
      if (path === '/card') return card('first')
      if (reason === 'throw') throw new Error('secret remote response')
      return reason === 'route'
        ? card('second', 'https://unapproved.test/tasks')
        : Response.json({ name: 'invalid' })
    }, reason !== 'private')
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      discovery.start(new AbortController().signal)
      await discovery.experts.drain()
      discovery.start(new AbortController().signal)
      await discovery.experts.drain()
      expect((await read()).data).toEqual({
        builtins: ['native-workspace-read'],
        catalogRevision: 0,
        experts: [],
      })
      expect(warn.mock.calls).toEqual([['Native Host 专家目录发现失败']])
      expect(
        discovery.observe(
          { principal, authorization: directoryAuthorization },
          () => {},
        ),
      ).toEqual({
        data: { status: 'failed', catalogRevision: 0 },
      })
      expect(requests).toHaveLength(reason === 'private' ? 0 : 2)
      if (reason === 'private') expect(events).toEqual(['dns'])
    } finally {
      warn.mockRestore()
      discovery.experts.stop()
    }
  },
)

test('管道先关闭则不启动，关闭时迟到的 Card 不得发布或继续发现', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<Response>()
  const { discovery, requests, read } = await setup(() => {
    entered.resolve()
    return release.promise
  })
  const lifetime = new AbortController()
  try {
    discovery.start(AbortSignal.abort())
    expect(requests).toEqual([])
    discovery.start(lifetime.signal)
    await entered.promise
    const changed = mock(() => {})
    const watching = discovery.observe(
      { principal, authorization: directoryAuthorization },
      changed,
    )
    assert(watching?.unsubscribe)
    lifetime.abort()
    discovery.experts.stop()
    let drained = false
    const draining = discovery.experts.drain().then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)
    release.resolve(card('late'))
    await draining
    expect(changed).not.toHaveBeenCalled()
    watching.unsubscribe()
    expect(requests).toHaveLength(1)
    expect((await read()).data.experts).toEqual([])
  } finally {
    release.resolve(card('late'))
    discovery.experts.stop()
    await discovery.experts.drain()
  }
})
