import { expect, test } from 'bun:test'
import { readCardBytes } from '../src/a2a-client/agent-card'
import {
  discoverExpert,
  type ExpertConfig,
  type ExpertDiscoveryOptions,
} from '../src/a2a-client/discovery'
import { A2ANetworkPolicy } from '../src/a2a-client/network-policy'

const signal = () => AbortSignal.timeout(1000)
const access = {
  principal: { profileId: 'p', subjectId: 's' },
  authorization: { scopeId: 'scope', policyRevision: '1' },
}
const config: ExpertConfig = {
  expertId: 'reports',
  configRevision: 'conf-1',
  cardUrl: 'https://expert.test/card',
  endpoints: ['https://expert.test/approved'],
  authentication: 'bearer',
}
const wire = (url = config.endpoints[0]) => ({
  name: 'Agent',
  description: 'helpful',
  version: '1',
  capabilities: {},
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [],
  supportedInterfaces: [
    { url, protocolVersion: '1.0', protocolBinding: 'HTTP+JSON' },
  ],
})

function options(fetchImpl: typeof fetch): ExpertDiscoveryOptions {
  return {
    network: new A2ANetworkPolicy({
      lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    }),
    fetch: fetchImpl,
    isAllowed: () => true,
    credential: () => ({
      isCurrent: () => true,
      resolve: async () => ({ key: 'fixture', isCurrent: () => true }),
    }),
  }
}

test('发现仅向原 Card 地址发包，接口必须由宿主批准', async () => {
  const requests: string[] = []
  let route = 'https://expert.test/unapproved'
  const discovery = options((async (target, init) => {
    expect(init?.redirect).toBe('error')
    expect(init?.method).toBe('GET')
    expect(new Headers(init?.headers).get('host')).toBe('expert.test')
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer fixture',
    )
    requests.push(String(target))
    return Response.json(wire(route))
  }) as typeof fetch)
  await expect(
    discoverExpert(discovery, access, config, signal()),
  ).rejects.toThrow('已批准的协议接口')
  route = 'https://expert.test/approved'
  expect(
    await discoverExpert(discovery, access, config, signal()),
  ).toMatchObject({
    summary: {
      name: 'Agent',
      protocol: { version: '1.0', binding: 'HTTP+JSON' },
    },
  })
  expect(requests).toEqual(['https://8.8.8.8/card', 'https://8.8.8.8/card'])
})

test('凭据异步解析期间撤销原授予，零发包', async () => {
  let grants = true
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let requests = 0
  const discovery: ExpertDiscoveryOptions = {
    ...options((async () => {
      requests++
      return Response.json(wire())
    }) as unknown as typeof fetch),
    credential: () => ({
      isCurrent: () => grants,
      async resolve() {
        reading.resolve()
        await release.promise
        return { key: 'fixture', isCurrent: () => grants }
      },
    }),
  }
  const pending = discoverExpert(discovery, access, config, signal())
  await reading.promise
  grants = false
  release.resolve()
  await expect(pending).rejects.toThrow('已失效')
  expect(requests).toBe(0)
})

test('超限和取消等待原 Card 读取器退出', async () => {
  await expect(
    readCardBytes(new Response('12345'), 4, signal()),
  ).rejects.toThrow('size limit')
  const hold = Promise.withResolvers<void>()
  const cancelling = Promise.withResolvers<void>()
  const controller = new AbortController()
  let settled = false
  const response = new Response(
    new ReadableStream<Uint8Array>({
      async cancel() {
        cancelling.resolve()
        await hold.promise
      },
    }),
  )
  const read = readCardBytes(response, 40, controller.signal).finally(() => {
    settled = true
  })
  controller.abort()
  await cancelling.promise
  await Bun.sleep(3)
  expect(settled).toBe(false)
  hold.resolve()
  await expect(read).rejects.toMatchObject({ name: 'AbortError' })
  expect(response.body?.locked).toBe(false)
})
