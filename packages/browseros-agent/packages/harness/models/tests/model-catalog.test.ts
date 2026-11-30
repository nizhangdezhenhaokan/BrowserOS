import { expect, test } from 'bun:test'
import { MAX_CATALOG_MODELS } from '@browseros/harness-protocol/app/model'
import { createModelCatalog } from '../src/catalog/registry'

const own = { profileId: 'p', subjectId: 's' }
const model = { providerId: 'deepseek', providerRevision: '1', modelId: 'test' }
function fixture() {
  let active = true
  const registry = createModelCatalog({
    hostEpoch: 'host',
    isAllowed: ({ subjectId }) => active && subjectId === own.subjectId,
    resolveCredential: async () => {
      throw new Error('目录读取不能取凭据')
    },
  })
  const entry = {
    modelId: 'test',
    displayName: 'Test',
    contextWindowTokens: 2000,
    maxOutputTokens: 128,
  }
  const provider = {
    providerId: 'deepseek',
    providerRevision: '1',
    adapterRevision: '1',
    baseURL: 'http://127.0.0.1:7899/private',
    maxRequestBytes: 1024,
    maxStreamBytes: 1024,
    maxParts: 8,
    idleTimeoutMs: 1000,
    models: [entry],
  }
  registry.publish('p', 1, [provider], model)
  return {
    registry,
    entry,
    provider,
    revoke: () => {
      active = false
    },
  }
}

test('发布捕获元数据和选择，公开读取只返回独立副本', () => {
  const { registry, entry } = fixture()
  const original = registry.list(own)
  const copy = registry.list(own)
  entry.displayName = 'changed'
  const item = copy.models[0]
  if (!item) throw new Error('缺少已发布模型')
  item.capabilities.contextWindowTokens = 1
  expect(registry.list(own)).toEqual(original)
  expect(Object.isFrozen(registry.select(own))).toBe(true)
  expect(registry.list({ ...own, profileId: 'missing' })).toEqual({
    catalogRevision: 0,
    models: [],
  })
  expect(registry.list({ ...own, subjectId: 'guest' }).models).toEqual([])
})

test('有效首项之后的非法项、重复身份或容量错误保留旧目录', () => {
  const { registry, provider, entry } = fixture()
  const saved = registry.list(own)
  const service = registry.serviceFor(own, model)
  const second = { ...provider, providerRevision: '2' }
  for (const invalid of [
    [second, second],
    [second, { ...provider, models: [entry, entry] }],
    [second, { ...provider, models: [{ ...entry, maxOutputTokens: 0 }] }],
    [second, { ...provider, models: [{ ...entry, modelId: '' }] }],
    [second, { ...provider, models: [{ ...entry, displayName: ' ' }] }],
    [
      second,
      { ...provider, providerRevision: '3', baseURL: 'http://example.invalid' },
    ],
    [
      {
        ...second,
        models: Array.from({ length: MAX_CATALOG_MODELS + 1 }, (_, i) => ({
          ...entry,
          modelId: String(i),
        })),
      },
    ],
  ]) {
    expect(() => registry.publish('p', 2, invalid, null)).toThrow()
    expect(registry.list(own)).toEqual(saved)
    expect(registry.serviceFor(own, model)).toBe(service)
  }
  expect(() => registry.publish('p', 2, [second], model)).toThrow()
  expect(registry.select(own)).toEqual(model)
})

test('目录同版本重放幂等，Provider 版本撤下后也不能换内容', () => {
  const { registry, provider } = fixture()
  const service = registry.serviceFor(own, model)
  registry.publish('p', 1, [structuredClone(provider)], { ...model })
  expect(registry.serviceFor(own, model)).toBe(service)
  expect(() => registry.publish('p', 1, [provider], null)).toThrow()
  expect(() => registry.publish('p', 1, [], null)).toThrow()
  registry.publish('p', 2, [], null)
  expect(() => registry.publish('p', 1, [provider], model)).toThrow()
  expect(() =>
    registry.publish(
      'p',
      3,
      [{ ...provider, baseURL: 'http://localhost:1234' }],
      model,
    ),
  ).toThrow()
  expect(registry.list(own)).toEqual({ catalogRevision: 2, models: [] })
  registry.publish('p', 3, [provider], model)
  expect(registry.serviceFor(own, model)).not.toBe(service)
})

test('留用旧版本时路由不变，当前策略同时约束发现、选择和精确路由', () => {
  const { registry, provider, revoke } = fixture()
  const service = registry.serviceFor(own, model)
  const next = { ...model, providerRevision: '2' }
  registry.publish(
    'p',
    2,
    [provider, { ...provider, providerRevision: '2' }],
    next,
  )
  expect(registry.select(own)).toEqual(next)
  expect(registry.serviceFor(own, model)).toBe(service)
  expect(
    registry.serviceFor(own, { ...model, providerRevision: 'missing' }),
  ).toBeUndefined()
  revoke()
  expect(registry.list(own)).toEqual({ catalogRevision: 2, models: [] })
  expect(registry.select(own)).toBeUndefined()
  expect(registry.serviceFor(own, model)).toBeUndefined()
})

test('Profile 数量和历史容量到界后仍可撤权和使用原目录', () => {
  const { registry, provider, entry } = fixture()
  // 每个 Provider 版本登记完整的 128 个不同模型。
  const models = Array.from({ length: MAX_CATALOG_MODELS }, (_, i) => ({
    ...entry,
    modelId: String(i),
  }))
  for (let revision = 2; revision <= 8; revision++)
    registry.publish(
      'p',
      revision,
      [{ ...provider, providerRevision: String(revision), models }],
      null,
    )
  const full = { ...provider, providerRevision: '9', models: models.slice(1) }
  registry.publish('p', 9, [full], null)
  expect(() =>
    registry.publish('p', 10, [{ ...provider, providerRevision: '10' }], null),
  ).toThrow('历史模型版本已满')
  expect(registry.list(own).catalogRevision).toBe(9)
  registry.publish('p', 10, [], null)
  for (let i = 1; i < 128; i++) registry.publish(String(i), 1, [], null)
  expect(() => registry.publish('over-limit', 1, [], null)).toThrow()
  expect(registry.list(own)).toEqual({ catalogRevision: 10, models: [] })
})
