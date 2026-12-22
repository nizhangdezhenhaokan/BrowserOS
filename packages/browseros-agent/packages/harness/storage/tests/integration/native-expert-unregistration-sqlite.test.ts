import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { owner, profileBinding, start } from '../fixtures/native-expert-host'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const candidates = 'agent/expert/candidates/read'
const register = 'agent/expert/register'
const original = 'agent/expert/registration/read'
const list = 'agent/expert/registration/list'
const remove = 'agent/expert/unregister'
const lookup = 'agent/expert/unregistration/read'
const directory = 'agent/list'
const enable = 'agent/expert/enabled/set'
const settings = 'agent/expert/settings/read'
const watch = 'agent/discovery/watch'
const stale = { code: 'STALE_RESOURCE' }

function rows(path: string) {
  using db = new Database(path, { readonly: true })
  return {
    active: db.query('SELECT * FROM harness_expert_registrations').all(),
    history: db.query('SELECT * FROM harness_expert_unregistrations').all(),
    settings: db.query('SELECT * FROM harness_expert_settings').all(),
    tasks: db.query('SELECT * FROM harness_expert_tasks').all(),
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 只撤下运行时原注册，双页共享一次提交，旧回执和同名新版本互不替代`,
    () =>
      withSqliteFile(async (path) => {
        await using primary = await startNativeExpertFixture(profileBinding)
        await using remote = await startNativeExpertFixture(profileBinding)
        const all = await primary.options(remote)
        const [first, second] = all.experts
        assert(first && second)
        const host = start(path, composition, {
          ...all,
          experts: [first],
          candidates: [second],
        })
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect(),
            b = await host.connect()
          await host.experts.drain()
          expect((await a.result(list, {})).items).toEqual([])
          const initial = await a.result(candidates, {})
          const candidate = initial.items[0]
          assert(candidate)
          const request = {
            ...candidate,
            afterDiscoveryId: initial.discoveryId,
            requestId: crypto.randomUUID(),
          }
          const registered = await a.result(register, request)
          const before = await a.result(directory, {})
          expect(before.experts).toHaveLength(2)
          const reg = { ...candidate, registrationId: registered.discoveryId }
          expect(await b.result(list, {})).toEqual({
            discoveryId: registered.discoveryId,
            items: [reg],
          })
          const target = {
            ...reg,
            expectedRevision: 0,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: registered.discoveryId,
          }
          expect(await b.result(lookup, target)).toEqual({ receipt: null })
          for (const invalid of [
            { expertId: first.expertId, configRevision: first.configRevision },
            { registrationId: crypto.randomUUID() },
            { expectedRevision: 1 },
            { configRevision: 'other' },
            { afterDiscoveryId: crypto.randomUUID() },
          ])
            expect(
              (await b.call(remove, { ...target, ...invalid })).error.data,
            ).toMatchObject(stale)
          expect(await a.result(directory, {})).toEqual(before)
          const counts = [primary.calls(), remote.calls()]
          const [removed, duplicate] = await Promise.all([
            a.result(remove, target),
            b.result(remove, target),
          ])
          expect(removed).toEqual(duplicate)
          expect(removed).toMatchObject({
            ...reg,
            requestId: target.requestId,
            expectedRevision: 0,
            previousDiscoveryId: target.afterDiscoveryId,
          })
          expect(await a.result(remove, target)).toEqual(removed)
          expect(
            (
              await b.call(remove, {
                ...target,
                requestId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject(stale)
          expect(
            (
              await b.call(lookup, {
                ...target,
                registrationId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          expect(await b.result(lookup, target)).toEqual({ receipt: removed })
          expect(await b.result(original, request)).toEqual({
            receipt: registered,
          })
          expect(await a.result(list, {})).toEqual({
            discoveryId: removed.discoveryId,
            items: [],
          })
          expect((await a.result(settings, {})).items).toHaveLength(1)
          expect(await b.result(directory, {})).toEqual({
            ...before,
            experts: before.experts.slice(0, 1),
            catalogRevision: before.catalogRevision + 1,
          })
          expect(await a.result(candidates, {})).toEqual({
            discoveryId: removed.discoveryId,
            discovering: false,
            items: [candidate],
          })
          expect([primary.calls(), remote.calls()]).toEqual(counts)
          expect(rows(path)).toMatchObject({
            active: [],
            history: [
              {
                request_id: request.requestId,
                removal_request_id: target.requestId,
              },
            ],
            settings: [],
            tasks: [],
          })
          const next = await b.result(register, {
            ...request,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: removed.discoveryId,
          })
          expect(next.discoveryId).not.toBe(registered.discoveryId)
          expect(
            (await a.result(directory, {})).experts[1]?.expertRevision,
          ).not.toBe(before.experts[1]?.expertRevision)
          expect((await a.call(remove, target)).error.data).toMatchObject(stale)
          expect(
            (
              await a.call(remove, {
                ...target,
                requestId: crypto.randomUUID(),
                afterDiscoveryId: next.discoveryId,
              })
            ).error.data,
          ).toMatchObject(stale)
          expect(await a.result(lookup, target)).toEqual({ receipt: removed })
          expect((await b.result(list, {})).items).toEqual([
            { ...reg, registrationId: next.discoveryId },
          ])
          expect(
            (
              await b.call(register, {
                ...request,
                afterDiscoveryId: next.discoveryId,
              })
            ).error.data,
          ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          expect(remote.authenticated()).toBe(2)
          expect(remote.nonDiscovery()).toBe(0)
          for (const secret of [
            remote.cardUrl,
            remote.key,
            'https://',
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

  test(
    `${composition} 禁用后移除最后一项，重启只读恢复双回执，显式注册从新版本起步`,
    () =>
      withSqliteFile(async (path) => {
        await using remote = await startNativeExpertFixture(profileBinding)
        const all = await remote.options()
        const options = { ...all, experts: [], candidates: all.experts }
        const host = start(path, composition, options)
        const prepare = async () => {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect()
          await host.experts.drain()
          const initial = await a.result(candidates, {})
          const entry = initial.items[0]
          assert(entry)
          const request = {
            ...entry,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: initial.discoveryId,
          }
          const registered = await a.result(register, request)
          const disabled = await a.result(enable, {
            ...entry,
            enabled: false,
            expectedRevision: 0,
            afterDiscoveryId: registered.discoveryId,
          })
          const ref = { ...entry, registrationId: registered.discoveryId }
          expect((await a.result(list, {})).items).toEqual([ref])
          const target = {
            ...ref,
            requestId: crypto.randomUUID(),
            expectedRevision: 1,
            afterDiscoveryId: disabled.discoveryId,
          }
          expect(
            (await a.call(remove, { ...target, expectedRevision: 0 })).error
              .data,
          ).toMatchObject(stale)
          const removed = await a.result(remove, target)
          expect((await a.result(list, {})).items).toEqual([])
          expect((await a.result(directory, {})).experts).toEqual([])
          expect((await a.result(candidates, {})).items).toEqual([entry])
          expect(rows(path).settings).toEqual([])
          return { request, registered, target, removed, entry }
        }
        const { request, registered, target, removed, entry } =
          await prepare().finally(() => host.close())
        expect(owner(path)).toBeNull()
        const next = start(path, composition, options)
        try {
          await next.request(HOST_IPC_HANDSHAKE_METHOD, next.handshake)
          const b = await next.connect()
          await next.experts.drain()
          expect(await b.result(original, request)).toEqual({
            receipt: registered,
          })
          expect(await b.result(lookup, target)).toEqual({ receipt: removed })
          expect((await b.call(remove, target)).error.data).toMatchObject(stale)
          expect((await b.result(list, {})).items).toEqual([])
          const available = await b.result(candidates, {})
          expect(available.items).toEqual([entry])
          remote.assertDiscoveredOnce()
          await b.result(register, {
            ...entry,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: available.discoveryId,
          })
          expect((await b.result(settings, {})).items).toEqual([
            { ...entry, enabled: true, revision: 0 },
          ])
          expect((await b.result(directory, {})).experts).toHaveLength(1)
          expect(remote.authenticated()).toBe(2)
          expect(rows(path).history).toHaveLength(1)
        } finally {
          await next.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 移除打断在途发现，迟到的 Card 不恢复已撤下专家`,
    () =>
      withSqliteFile(async (path) => {
        await using remote = await startNativeExpertFixture(profileBinding)
        const all = await remote.options()
        const host = start(path, composition, {
          ...all,
          experts: [],
          candidates: all.experts,
        })
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect(),
            b = await host.connect()
          await host.experts.drain()
          const initial = await a.result(candidates, {})
          const entry = initial.items[0]
          assert(entry)
          const receipt = await a.result(register, {
            ...entry,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: initial.discoveryId,
          })
          const resume = remote.holdDiscovery()
          try {
            const refresh = await a.result('agent/discovery/refresh', {
              afterDiscoveryId: receipt.discoveryId,
            })
            await a.waitFor(() => remote.calls() === 2 || undefined)
            expect((await b.result(watch, {})).status).toBe('discovering')
            const removed = await a.result(remove, {
              ...entry,
              requestId: crypto.randomUUID(),
              expectedRevision: 0,
              registrationId: receipt.discoveryId,
              afterDiscoveryId: refresh.discoveryId,
            })
            await b.waitFor(() =>
              b.frames.find(
                (frame) =>
                  'method' in frame &&
                  frame.method === 'agent/discovery/changed',
              ),
            )
            expect(await b.result(watch, {})).toMatchObject({
              status: 'ready',
              discoveryId: removed.discoveryId,
            })
          } finally {
            resume()
          }
          await host.experts.drain()
          expect((await a.result(directory, {})).experts).toEqual([])
          expect((await b.result(candidates, {})).items).toEqual([entry])
          expect(remote.calls()).toBe(2)
          expect(rows(path).active).toEqual([])
        } finally {
          await host.close()
        }
      }),
    15000,
  )
}
