import { expect, test } from 'bun:test'
import {
  createScopeRegistry,
  type TurnScopeBinding,
} from '@browseros/harness-core/scopes/scope-registry'

function binding() {
  return {
    hostEpoch: 'host',
    principal: { profileId: 'profile', subjectId: 'subject' },
    execution: { threadId: 'thread', turnId: 'turn', agentInstanceId: 'agent' },
    resourceScopeId: 'resource-scope',
  } satisfies TurnScopeBinding
}

test('登记时独立捕获执行身份，查询返回冻结的原绑定', () => {
  const registry = createScopeRegistry('host')
  const original = binding()
  expect(registry.resolve(original)).toBeUndefined()
  registry.register(original)
  original.principal.subjectId = 'changed'
  original.execution.turnId = 'changed'
  original.resourceScopeId = 'changed'
  const live = registry.resolve(binding())
  expect(live).toEqual(binding())
  expect(Object.isFrozen(live)).toBe(true)
  expect(Object.isFrozen(live?.execution)).toBe(true)
  expect(Object.isFrozen(live?.principal)).toBe(true)
  expect(registry.resolve(original)).toBeUndefined()
})

test('同 Profile 的活跃 scope 拒绝重复与抢占，重注册后旧撤销句柄无效', () => {
  const registry = createScopeRegistry('host')
  const first = binding()
  const next = binding()
  next.execution.agentInstanceId = 'next'
  const handle = registry.register(first)
  expect(() => registry.register(first)).toThrow()
  expect(() => registry.register(next)).toThrow()
  expect(registry.resolve(first)).toEqual(first)
  handle.dispose()
  expect(registry.resolve(first)).toBeUndefined()
  const replacement = registry.register(next)
  handle.dispose()
  expect(registry.resolve(first)).toBeUndefined()
  expect(registry.resolve(next)).toEqual(next)
  replacement.dispose()
  expect(registry.resolve(next)).toBeUndefined()
})

test('查询核对 Host、主体、作用域与全部执行身份', () => {
  const registry = createScopeRegistry('host')
  const original = binding()
  registry.register(original)
  const foreign = { ...original, hostEpoch: 'other' }
  expect(() => registry.register(foreign)).toThrow()
  const { principal, execution } = original
  for (const query of [
    foreign,
    { ...original, principal: { ...principal, subjectId: 'other' } },
    { ...original, principal: { ...principal, profileId: 'other' } },
    { ...original, resourceScopeId: 'other' },
    { ...original, execution: { ...execution, threadId: 'other' } },
    { ...original, execution: { ...execution, turnId: 'other' } },
    { ...original, execution: { ...execution, agentInstanceId: 'other' } },
  ])
    expect(registry.resolve(query)).toBeUndefined()
})

test('跨 Profile 可复用 scope 名称，特殊字符与独立 Host 实例互不影响', () => {
  const registry = createScopeRegistry('host')
  const separate = createScopeRegistry('host')
  const a = binding(),
    b = binding(),
    c = binding()
  a.principal.profileId = 'p:x'
  a.resourceScopeId = 'y'
  b.principal.profileId = 'p'
  b.resourceScopeId = 'x:y'
  c.resourceScopeId = a.resourceScopeId
  const handle = registry.register(a)
  registry.register(b)
  registry.register(c)
  expect(separate.resolve(a)).toBeUndefined()
  handle.dispose()
  expect(registry.resolve(b)).toEqual(b)
  expect(registry.resolve(c)).toEqual(c)
})

test('无效身份、额外字段及 getter 无法污染已有登记', () => {
  expect(() => createScopeRegistry('')).toThrow()
  const registry = createScopeRegistry('host')
  const original = binding()
  registry.register(original)
  let reads = 0
  const invalid = Object.defineProperty(binding(), 'principal', {
    get() {
      reads++
      return original.principal
    },
  })
  for (const query of [
    invalid,
    { ...original, resourceScopeId: '' },
    { ...original, principal: { ...original.principal, subjectId: '' } },
    { ...original, grant: true },
  ]) {
    expect(() => registry.register(query)).toThrow()
    expect(() => registry.resolve(query)).toThrow()
  }
  expect(reads).toBe(0)
  expect(registry.resolve(original)).toEqual(original)
})
