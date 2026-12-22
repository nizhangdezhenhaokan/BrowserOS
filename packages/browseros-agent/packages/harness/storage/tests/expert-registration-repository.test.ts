import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createSqliteStorage } from '../src/create-sqlite-storage'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from './fixtures/core-sqlite-harness'

const receipt = {
  expertId: 'reports',
  configRevision: 'launch-1',
  requestId: crypto.randomUUID(),
  previousDiscoveryId: crypto.randomUUID(),
  discoveryId: crypto.randomUUID(),
}
const registration = { receipt, configDigest: 'f'.repeat(64) }
test('注册精确绑定原配置、原请求、Profile 和主体，事务提交前撤权不落库，其他范围不可借用', () =>
  withSqliteFile(async (path) => {
    const epoch = 'registration'
    const open = (host: string) =>
      createSqliteStorage({
        ...sqliteOptions(path, host),
        resolveAccess: async (input) =>
          input.authorization.scopeId === 'ordinary'
            ? { type: 'profile' }
            : input.authorization.scopeId === 'settings'
              ? { type: 'expert-settings' }
              : { type: 'expert-registration' },
      })
    const { owner, persistence } = await open(epoch)
    const read = scope(epoch, 'read')
    const write = scope(epoch, 'write')
    const insert = (row = receipt, abort = false) =>
      persistence.write(write, async (tx) => {
        assert(tx.writeExpertRegistrations)
        expect(tx.writeExpertSettings).toBeUndefined()
        const value = await tx.writeExpertRegistrations.insert({
          ...registration,
          receipt: row,
        })
        return value
          ? {
              action: 'commit',
              value,
              checkCommit: () => (abort ? { value: false } : undefined),
            }
          : { action: 'rollback', value }
      })
    const find = (principal = read.principal, target = receipt) =>
      persistence.read({ ...read, principal }, async (view) => {
        assert(view.expertRegistrations)
        return [
          await view.expertRegistrations.read(target),
          await view.expertRegistrations.findRequest(target.requestId),
        ]
      })
    try {
      expect((await insert(receipt, true)).status).toBe('rolled-back')
      expect(await find()).toEqual([null, null])
      expect(
        (await Promise.all([insert(), insert()])).map((r) => r.status).sort(),
      ).toEqual(['committed', 'rolled-back'])
      expect(await find()).toEqual([registration, registration])
      expect(await find({ ...read.principal, profileId: 'other' })).toEqual([
        null,
        null,
      ])
      expect(await find({ ...read.principal, subjectId: 'other' })).toEqual([
        null,
        null,
      ])
      expect(
        await find(read.principal, { ...receipt, configRevision: 'new' }),
      ).toEqual([null, registration])
      expect(
        (
          await insert({
            ...receipt,
            expertId: 'other',
            previousDiscoveryId: crypto.randomUUID(),
          })
        ).status,
      ).toBe('rolled-back')
      await expect(
        persistence.read(read, (v) => v.threads.read('private')),
      ).rejects.toThrow('授权范围')
      for (const scopeId of ['ordinary', 'settings']) {
        await persistence.read(
          { ...read, authorization: { ...read.authorization, scopeId } },
          async (v) => {
            expect(v.expertRegistrations).toBeUndefined()
          },
        )
      }
    } finally {
      await owner.close()
    }
    const next = await open('successor')
    try {
      expect(
        await next.persistence.read(scope('successor', 'read'), async (v) =>
          v.expertRegistrations?.read(receipt),
        ),
      ).toEqual(registration)
    } finally {
      await next.owner.close()
    }
  }))

test('按原注册与设置版本同事务移除，回滚两表、保留双回执、隔离主体并允许同配置重新注册', () =>
  withSqliteFile(async (path) => {
    const host = 'removal'
    const { persistence, owner } = await createSqliteStorage({
      ...sqliteOptions(path, host),
      resolveAccess: async (input) => {
        switch (input.authorization.scopeId) {
          case 'remove':
            return { type: 'expert-unregistration' }
          case 'settings':
            return { type: 'expert-settings' }
          default:
            return { type: 'expert-registration' }
        }
      },
    })
    const access = <Kind extends 'write' | 'read'>(
      scopeId: string,
      kind: Kind,
    ) => {
      const base = scope(host, kind)
      return { ...base, authorization: { ...base.authorization, scopeId } }
    }
    const key = {
      expertId: receipt.expertId,
      configRevision: receipt.configRevision,
    }
    const removal = {
      ...key,
      requestId: crypto.randomUUID(),
      registrationId: receipt.discoveryId,
      previousDiscoveryId: crypto.randomUUID(),
      discoveryId: crypto.randomUUID(),
      expectedRevision: 1,
    }
    const add = (row = receipt) =>
      persistence.write(access('registration', 'write'), async (tx) => {
        assert(tx.writeExpertRegistrations)
        expect(tx.writeExpertUnregistrations).toBeUndefined()
        return {
          action: 'commit',
          value: await tx.writeExpertRegistrations.insert({
            ...registration,
            receipt: row,
          }),
        }
      })
    const remove = (
      target = removal,
      digest = registration.configDigest,
      rollback = false,
    ) =>
      persistence.write(access('remove', 'write'), async (tx) => {
        assert(tx.writeExpertUnregistrations)
        expect(tx.writeExpertSettings).toBeUndefined()
        expect(tx.writeExpertRegistrations).toBeUndefined()
        const value = await tx.writeExpertUnregistrations.remove({
          receipt: target,
          configDigest: digest,
        })
        return {
          action: 'commit',
          value,
          checkCommit: () => (rollback ? { value: false } : undefined),
        }
      })
    const lookup = (principal = access('remove', 'read').principal) =>
      persistence.read(
        { ...access('remove', 'read'), principal },
        async (v) => {
          expect(v.expertRegistrations).toBeUndefined()
          expect(v.expertSettings).toBeUndefined()
          return v.expertUnregistrations?.findRequest(removal.requestId)
        },
      )
    const current = () =>
      persistence.read(access('registration', 'read'), async (v) => [
        await v.expertRegistrations?.read(key),
        await v.expertRegistrations?.findRequest(receipt.requestId),
      ])
    const setting = () =>
      persistence.read(access('settings', 'read'), async (v) =>
        v.expertSettings?.read(key),
      )
    try {
      expect(await add()).toMatchObject({ status: 'committed', value: true })
      await persistence.write(access('settings', 'write'), async (tx) => ({
        action: 'commit',
        value: await tx.writeExpertSettings?.set(
          { ...key, revision: 0, enabled: true },
          false,
        ),
      }))
      await expect(
        persistence.read(access('remove', 'read'), (v) => v.threads.read('x')),
      ).rejects.toThrow('授权范围')
      for (const wrong of [
        { expectedRevision: 0 },
        { registrationId: crypto.randomUUID() },
        { configRevision: 'v2' },
      ]) {
        expect(await remove({ ...removal, ...wrong })).toMatchObject({
          status: 'committed',
          value: false,
        })
      }
      expect(await remove(removal, '1'.repeat(64))).toMatchObject({
        value: false,
      })
      expect(
        (await remove(removal, registration.configDigest, true)).status,
      ).toBe('rolled-back')
      expect(await current()).toEqual([registration, registration])
      expect(await setting()).toMatchObject({ enabled: false, revision: 1 })
      expect(await lookup()).toBeNull()
      expect(await remove()).toMatchObject({ status: 'committed', value: true })
      expect(await lookup()).toEqual({
        receipt: removal,
        configDigest: registration.configDigest,
      })
      const principal = access('remove', 'read').principal
      expect(await lookup({ ...principal, profileId: 'else' })).toBeNull()
      expect(await lookup({ ...principal, subjectId: 'other' })).toBeNull()
      expect(await current()).toEqual([null, registration])
      expect(await setting()).toMatchObject({ enabled: true, revision: 0 })
      const next = {
        ...receipt,
        requestId: crypto.randomUUID(),
        discoveryId: crypto.randomUUID(),
        previousDiscoveryId: removal.discoveryId,
      }
      for (const field of [
        'requestId',
        'discoveryId',
        'previousDiscoveryId',
      ] as const)
        expect(await add({ ...next, [field]: receipt[field] })).toMatchObject({
          value: false,
        })
      expect(await add(next)).toMatchObject({ value: true })
      expect(
        await remove({
          ...removal,
          expectedRevision: 0,
          requestId: crypto.randomUUID(),
          previousDiscoveryId: next.discoveryId,
        }),
      ).toMatchObject({ value: false })
      expect(await current()).toEqual([
        { ...registration, receipt: next },
        registration,
      ])
    } finally {
      await owner.close()
    }
  }))
