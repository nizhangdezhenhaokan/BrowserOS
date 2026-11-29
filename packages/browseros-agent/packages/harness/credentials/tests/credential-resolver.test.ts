import { expect, test } from 'bun:test'
import { credentialRef } from '../src/api'
import { createLaunchEnvCredentialSource } from '../src/launch-env'
import { createCredentialResolver } from '../src/service'

const ref = credentialRef('TEST_PROVIDER_KEY')
const secret = 'synthetic-credential'
const material = { key: secret, revision: 'source-1' }
const scope = {
  principal: { profileId: 'profile', subjectId: 'subject' },
  authorization: { scopeId: 'scope', policyRevision: '1', readOnly: true },
}
const model = {
  providerId: 'provider',
  providerRevision: '1',
  modelId: 'model',
}
const purpose = 'model-request'
const audience = { ...scope, model, purpose }
const context = {
  ...scope,
  hostEpoch: 'host',
  signal: new AbortController().signal,
}

test('只有精确 Host、Profile、主体、用途及 Provider 版本可以读取来源', async () => {
  const queries: string[] = []
  const credentials = createCredentialResolver('host', async (reference) => {
    queries.push(reference)
    return material
  })
  credentials.grant(audience, ref)
  for (const invalid of [
    { ...context, hostEpoch: 'other' },
    { ...context, principal: { ...scope.principal, profileId: 'other' } },
    { ...context, principal: { ...scope.principal, subjectId: 'other' } },
    { ...context, authorization: { ...scope.authorization, scopeId: 'other' } },
    {
      ...context,
      authorization: { ...scope.authorization, policyRevision: '2' },
    },
  ]) {
    expect(
      await credentials.resolve(invalid, model, purpose, context.signal),
    ).toBeNull()
  }
  for (const other of [
    { ...model, providerId: 'other' },
    { ...model, providerRevision: '2' },
    { ...model, modelId: 'other' },
  ]) {
    expect(
      await credentials.resolve(context, other, purpose, context.signal),
    ).toBeNull()
  }
  expect(
    await credentials.resolve(context, model, 'mcp', context.signal),
  ).toBeNull()
  expect(queries).toEqual([])
  expect(
    await credentials.resolve(context, model, purpose, context.signal),
  ).toMatchObject({ key: secret })
  expect(queries).toEqual([ref])
})

test('同值重授分配新版本，旧授权和正在读取的结果均失效', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  const credentials = createCredentialResolver('host', async () => {
    if (++calls === 2) {
      entered.resolve()
      await release.promise
    }
    return material
  })
  const original = credentials.grant(audience, ref)
  expect(() => credentials.grant(audience, ref)).toThrow('已登记')
  const first = await credentials.resolve(
    context,
    model,
    purpose,
    context.signal,
  )
  expect(first?.isCurrent()).toBe(true)
  const pending = credentials.resolve(context, model, purpose, context.signal)
  await entered.promise
  original.revoke()
  credentials.grant(audience, ref)
  original.revoke()
  release.resolve()
  expect(await pending).toBeNull()
  const replaced = await credentials.resolve(
    context,
    model,
    purpose,
    context.signal,
  )
  expect(replaced?.key).toBe(secret)
  expect(replaced?.revision).not.toBe(first?.revision)
  expect(first?.isCurrent()).toBe(false)
  expect(replaced?.isCurrent()).toBe(true)
})

test('来源收到取消且原查询仍可收尾，取消后的结果和来源异常均拒绝', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const stop = new AbortController()
  const credentials = createCredentialResolver(
    'host',
    async (_reference, signal) => {
      entered.resolve(signal)
      await release.promise
      return material
    },
  )
  credentials.grant(audience, ref)
  const pending = credentials.resolve(context, model, purpose, stop.signal)
  const active = await entered.promise
  stop.abort()
  expect(active.aborted).toBe(true)
  release.resolve()
  expect(await pending).toBeNull()

  const failed = createCredentialResolver('host', async () => {
    throw new Error(secret)
  })
  failed.grant(audience, ref)
  expect(
    await failed.resolve(context, model, purpose, context.signal),
  ).toBeNull()
})

test('启动来源只捕获允许的引用，空值缺失，引用错误脱敏', async () => {
  const env = { TEST_PROVIDER_KEY: secret, DISALLOWED: 'other', EMPTY: '' }
  const source = createLaunchEnvCredentialSource([ref, 'EMPTY'], env)
  env.TEST_PROVIDER_KEY = 'mutated'
  expect(await source(ref, context.signal)).toMatchObject({ key: secret })
  expect(await source(credentialRef('DISALLOWED'), context.signal)).toBeNull()
  expect(await source(credentialRef('EMPTY'), context.signal)).toBeNull()
  expect(
    await source(credentialRef('test_provider_key'), context.signal),
  ).toEqual(
    process.platform === 'win32' ? await source(ref, context.signal) : null,
  )
  expect(() => credentialRef(`invalid:${secret}`)).toThrow(/^凭据引用无效$/)
})
