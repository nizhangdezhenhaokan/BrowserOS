import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createNativeProductOptions } from '../../src/harness/native-product-bootstrap'

const principal = { profileId: 'profile', subjectId: 'subject' }
const { bootstrap, clientControl } = createNativeProductOptions({
  database: ':memory:',
  extensionId: 'a'.repeat(32),
  identity: {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding: principal,
  },
})
const {
  hostEpoch,
  storage,
  core: { callerAccess },
} = bootstrap
const session = { ...principal, connectionId: 'page' }
const caller = { type: 'connection', session, hostEpoch } as const
const threadId = 'original:一'
const ask = {
  method: 'history/read',
  params: { threadId, throughSeq: 5, limit: 2, cursor: 'opaque' },
} as const

test('正式产品历史授权独立绑定原根 Thread，拒绝错误主体、代次、版本及写操作', async () => {
  expect(clientControl.signedHistoryOnly).toBe(true)
  const grant = await callerAccess.resolve(caller, ask)
  assert(grant.ok)
  const { scope } = grant.value
  expect(scope.access).toBe('read')
  expect(scope.authorization.scopeId).not.toContain('opaque')
  expect(await storage.resolveAccess(scope)).toEqual({
    type: 'root-history',
    threadId,
  })
  for (const changed of [
    { ...principal, profileId: 'foreign' },
    { ...principal, subjectId: 'other' },
  ]) {
    expect(
      (
        await callerAccess.resolve(
          { ...caller, session: { ...session, ...changed } },
          ask,
        )
      ).ok,
    ).toBe(false)
    await expect(
      storage.resolveAccess({ ...scope, principal: changed }),
    ).rejects.toThrow()
  }
  expect(
    (await callerAccess.resolve({ ...caller, hostEpoch: 'other' }, ask)).ok,
  ).toBe(false)
  for (const invalid of [
    { ...scope, hostEpoch: 'other' },
    { ...scope, access: 'write' as const },
    {
      ...scope,
      authorization: { ...scope.authorization, policyRevision: 'other' },
    },
    {
      ...scope,
      authorization: {
        ...scope.authorization,
        scopeId: 'native-root-history:',
      },
    },
  ])
    await expect(storage.resolveAccess(invalid)).rejects.toThrow()
  const metadata = await callerAccess.resolve(caller, {
    method: 'thread/read',
    params: { threadId },
  })
  assert(metadata.ok)
  expect(await storage.resolveAccess(metadata.value.scope)).toEqual({
    type: 'root-metadata',
  })
})

test('签名查看要求显式快照边界，不授予事件、订阅、正文检索、会话恢复或内部调用权', async () => {
  for (const request of [
    { method: 'history/read', params: { threadId } },
    { method: 'history/read', params: { threadId, throughSeq: 0 } },
    { method: 'history/read', params: { threadId, cursor: 'opaque' } },
    { method: 'thread/list', params: { query: '正文' } },
    { method: 'thread/resume', params: { threadId } },
    { method: 'events/read', params: { threadId, afterSeq: 0 } },
    { method: 'thread/subscribe', params: { threadId, afterSeq: 0 } },
  ] as const)
    expect((await callerAccess.resolve(caller, request)).ok).toBe(false)
  expect(
    (
      await callerAccess.resolve(
        { type: 'internal', principal, hostEpoch },
        ask,
      )
    ).ok,
  ).toBe(false)
})

test('观察授权只能解析为原根快照核对，不能借目录、正文、另一主体或进程内调用开通', async () => {
  const watch = {
    method: 'history/watch',
    params: { threadId, throughSeq: 5 },
  } as const
  const grant = await callerAccess.resolve(caller, watch)
  const body = await callerAccess.resolve(caller, ask)
  assert(grant.ok && body.ok)
  const { scope } = grant.value
  expect(scope.access).toBe('read')
  expect(scope.authorization.scopeId).not.toBe(
    body.value.scope.authorization.scopeId,
  )
  expect(await storage.resolveAccess(scope)).toEqual({
    type: 'root-history-watch',
    threadId,
  })
  for (const changed of [{ profileId: 'other' }, { subjectId: 'other' }]) {
    expect(
      (
        await callerAccess.resolve(
          { ...caller, session: { ...session, ...changed } },
          watch,
        )
      ).ok,
    ).toBe(false)
    await expect(
      storage.resolveAccess({
        ...scope,
        principal: { ...principal, ...changed },
      }),
    ).rejects.toThrow()
  }
  expect(
    (
      await callerAccess.resolve(
        { type: 'internal', principal, hostEpoch },
        watch,
      )
    ).ok,
  ).toBe(false)
  for (const invalid of [
    { ...scope, access: 'write' as const },
    { ...scope, hostEpoch: 'other' },
    {
      ...scope,
      authorization: {
        ...scope.authorization,
        scopeId: 'native-root-history-watch:',
      },
    },
    {
      ...scope,
      authorization: { ...scope.authorization, policyRevision: 'other' },
    },
  ])
    await expect(storage.resolveAccess(invalid)).rejects.toThrow()
})

test('签名目录观察许可与元数据分离，单独不产生 SQLite 范围，也不授权其他主体', async () => {
  const observe = { method: 'thread/list/watch', params: {} } as const
  const grant = await callerAccess.resolve(caller, observe)
  const directory = await callerAccess.resolve(caller, {
    method: 'thread/list',
    params: {},
  })
  assert(grant.ok && directory.ok)
  expect(grant.value.scope.authorization.scopeId).toBe(
    'native-root-metadata-watch',
  )
  expect(grant.value.scope.access).toBe('read')
  expect(await storage.resolveAccess(directory.value.scope)).toEqual({
    type: 'root-metadata',
  })
  await expect(storage.resolveAccess(grant.value.scope)).rejects.toThrow()
  for (const changed of [{ profileId: 'other' }, { subjectId: 'other' }]) {
    expect(
      (
        await callerAccess.resolve(
          { ...caller, session: { ...session, ...changed } },
          observe,
        )
      ).ok,
    ).toBe(false)
  }
  expect(
    (await callerAccess.resolve({ ...caller, hostEpoch: 'other' }, observe)).ok,
  ).toBe(false)
  expect(
    (
      await callerAccess.resolve(
        { type: 'internal', principal, hostEpoch },
        observe,
      )
    ).ok,
  ).toBe(false)
})

test('执行状态仅授权签名主体的精确原轮次，身份、正文和工作区路由不可替代', async () => {
  const params = { threadId, turnId: '原:执行', throughSeq: 12 }
  const target = { method: 'thread/turn/read', params } as const
  const grant = await callerAccess.resolve(caller, target)
  assert(grant.ok)
  const { scope } = grant.value
  expect(await storage.resolveAccess(scope)).toEqual({
    type: 'root-turn',
    ...params,
  })
  for (const change of [{ profileId: 'other' }, { subjectId: 'other' }]) {
    expect(
      (
        await callerAccess.resolve(
          { ...caller, session: { ...session, ...change } },
          target,
        )
      ).ok,
    ).toBe(false)
    await expect(
      storage.resolveAccess({
        ...scope,
        principal: { ...principal, ...change },
      }),
    ).rejects.toThrow()
  }
  for (const invalid of [
    { ...scope, access: 'write' as const },
    { ...scope, hostEpoch: 'old' },
    {
      ...scope,
      authorization: { ...scope.authorization, policyRevision: 'old' },
    },
  ])
    await expect(storage.resolveAccess(invalid)).rejects.toThrow()
  expect(
    (
      await callerAccess.resolve(
        { type: 'internal', principal, hostEpoch },
        target,
      )
    ).ok,
  ).toBe(false)
  expect(
    (
      await callerAccess.resolve(caller, {
        method: 'turn/read',
        params: { threadId, turnId: params.turnId },
      })
    ).ok,
  ).toBe(false)
})
