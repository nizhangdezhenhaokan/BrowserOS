import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createNativeProductOptions } from '../../src/harness/native-product-bootstrap'

const principal = { profileId: 'profile', subjectId: 'subject' }
const { bootstrap } = createNativeProductOptions({
  database: ':memory:',
  extensionId: 'a'.repeat(32),
  identity: {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding: principal,
  },
})
const { hostEpoch, storage } = bootstrap
const { callerAccess } = bootstrap.core
const session = { ...principal, connectionId: 'connection' }
const caller = { type: 'connection', session, hostEpoch } as const

for (const request of [
  {
    method: 'thread/list',
    params: { archived: true, limit: 16, includeInternal: false },
  },
  { method: 'thread/read', params: { threadId: 'original' } },
] as const) {
  test(
    request.method +
      ' 仅允许原签名主体取得根会话元数据，换用主体、Host、策略或写操作时重新拒绝',
    async () => {
      const permission = await callerAccess.resolve(caller, request)
      assert(permission.ok)
      const { scope } = permission.value
      expect(scope.access).toBe('read')
      expect(await storage.resolveAccess(scope)).toEqual({
        type: 'root-metadata',
      })
      for (const changed of [
        { ...principal, profileId: 'foreign' },
        { ...principal, subjectId: 'other' },
      ]) {
        expect(
          (
            await callerAccess.resolve(
              { ...caller, session: { ...session, ...changed } },
              request,
            )
          ).ok,
        ).toBe(false)
        await expect(
          storage.resolveAccess({ ...scope, principal: changed }),
        ).rejects.toThrow()
      }
      expect(
        (await callerAccess.resolve({ ...caller, hostEpoch: 'old' }, request))
          .ok,
      ).toBe(false)
      await expect(
        storage.resolveAccess({ ...scope, hostEpoch: 'old' }),
      ).rejects.toThrow()
      await expect(
        storage.resolveAccess({ ...scope, access: 'write' }),
      ).rejects.toThrow()
      await expect(
        storage.resolveAccess({
          ...scope,
          authorization: { ...scope.authorization, policyRevision: 'other' },
        }),
      ).rejects.toThrow()
    },
  )
}

test('签名列表拒绝正文检索和内部线程，Host 内部点查保持其原执行范围', async () => {
  for (const params of [{ query: '正文' }, { includeInternal: true }])
    expect(
      (await callerAccess.resolve(caller, { method: 'thread/list', params }))
        .ok,
    ).toBe(false)
  const permission = await callerAccess.resolve(
    { type: 'internal', principal, hostEpoch },
    { method: 'thread/read', params: { threadId: 'internal' } },
  )
  assert(permission.ok)
  expect(await storage.resolveAccess(permission.value.scope)).toEqual({
    type: 'profile',
  })
})
