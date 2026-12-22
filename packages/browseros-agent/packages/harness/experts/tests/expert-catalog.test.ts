import { expect, test } from 'bun:test'
import { A2ANetworkPolicy } from '../src/a2a-client/network-policy'
import {
  createExpertCatalog,
  type ExpertAccess,
  type ExpertConfig,
} from '../src/registry/catalog'

const access: ExpertAccess = {
  principal: { profileId: 'profile', subjectId: 'subject' },
  authorization: { scopeId: 'scope', policyRevision: '1' },
}
const expert = (expertId: string): ExpertConfig => ({
  expertId,
  configRevision: 'config-1',
  cardUrl: `https://expert.test/${expertId}`,
  endpoints: ['https://expert.test/tasks'],
  authentication: 'none',
})
const signal = () => AbortSignal.timeout(2000)
function setup(visible: (expertId: string) => boolean = () => true) {
  let invalid = ''
  let name = 'First'
  let paused: (() => Promise<void>) | undefined
  let publishing = true
  let reading = true
  let requests = 0
  const exact = (target: ExpertAccess) =>
    target.principal.profileId === access.principal.profileId &&
    target.principal.subjectId === access.principal.subjectId &&
    target.authorization.scopeId === access.authorization.scopeId &&
    target.authorization.policyRevision === access.authorization.policyRevision
  return {
    catalog: createExpertCatalog({
      hostEpoch: 'fixture',
      canPublish: (target) => publishing && exact(target),
      isAllowed: (target, { expertId }) =>
        reading && exact(target) && visible(expertId),
      discovery: {
        isAllowed: exact,
        network: new A2ANetworkPolicy({
          lookup: async () => [{ address: '8.8.8.8', family: 4 }],
        }),
        fetch: (async (input) => {
          requests++
          await paused?.()
          if (new URL(String(input)).pathname === invalid)
            return Response.json({})
          return Response.json({
            name,
            description: '',
            version: '1',
            capabilities: {},
            supportedInterfaces: [
              {
                url: 'https://expert.test/tasks',
                protocolVersion: '1.0',
                protocolBinding: 'JSONRPC',
              },
            ],
            defaultInputModes: [],
            defaultOutputModes: [],
            skills: [],
          })
        }) as typeof fetch,
      },
    }),
    name(next: string) {
      name = next
    },
    invalid(path: string) {
      invalid = path
    },
    pause(next: () => Promise<void>) {
      paused = next
    },
    denyPublish() {
      publishing = false
    },
    denyRead() {
      reading = false
    },
    requests: () => requests,
  }
}

test('签名目录投影只读当前可见摘要，撤权、换版、撤空和关闭使排队的原响应失效', async () => {
  const { catalog, requests, name, denyRead } = setup()
  const empty = catalog.readDirectory(access)
  expect(empty.catalogRevision).toBe(0)
  expect(empty.experts).toEqual([])
  await catalog.refresh(access, [expert('a')], signal())
  expect(empty.canDeliver()).toBe(false)
  const view = catalog.readDirectory(access)
  expect(view.canDeliver()).toBe(true)
  expect(view.catalogRevision).toBe(1)
  const entry = catalog.capture(access)?.entries[0]
  if (!entry) throw new Error('Missing expert reference')
  expect(view.experts).toEqual([
    {
      ...entry,
      name: 'First',
      description: '',
      skillNames: [],
      streaming: false,
      protocolBinding: 'JSONRPC',
    },
  ])
  expect(
    catalog.readDirectory({
      ...access,
      principal: { ...access.principal, subjectId: 'guest' },
    }).experts,
  ).toEqual([])
  expect(
    catalog.readDirectory({
      ...access,
      principal: { ...access.principal, profileId: 'other' },
    }).catalogRevision,
  ).toBe(0)
  expect(requests()).toBe(1)
  name('Second')
  await catalog.refresh(access, [expert('a')], signal())
  expect(view.canDeliver()).toBe(false)
  const next = catalog.readDirectory(access)
  expect(next.experts[0]?.expertRevision).not.toBe(
    view.experts[0]?.expertRevision,
  )
  denyRead()
  expect(next.canDeliver()).toBe(false)
  expect(catalog.readDirectory(access).experts).toEqual([])
  catalog.withdraw(access, 'a')
  const cleared = catalog.readDirectory(access)
  expect(cleared.catalogRevision).toBe(3)
  expect(cleared.experts).toEqual([])
  expect(requests()).toBe(2)
  catalog.stop()
  expect(cleared.canDeliver()).toBe(false)
  await catalog.drain()
})

test('满目录单项撤权使旧响应失效，重读保留其余专家的顺序和版本', async () => {
  const hidden = new Set<string>()
  const { catalog, requests } = setup((id) => !hidden.has(id))
  const cards = Array.from({ length: 16 }, (_, i) => expert(`expert-${i}`))
  await catalog.refresh(access, cards, signal())
  const original = catalog.readDirectory(access)
  expect(original.experts).toHaveLength(16)
  expect(original.canDeliver()).toBe(true)
  hidden.add('expert-8')
  expect(original.canDeliver()).toBe(false)
  const next = catalog.readDirectory(access)
  expect(next.canDeliver()).toBe(true)
  expect(next.catalogRevision).toBe(original.catalogRevision)
  expect(next.experts).toEqual(original.experts.filter((_, i) => i !== 8))
  expect(requests()).toBe(16)
  catalog.stop()
  await catalog.drain()
})

test('整批发布，重复输入、损坏 Card 及同版本换址均保留上一版', async () => {
  const { catalog, invalid, name, requests } = setup()
  const a = expert('a')
  const b = expert('b')
  await catalog.refresh(access, [a, b], signal())
  const original = catalog.capture(access)
  if (!original) throw new Error('缺少已发布目录')
  expect(original.entries).toHaveLength(2)
  expect(await catalog.refresh(access, [a, b], signal())).toBe(
    original.catalogRevision,
  )
  await expect(catalog.refresh(access, [a, a], signal())).rejects.toThrow(
    '配置无效',
  )
  await expect(
    catalog.refresh(
      access,
      [{ ...a, cardUrl: 'https://expert.test/other' }],
      signal(),
    ),
  ).rejects.toThrow('同版本专家配置冲突')
  expect(requests()).toBe(4)
  invalid('/b')
  name('Changed')
  await expect(catalog.refresh(access, [a, b], signal())).rejects.toThrow(
    '刷新失败',
  )
  expect(catalog.capture(access)).toEqual(original)
  expect(
    catalog.describe(access, original?.entries ?? []).map(({ name }) => name),
  ).toEqual(['First', 'First'])
})

test('主体、范围、策略版本与 Profile 都参与当前目录授权', async () => {
  const f = setup()
  const a = expert('a')
  await f.catalog.refresh(access, [a], signal())
  const original = f.catalog.capture(access)
  expect(original?.entries).toHaveLength(1)
  for (const denied of [
    { ...access, principal: { ...access.principal, profileId: 'elsewhere' } },
    { ...access, principal: { ...access.principal, subjectId: 'other' } },
    { ...access, authorization: { ...access.authorization, scopeId: 'other' } },
    {
      ...access,
      authorization: { ...access.authorization, policyRevision: '2' },
    },
  ]) {
    expect(f.catalog.capture(denied)).toBeUndefined()
    expect(f.catalog.describe(denied, original?.entries ?? [])).toEqual([])
    await expect(f.catalog.refresh(denied, [], signal())).rejects.toThrow(
      '未获授权',
    )
  }
  f.denyRead()
  expect(f.catalog.describe(access, original?.entries ?? [])).toEqual([])
  expect(f.requests()).toBe(1)
})

test('撤下使并发候选失效，重新发布相同 Card 也不会恢复旧引用', async () => {
  const f = setup()
  const a = expert('a')
  await f.catalog.refresh(access, [a], signal())
  const original = f.catalog.capture(access)
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  f.pause(async () => {
    reached.resolve()
    await release.promise
  })
  const refreshing = f.catalog.refresh(access, [a], signal())
  await reached.promise
  await expect(f.catalog.refresh(access, [a], signal())).rejects.toThrow(
    '无法刷新',
  )
  f.catalog.withdraw(access, a.expertId)
  release.resolve()
  await expect(refreshing).rejects.toThrow('刷新失败')
  expect(f.catalog.capture(access)).toBeUndefined()
  await f.catalog.refresh(access, [a], signal())
  expect(f.catalog.capture(access)?.entries[0]?.expertRevision).not.toBe(
    original?.entries[0]?.expertRevision,
  )
  expect(f.catalog.describe(access, original?.entries ?? [])).toEqual([])
})

test('发现已发包，发布权限在等待期间撤回时保留原目录', async () => {
  const f = setup()
  const a = expert('a')
  await f.catalog.refresh(access, [a], signal())
  const original = f.catalog.capture(access)
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  f.pause(async () => {
    reached.resolve()
    await release.promise
  })
  f.name('Later')
  const refreshing = f.catalog.refresh(access, [a], signal())
  await reached.promise
  f.denyPublish()
  release.resolve()
  await expect(refreshing).rejects.toThrow('刷新失败')
  expect(f.catalog.capture(access)).toEqual(original)
})

test('整批校验后才进入注册提交，交接期间不能并发发布，提交前后均重核授权', async () => {
  const f = setup()
  const a = expert('a')
  const b = expert('b')
  await f.catalog.refresh(access, [a], signal())
  const original = f.catalog.capture(access)
  let commits = 0
  const commit = async (check: () => void) => {
    check()
    commits++
    expect(f.catalog.capture(access)).toEqual(original)
    await expect(f.catalog.refresh(access, [a], signal())).rejects.toThrow(
      '无法刷新',
    )
    f.denyPublish()
    expect(check).toThrow()
  }
  f.invalid('/b')
  await expect(
    f.catalog.refresh(access, [a, b], signal(), commit),
  ).rejects.toThrow('刷新失败')
  expect(commits).toBe(0)
  f.invalid('')
  await expect(
    f.catalog.refresh(access, [a, b], signal(), commit),
  ).rejects.toThrow('刷新失败')
  expect(commits).toBe(1)
  expect(f.catalog.capture(access)).toEqual(original)
  expect(f.requests()).toBe(5)
})

test('持久化交接中撤下原条目，迟到回调不能恢复原项或发布未授权候选', async () => {
  const f = setup()
  const a = expert('a')
  await f.catalog.refresh(access, [a], signal())
  const reached = Promise.withResolvers<() => void>()
  const release = Promise.withResolvers<void>()
  const adding = f.catalog.refresh(
    access,
    [a, expert('b')],
    signal(),
    async (check) => {
      reached.resolve(check)
      await release.promise
    },
  )
  const current = await reached.promise
  try {
    current()
    f.catalog.withdraw(access, a.expertId)
    expect(current).toThrow()
  } finally {
    release.resolve()
  }
  await expect(adding).rejects.toThrow('刷新失败')
  await f.catalog.drain()
  expect(f.catalog.capture(access)).toBeUndefined()
})
