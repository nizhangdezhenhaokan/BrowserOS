import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { directoryAuthorization } from '../../../../../apps/server/src/harness/native-product-experts'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { owner, profileBinding, start } from '../fixtures/native-expert-host'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const choices = 'agent/expert/config/candidates/read'
const change = 'agent/expert/config/change'
const lookup = 'agent/expert/config/change/read'
const registrations = 'agent/expert/registration/list'
const settings = 'agent/expert/settings/read'
const directory = 'agent/list'
const watch = 'agent/discovery/watch'
const enable = 'agent/expert/enabled/set'
const stale = { code: 'STALE_RESOURCE' }
const conflict = { code: 'REQUEST_ID_CONFLICT' }
type Host = ReturnType<typeof start>

function rows(path: string) {
  using db = new Database(path, { readonly: true })
  return {
    registrations: db.query('SELECT * FROM harness_expert_registrations').all(),
    changes: db.query('SELECT * FROM harness_expert_config_changes').all(),
    settings: db.query('SELECT * FROM harness_expert_settings').all(),
    tasks: db.query('SELECT * FROM harness_expert_tasks').all(),
  }
}

async function connect(host: Host) {
  await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
  const a = await host.connect()
  await host.experts.drain()
  return a
}
async function register(host: Host) {
  const a = await connect(host)
  expect((await a.result(choices, {})).items).toEqual([])
  const available = await a.result('agent/expert/candidates/read', {})
  const [entry] = available.items
  assert(entry)
  const request = {
    ...entry,
    requestId: crypto.randomUUID(),
    afterDiscoveryId: available.discoveryId,
  }
  const registered = await a.result('agent/expert/register', request)
  const list = await a.result(choices, {})
  const [next] = list.items
  assert(next)
  expect(next).toMatchObject({
    ...entry,
    registrationId: registered.discoveryId,
  })
  const target = {
    ...next,
    expectedRevision: 0,
    requestId: crypto.randomUUID(),
    afterDiscoveryId: registered.discoveryId,
  }
  return { a, entry, request, registered, target }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 已签名原注册只接受直接后继，两页共用一次 Card 校验和原子发布，启停与旧引用不漂移`,
    () =>
      withSqliteFile(async (path) => {
        await using next = await startNativeExpertFixture(profileBinding)
        next.update('successor')
        await using first = await startNativeExpertFixture(
          profileBinding,
          'both',
          next,
        )
        const options = await first.options()
        const host = start(path, composition, options)
        try {
          const { a, entry, target, request, registered } = await register(host)
          const b = await host.connect()
          const previous = await a.result(directory, {})
          const access = {
            principal: profileBinding,
            authorization: directoryAuthorization,
          }
          const snapshot = host.experts.readDirectory(access)
          expect(snapshot.canDeliver()).toBe(true)
          expect(await b.result(lookup, target)).toEqual({ receipt: null })
          for (const wrong of [
            { expertId: 'fixture-expert' },
            { registrationId: crypto.randomUUID() },
            { configRevision: 'old' },
            { targetConfigRevision: 'not-trusted' },
            { expectedRevision: 1 },
            { afterDiscoveryId: crypto.randomUUID() },
          ])
            expect(
              (await a.call(change, { ...target, ...wrong })).error.data,
            ).toMatchObject(stale)
          expect(next.calls()).toBe(0)
          expect(first.calls()).toBe(3)
          const resume = next.holdDiscovery()
          const one = a.result(change, target),
            two = b.result(change, target)
          try {
            await b.waitFor(() => next.calls() === 1 || undefined)
            const batch = await b.result(watch, {})
            expect(batch).toMatchObject({
              status: 'discovering',
              previousDiscoveryId: registered.discoveryId,
              catalogRevision: previous.catalogRevision,
            })
            expect(await a.result(directory, {})).toEqual(previous)
            expect((await b.result(registrations, {})).items).toEqual([
              { ...entry, registrationId: target.registrationId },
            ])
            expect((await a.result(settings, {})).items[1]).toMatchObject(entry)
            expect(rows(path).changes).toEqual([])
            expect(snapshot.canDeliver()).toBe(true)
            expect(
              (
                await b.call(change, {
                  ...target,
                  requestId: crypto.randomUUID(),
                })
              ).error.data,
            ).toMatchObject(stale)
            expect(
              (
                await b.call(change, {
                  ...target,
                  targetConfigRevision: 'fork',
                })
              ).error.data,
            ).toMatchObject(conflict)
            const afterDiscoveryId = batch.discoveryId
            expect(
              (await b.call('agent/discovery/refresh', { afterDiscoveryId }))
                .error.data,
            ).toMatchObject(stale)
            expect(
              (
                await b.call(enable, {
                  ...entry,
                  afterDiscoveryId,
                  expectedRevision: 0,
                  enabled: false,
                })
              ).error.data,
            ).toMatchObject(stale)
            expect(
              (
                await b.call('agent/expert/unregister', {
                  ...entry,
                  registrationId: target.registrationId,
                  requestId: crypto.randomUUID(),
                  expectedRevision: 0,
                  afterDiscoveryId,
                })
              ).error.data,
            ).toMatchObject(stale)
          } finally {
            resume()
          }
          const [proof, duplicate] = await Promise.all([one, two])
          expect(proof).toEqual(duplicate)
          expect(proof).toMatchObject({
            ...entry,
            previousDiscoveryId: target.afterDiscoveryId,
            requestId: target.requestId,
            targetConfigRevision: 'v3',
            registrationId: registered.discoveryId,
          })
          expect(await a.result(change, target)).toEqual(proof)
          expect(await b.result(lookup, target)).toEqual({ receipt: proof })
          for (const wrong of [
            { registrationId: crypto.randomUUID() },
            { targetConfigRevision: 'another' },
            { afterDiscoveryId: crypto.randomUUID() },
            { expectedRevision: 3 },
          ])
            expect(
              (await b.call(lookup, { ...target, ...wrong })).error.data,
            ).toMatchObject(conflict)
          expect(
            await b.result('agent/expert/registration/read', request),
          ).toEqual({ receipt: registered })
          const updated = await a.result(directory, {})
          expect(snapshot.canDeliver()).toBe(false)
          expect(updated.catalogRevision).toBe(previous.catalogRevision + 1)
          expect(updated.experts[0]).toEqual(previous.experts[0])
          expect(updated.experts[1]?.name).toBe('Expert successor')
          expect(updated.experts[1]?.expertRevision).not.toBe(
            previous.experts[1]?.expertRevision,
          )
          expect(
            b.frames.filter(
              (frame) =>
                'method' in frame && frame.method === 'agent/discovery/changed',
            ),
          ).toHaveLength(1)
          expect(await a.result(registrations, {})).toEqual({
            discoveryId: proof.discoveryId,
            items: [
              {
                ...entry,
                registrationId: registered.discoveryId,
                configRevision: 'v3',
              },
            ],
          })
          expect((await a.result(settings, {})).items[1]).toEqual({
            ...entry,
            configRevision: 'v3',
            enabled: true,
            revision: 0,
          })
          expect((await a.result(choices, {})).items).toEqual([])
          expect(
            (
              await b.call(enable, {
                ...entry,
                enabled: false,
                expectedRevision: 0,
                afterDiscoveryId: proof.discoveryId,
              })
            ).error.data,
          ).toMatchObject(stale)
          expect(
            (
              await b.call('agent/expert/unregister', {
                ...entry,
                registrationId: target.registrationId,
                requestId: crypto.randomUUID(),
                expectedRevision: 0,
                afterDiscoveryId: proof.discoveryId,
              })
            ).error.data,
          ).toMatchObject(stale)
          expect(rows(path)).toMatchObject({
            registrations: [
              { request_id: request.requestId, config_revision: 'v2' },
            ],
            changes: [
              {
                request_id: target.requestId,
                config_revision: 'v2',
                target_config_revision: 'v3',
              },
            ],
            tasks: [],
          })
          expect(first.calls()).toBe(4)
          next.assertDiscoveredOnce()
          expect(first.authenticated()).toBe(first.calls())
          for (const secret of [
            first.key,
            next.key,
            'https://',
            'HARNESS_NATIVE_EXPERT_TOKEN_',
            'private-card-metadata',
          ])
            expect(
              JSON.stringify([a.frames, b.frames, rows(path)]),
            ).not.toContain(secret)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(`${composition} 后继认证失败、Card 接口不在白名单或其他专家失效不发布半批结果`, async () => {
    for (const fault of ['credential', 'endpoint', 'peer'] as const) {
      await withSqliteFile(async (path) => {
        await using next = await startNativeExpertFixture(profileBinding)
        await using first = await startNativeExpertFixture(
          profileBinding,
          'both',
          next,
        )
        if (fault === 'credential')
          first.environment.HARNESS_NATIVE_EXPERT_TOKEN_SUCCESSOR =
            crypto.randomUUID()
        if (fault === 'endpoint') {
          const manifest = JSON.parse(
            first.environment.HARNESS_NATIVE_EXPERT_CONFIG,
          )
          manifest.successors[0].endpoints = [
            new URL('/another', next.cardUrl).href,
          ]
          first.environment.HARNESS_NATIVE_EXPERT_CONFIG =
            JSON.stringify(manifest)
        }
        const host = start(path, composition, await first.options())
        try {
          const { a, target } = await register(host)
          const published = await a.result(directory, {})
          const original = await a.result(choices, {})
          const saved = rows(path)
          if (fault === 'peer') first.invalid(true)
          expect((await a.call(change, target)).error.data).toMatchObject({
            code: 'HOST_UNAVAILABLE',
          })
          expect((await a.result(watch, {})).status).toBe('failed')
          expect(await a.result(directory, {})).toEqual(published)
          expect((await a.result(choices, {})).items).toEqual(original.items)
          expect(await a.result(lookup, target)).toEqual({ receipt: null })
          expect(rows(path)).toEqual(saved)
          expect(next.calls()).toBe(fault === 'peer' ? 0 : 1)
          expect(next.authenticated()).toBe(fault === 'endpoint' ? 1 : 0)
          expect(next.nonDiscovery() + first.nonDiscovery()).toBe(0)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      })
    }
  }, 15000)

  test(
    `${composition} 任意声明顺序的两次换版始终绑定原注册，重启只访问末端并按各自原请求核对`,
    () =>
      withSqliteFile(async (path) => {
        await using last = await startNativeExpertFixture(profileBinding)
        last.update('last')
        await using next = await startNativeExpertFixture(profileBinding)
        next.update('second')
        await using first = await startNativeExpertFixture(
          profileBinding,
          'candidate',
          next,
        )
        const manifest = JSON.parse(
          first.environment.HARNESS_NATIVE_EXPERT_CONFIG,
        )
        manifest.successors.unshift({
          ...manifest.successors[0],
          fromConfigRevision: 'v2',
          configRevision: 'v3',
          cardUrl: last.cardUrl,
          endpoints: [new URL('/tasks', last.cardUrl).href],
          credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_LAST',
        })
        Object.assign(first.environment, {
          HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify(manifest),
          HARNESS_NATIVE_EXPERT_TOKEN_LAST: last.key,
        })
        const options = await first.options()
        const host = start(path, composition, options)
        const switchTwice = async () => {
          const { a, target, registered } = await register(host)
          expect(target.targetConfigRevision).toBe('v2')
          expect(
            (await a.call(change, { ...target, targetConfigRevision: 'v3' }))
              .error.data,
          ).toMatchObject(stale)
          expect(last.calls()).toBe(0)
          expect(next.calls()).toBe(0)
          const one = await a.result(change, target)
          const {
            items: [candidate],
            discoveryId,
          } = await a.result(choices, {})
          assert(candidate)
          expect(discoveryId).toBe(one.discoveryId)
          expect(candidate).toEqual({
            expertId: target.expertId,
            configRevision: 'v2',
            registrationId: registered.discoveryId,
            targetConfigRevision: 'v3',
          })
          const second = {
            ...candidate,
            afterDiscoveryId: discoveryId,
            requestId: crypto.randomUUID(),
            expectedRevision: 0,
          }
          const two = await a.result(change, second)
          expect(two.discoveryId).not.toBe(one.discoveryId)
          expect((await a.result(directory, {})).experts[0]?.name).toBe(
            'Expert last',
          )
          expect((await a.result(choices, {})).items).toEqual([])
          first.assertDiscoveredOnce()
          next.assertDiscoveredOnce()
          last.assertDiscoveredOnce()
          return { target, one, second, two }
        }
        const { target, one, second, two } = await switchTwice().finally(() =>
          host.close(),
        )
        expect(owner(path)).toBeNull()
        const restarted = start(path, composition, options)
        try {
          const reader = await connect(restarted)
          expect((await reader.result(registrations, {})).items).toEqual([
            {
              expertId: target.expertId,
              configRevision: 'v3',
              registrationId: target.registrationId,
            },
          ])
          expect(await reader.result(lookup, target)).toEqual({ receipt: one })
          expect(await reader.result(lookup, second)).toEqual({ receipt: two })
          expect((await reader.result(directory, {})).experts[0]?.name).toBe(
            'Expert last',
          )
          expect(rows(path).changes).toHaveLength(2)
          first.assertDiscoveredOnce()
          next.assertDiscoveredOnce()
          expect(last.calls()).toBe(2)
          expect(last.authenticated()).toBe(2)
          expect(last.nonDiscovery()).toBe(0)
        } finally {
          await restarted.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 禁用不访问后继，失败保留旧目录，显式新请求断线后按原键确认，重启只发现持久版本`,
    () =>
      withSqliteFile(async (path) => {
        await using next = await startNativeExpertFixture(profileBinding)
        next.update('new')
        await using first = await startNativeExpertFixture(
          profileBinding,
          'candidate',
          next,
        )
        const options = await first.options()
        const host = start(path, composition, options)
        const { a, entry, target, request, registered } = await register(host)
        let discoveryId = ''
        try {
          const disabled = await a.result(enable, {
            ...entry,
            enabled: false,
            expectedRevision: 0,
            afterDiscoveryId: registered.discoveryId,
          })
          expect(
            (
              await a.call(change, {
                ...target,
                afterDiscoveryId: disabled.discoveryId,
                expectedRevision: 1,
              })
            ).error.data,
          ).toMatchObject(stale)
          expect(next.calls()).toBe(0)
          const enabled = await a.result(enable, {
            ...entry,
            enabled: true,
            expectedRevision: 1,
            afterDiscoveryId: disabled.discoveryId,
          })
          await host.experts.drain()
          target.expectedRevision = 2
          target.afterDiscoveryId = enabled.discoveryId
          const before = await a.result(directory, {})
          next.invalid(true)
          expect((await a.call(change, target)).error.data).toMatchObject({
            code: 'HOST_UNAVAILABLE',
          })
          expect(await a.result(lookup, target)).toEqual({ receipt: null })
          expect(await a.result(directory, {})).toEqual(before)
          expect(rows(path).changes).toEqual([])
          const failure = await a.result(watch, {})
          expect(failure.status).toBe('failed')
          expect((await a.call(change, target)).error.data).toMatchObject(stale)
          expect(next.calls()).toBe(1)
          next.invalid(false)
          target.requestId = crypto.randomUUID()
          target.afterDiscoveryId = failure.discoveryId
          const resume = next.holdDiscovery()
          const sent = a.result(change, target).catch(() => undefined)
          try {
            await a.waitFor(() => next.calls() === 2 || undefined)
            await a.disconnect()
          } finally {
            resume()
          }
          await sent
          const b = await host.connect()
          const { receipt } = await b.result(lookup, target)
          assert(receipt)
          discoveryId = receipt.discoveryId
          expect((await b.result(directory, {})).experts[0]?.name).toBe(
            'Expert new',
          )
          expect(rows(path).settings).toEqual([
            expect.objectContaining({
              config_revision: 'v2',
              enabled: 1,
              revision: 2,
            }),
          ])
          expect(next.authenticated()).toBe(2)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        const [successor] = options.successors
        assert(successor)
        for (const successors of [
          [],
          [{ ...successor, cardUrl: first.cardUrl }],
          [{ ...successor, endpoints: [first.cardUrl] }],
        ]) {
          const invalid = start(path, composition, { ...options, successors })
          try {
            const reader = await connect(invalid)
            expect((await reader.result(directory, {})).experts).toEqual([])
            expect(
              (await reader.result('agent/expert/candidates/read', {})).items,
            ).toEqual([])
            expect((await reader.result(registrations, {})).items).toEqual([])
          } finally {
            await invalid.close()
          }
        }
        expect(first.calls()).toBe(2)
        expect(next.calls()).toBe(2)
        const restarted = start(path, composition, options)
        try {
          const reader = await connect(restarted)
          const list = await reader.result(registrations, {})
          const [current] = list.items
          assert(current)
          expect(current).toEqual({
            ...entry,
            configRevision: 'v2',
            registrationId: target.registrationId,
          })
          expect((await reader.result(settings, {})).items).toEqual([
            { ...entry, configRevision: 'v2', enabled: true, revision: 2 },
          ])
          expect(
            (await reader.result(lookup, target)).receipt?.discoveryId,
          ).toBe(discoveryId)
          expect((await reader.call(change, target)).error.data).toMatchObject(
            stale,
          )
          expect(next.authenticated()).toBe(3)
          expect(first.calls()).toBe(2)
          const removal = {
            ...current,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: list.discoveryId,
            expectedRevision: 2,
          }
          const removed = await reader.result(
            'agent/expert/unregister',
            removal,
          )
          const again = await reader.result('agent/expert/register', {
            ...request,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: removed.discoveryId,
          })
          expect(again.discoveryId).not.toBe(registered.discoveryId)
          expect((await reader.result(choices, {})).items[0]).toMatchObject({
            ...entry,
            registrationId: again.discoveryId,
            targetConfigRevision: 'v2',
          })
          expect(
            (await reader.result('agent/expert/unregistration/read', removal))
              .receipt,
          ).toEqual(removed)
          expect(
            (await reader.result('agent/expert/registration/read', request))
              .receipt,
          ).toEqual(registered)
          expect(
            (await reader.result(lookup, target)).receipt?.discoveryId,
          ).toBe(discoveryId)
          expect(
            (
              await reader.call(change, {
                ...target,
                afterDiscoveryId: again.discoveryId,
                expectedRevision: 0,
                requestId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject(stale)
          expect(next.calls()).toBe(3)
          expect(first.calls()).toBe(3)
          expect(next.nonDiscovery() + first.nonDiscovery()).toBe(0)
        } finally {
          await restarted.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )
}
