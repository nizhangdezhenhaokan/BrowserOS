import { expect, test } from 'bun:test'
import { createCallerAccess } from '@browseros/harness-core/access/caller-access'
import { createToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { PluginsSnapshotResult } from '@browseros/harness-protocol/app/plugins'
import { createPluginCatalog } from '../src/catalog/plugin-catalog'
import { bindPluginSnapshot } from '../src/factories/plugin-snapshot'

const hostEpoch = 'host'
const access = {
  principal: { profileId: 'a', subjectId: 's' },
  authorization: { scopeId: 'scope', policyRevision: 'policy-1' },
}
const publication = {
  pluginId: 'fixture',
  displayName: '  Bundled   tools  ',
  version: '1',
  apiVersion: 1 as const,
  ownerId: 'owner-private',
}

function fixture() {
  const registry = createToolRegistry()
  const register = (toolName: string, ownerId = publication.ownerId) =>
    registry.register(
      {
        toolName,
        ownerId,
        revision: 'v1',
        scopeId: 'scope-private',
        namespace: 'namespace-private',
        description: 'secret-description',
        effects: ['read'],
        requiredCapabilities: [],
        timeoutMs: 100,
        concurrencyKey: null,
        idempotency: 'none',
        schemaVersion: 1,
        inputSchema: { type: 'integer' },
        outputSchema: { type: 'integer' },
      },
      {
        async execute() {
          throw new Error('只读目录不可执行工具')
        },
      },
    )
  const canReadPlugin = () => true
  const catalog = createPluginCatalog({
    hostEpoch,
    registry,
    canReadPlugin,
    canReadTool: () => true,
  })
  return { register, catalog, registry }
}

test('整批校验保留上一版并从成功发布的输入中复制安全数据', () => {
  const { register, catalog } = fixture()
  const { descriptor } = register('tool-a')
  const foreign = register('tool-b', 'other-owner')
  const input = {
    ...publication,
    tools: [
      { scopeId: descriptor.scopeId, reference: { ...descriptor.reference } },
    ],
  }
  catalog.publish('a', 1, [input])
  const view: PluginsSnapshotResult = {
    catalogRevision: 1,
    plugins: [
      {
        pluginId: 'fixture',
        version: '1',
        apiVersion: 1,
        displayName: 'Bundled tools',
        contributions: [{ kind: 'tool', toolName: 'tool-a', revision: 'v1' }],
      },
    ],
  }
  input.displayName = 'mutated'
  const [first] = input.tools
  if (!first) throw new Error('缺少工具样例')
  first.reference.toolName = 'replaced'
  expect(catalog.read(access)).toEqual(view)
  expect(() =>
    catalog.publish('a', 2, [
      { ...publication, tools: [descriptor] },
      {
        ...publication,
        pluginId: 'invalid',
        tools: [foreign.descriptor],
      },
    ]),
  ).toThrow()
  expect(() =>
    catalog.publish('a', 1, [{ ...publication, tools: [descriptor] }]),
  ).toThrow()
  expect(catalog.read(access)).toEqual(view)
  expect(
    catalog.read({
      ...access,
      principal: { ...access.principal, profileId: 'b' },
    }),
  ).toEqual({ catalogRevision: 0, plugins: [] })
})

test('工具撤销同步轮转目录，旧清理句柄不影响新发布或同名注册', () => {
  const { register, catalog } = fixture()
  const old = register('tool-a')
  const keep = register('tool-b')
  catalog.publish('a', 1, [{ ...publication, tools: [old.descriptor] }])
  catalog.publish('a', 2, [{ ...publication, tools: [keep.descriptor] }])
  catalog.publish('b', 10, [
    { ...publication, tools: [old.descriptor, keep.descriptor] },
  ])
  const other = {
    ...access,
    principal: { ...access.principal, profileId: 'b' },
  }
  old.dispose()
  expect(catalog.read(access).catalogRevision).toBe(2)
  expect(catalog.read(other)).toMatchObject({
    catalogRevision: 11,
    plugins: [{ contributions: [{ toolName: 'tool-b' }] }],
  })
  const replacement = register('tool-a')
  old.dispose()
  expect(catalog.read(other).catalogRevision).toBe(11)
  keep.dispose()
  expect(catalog.read(access)).toEqual({ catalogRevision: 3, plugins: [] })
  expect(catalog.read(other)).toEqual({ catalogRevision: 12, plugins: [] })
  expect(() =>
    catalog.publish('a', 4, [{ ...publication, tools: [old.descriptor] }]),
  ).toThrow()
  catalog.publish('a', 4, [{ ...publication, tools: [replacement.descriptor] }])
  expect(catalog.read(access)).toMatchObject({
    catalogRevision: 4,
    plugins: [{ contributions: [{ toolName: 'tool-a' }] }],
  })
  catalog.stop()
  replacement.dispose()
  expect(() => catalog.publish('a', 6, [])).toThrow()
  expect(catalog.read(access)).toEqual({ catalogRevision: 0, plugins: [] })
})

test('等候 Caller 授权时中断，目录视图不会读取迟到授予', async () => {
  const { register, registry } = fixture()
  let reads = 0
  const catalog = createPluginCatalog({
    hostEpoch,
    registry,
    canReadPlugin: () => {
      reads++
      return true
    },
    canReadTool: () => true,
  })
  const { descriptor } = register('tool-a')
  catalog.publish('a', 1, [{ ...publication, tools: [descriptor] }])
  const held = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const callerAccess = createCallerAccess(hostEpoch, async (_, options) => {
    expect(options?.signal).toBeDefined()
    entered.resolve()
    await held.promise
    return { allowed: true, authorization: access.authorization }
  })
  const read = bindPluginSnapshot(catalog, callerAccess)
  const controller = new AbortController()
  const result = read(
    { type: 'internal', hostEpoch, principal: access.principal },
    {},
    { signal: controller.signal },
  )
  await entered.promise
  controller.abort()
  held.resolve()
  await expect(result).rejects.toThrow()
  expect(reads).toBe(0)
})
