import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { owner, profileBinding, start } from '../fixtures/native-expert-host'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const candidates = 'agent/expert/candidates/read'
const write = 'agent/expert/register'
const read = 'agent/expert/registration/read'
const settings = 'agent/expert/settings/read'
const set = 'agent/expert/enabled/set'
const list = 'agent/list'
const watch = 'agent/discovery/watch'
const refresh = 'agent/discovery/refresh'
const target = { expertId: 'second-expert', configRevision: 'v2' }
function records(path: string) {
  using db = new Database(path, { readonly: true })
  return db.query('SELECT * FROM harness_expert_registrations').all()
}
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 候选只在显式注册时发包，双端共用提交，禁用后重启保留原回执与原设置`,
    () =>
      withSqliteFile(async (path) => {
        await using primary = await startNativeExpertFixture(profileBinding)
        await using remote = await startNativeExpertFixture(profileBinding)
        const all = await primary.options(remote)
        const [first, second] = all.experts
        assert(first && second)
        const options = { ...all, experts: [first], candidates: [second] }
        const host = start(path, composition, options)
        const request = {
          ...target,
          requestId: crypto.randomUUID(),
          afterDiscoveryId: '',
        }
        let registeredId = ''
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const left = await host.connect()
          const right = await host.connect()
          await host.experts.drain()
          const original = await left.result(list, {})
          expect(original.experts).toHaveLength(1)
          expect((await right.result(settings, {})).items).toHaveLength(1)
          const available = await left.result(candidates, {})
          expect(available.items).toEqual([target])
          request.afterDiscoveryId = available.discoveryId
          expect(await right.result(read, request)).toEqual({ receipt: null })
          for (const extra of [
            { expertId: first.expertId },
            { configRevision: 'v1' },
            { afterDiscoveryId: crypto.randomUUID() },
          ]) {
            expect(
              (await left.call(write, { ...request, ...extra })).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          }
          expect(
            (
              await left.call(set, {
                ...target,
                afterDiscoveryId: available.discoveryId,
                enabled: false,
                expectedRevision: 0,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          primary.assertDiscoveredOnce()
          expect(remote.calls()).toBe(0)
          const resume = remote.holdDiscovery()
          const one = left.result(write, request)
          const two = right.result(write, request)
          try {
            await left.waitFor(() => remote.calls() === 1 || undefined)
            const batch = await right.result(watch, {})
            expect(batch).toMatchObject({
              previousDiscoveryId: available.discoveryId,
              status: 'discovering',
              catalogRevision: original.catalogRevision,
            })
            expect(await left.result(list, {})).toEqual(original)
            expect((await right.result(settings, {})).items).toHaveLength(1)
            expect(records(path)).toHaveLength(0)
            expect(
              (
                await left.call(write, {
                  ...request,
                  requestId: crypto.randomUUID(),
                })
              ).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            expect(
              (
                await left.call(write, {
                  ...request,
                  afterDiscoveryId: batch.discoveryId,
                })
              ).error.data,
            ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
            expect(
              (
                await left.call(refresh, {
                  afterDiscoveryId: batch.discoveryId,
                })
              ).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          } finally {
            resume()
          }
          const [receipt, duplicate] = await Promise.all([one, two])
          registeredId = receipt.discoveryId
          expect(duplicate).toEqual(receipt)
          expect(await left.result(write, request)).toEqual(receipt)
          expect(await right.result(read, request)).toEqual({ receipt })
          expect(receipt).toMatchObject({
            ...target,
            requestId: request.requestId,
            previousDiscoveryId: available.discoveryId,
          })
          expect(
            (
              await right.call(read, {
                ...request,
                afterDiscoveryId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          const updated = await right.result(list, {})
          expect(updated.catalogRevision).toBe(original.catalogRevision + 1)
          expect(updated.experts[0]).toEqual(original.experts[0])
          expect(updated.experts[1]?.expertId).toBe(target.expertId)
          expect((await left.result(candidates, {})).items).toEqual([])
          expect((await right.result(settings, {})).items[1]).toEqual({
            ...target,
            enabled: true,
            revision: 0,
          })
          expect(
            right.frames.filter(
              (frame) =>
                'method' in frame && frame.method === 'agent/discovery/changed',
            ),
          ).toHaveLength(1)
          const rows = records(path)
          expect(rows).toHaveLength(1)
          expect(rows[0]).toMatchObject({
            expert_id: target.expertId,
            config_revision: 'v2',
            request_id: request.requestId,
            previous_discovery_id: request.afterDiscoveryId,
            discovery_id: receipt.discoveryId,
          })
          for (const secret of [
            remote.cardUrl,
            remote.key,
            'HARNESS_NATIVE_EXPERT_TOKEN',
            'private-card-metadata',
            'https://',
          ]) {
            expect(
              JSON.stringify([left.frames, right.frames, rows]),
            ).not.toContain(secret)
          }
          await left.result(set, {
            ...target,
            expectedRevision: 0,
            enabled: false,
            afterDiscoveryId: registeredId,
          })
          expect((await left.result(list, {})).experts).toEqual(
            original.experts,
          )
          expect((await right.result(candidates, {})).items).toHaveLength(0)
          expect(await right.result(read, request)).toEqual({ receipt })
          remote.assertDiscoveredOnce()
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        const restarted = start(path, composition, options)
        try {
          await restarted.request(
            HOST_IPC_HANDSHAKE_METHOD,
            restarted.handshake,
          )
          const wire = await restarted.connect()
          await restarted.experts.drain()
          expect((await wire.result(read, request)).receipt?.discoveryId).toBe(
            registeredId,
          )
          expect((await wire.call(write, request)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          const current = await wire.result(settings, {})
          expect(current.items[1]).toEqual({
            ...target,
            enabled: false,
            revision: 1,
          })
          expect((await wire.result(candidates, {})).items).toEqual([])
          remote.assertDiscoveredOnce()
          await wire.result(set, {
            ...target,
            expectedRevision: 1,
            enabled: true,
            afterDiscoveryId: current.discoveryId,
          })
          await restarted.experts.drain()
          expect((await wire.result(list, {})).experts[1]?.expertId).toBe(
            target.expertId,
          )
          expect(remote.authenticated()).toBe(2)
          expect(remote.nonDiscovery()).toBe(0)
          expect(records(path)).toHaveLength(1)
        } finally {
          await restarted.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 同批两名候选只发现已选项，追加注册时任一 Card 失效都保留原目录和原回执`,
    () =>
      withSqliteFile(async (path) => {
        await using first = await startNativeExpertFixture(profileBinding)
        await using second = await startNativeExpertFixture(profileBinding)
        const options = await first.options(second)
        const [one] = options.experts
        assert(one)
        const host = start(path, composition, {
          ...options,
          experts: [],
          candidates: options.experts,
        })
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect()
          const b = await host.connect()
          await host.experts.drain()
          const initial = await a.result(candidates, {})
          const other = {
            expertId: one.expertId,
            configRevision: one.configRevision,
          }
          expect(initial.items).toEqual([other, target])
          const selected = {
            ...target,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: initial.discoveryId,
          }
          const competing = {
            ...other,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: initial.discoveryId,
          }
          const resume = second.holdDiscovery()
          const sending = a.result(write, selected)
          try {
            await b.waitFor(() => second.calls() === 1 || undefined)
            expect((await b.call(write, competing)).error.data).toMatchObject({
              code: 'STALE_RESOURCE',
            })
            expect(first.calls()).toBe(0)
            expect(records(path)).toEqual([])
          } finally {
            resume()
          }
          const receipt = await sending
          const original = await b.result(list, {})
          const [retained] = original.experts
          assert(retained)
          expect(original.experts).toHaveLength(1)
          expect(retained.expertId).toBe(target.expertId)
          expect((await b.result(candidates, {})).items).toEqual([other])
          expect((await b.call(write, competing)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          expect(first.calls()).toBe(0)
          second.assertDiscoveredOnce()

          // 第一张新 Card 通过后，原目录中的第二张失败。整批都不能发布。
          second.invalid(true)
          const adding = {
            ...competing,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: receipt.discoveryId,
          }
          expect((await b.call(write, adding)).error.data).toMatchObject({
            code: 'HOST_UNAVAILABLE',
          })
          first.assertDiscoveredOnce()
          expect(second.calls()).toBe(2)
          expect(records(path)).toHaveLength(1)
          expect(await a.result(read, selected)).toEqual({ receipt })
          expect(await a.result(read, adding)).toEqual({ receipt: null })
          expect(await a.result(list, {})).toEqual(original)
          const again = await a.result(candidates, {})
          expect(again.items).toEqual([other])
          second.invalid(false)
          await a.result(write, {
            ...other,
            requestId: crypto.randomUUID(),
            afterDiscoveryId: again.discoveryId,
          })
          const updated = await b.result(list, {})
          expect(updated.catalogRevision).toBe(original.catalogRevision + 1)
          expect(updated.experts).toHaveLength(2)
          expect(updated.experts).toContainEqual(retained)
          expect((await a.result(candidates, {})).items).toEqual([])
          expect(records(path)).toHaveLength(2)
          expect(first.nonDiscovery() + second.nonDiscovery()).toBe(0)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 仅配置候选时零发现，验证失败保留空目录。重试时断开发起页，核对原提交，重启只恢复匹配配置`,
    () =>
      withSqliteFile(async (path) => {
        await using remote = await startNativeExpertFixture(profileBinding)
        const configured = await remote.options()
        const [entry] = configured.experts
        assert(entry)
        const options = { ...configured, experts: [], candidates: [entry] }
        const host = start(path, composition, options)
        const request = {
          expertId: entry.expertId,
          configRevision: entry.configRevision,
          requestId: crypto.randomUUID(),
          afterDiscoveryId: '',
        }
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect()
          const b = await host.connect()
          await host.experts.drain()
          const empty = await a.result(list, {})
          expect(empty.experts).toEqual([])
          const initial = await b.result(candidates, {})
          await a.result(refresh, { afterDiscoveryId: initial.discoveryId })
          await host.experts.drain()
          request.afterDiscoveryId = (
            await a.result(candidates, {})
          ).discoveryId
          expect(remote.calls()).toBe(0)
          const failed = { ...request, requestId: crypto.randomUUID() }
          remote.invalid(true)
          expect((await a.call(write, failed)).error.data).toMatchObject({
            code: 'HOST_UNAVAILABLE',
          })
          expect(await a.result(read, failed)).toEqual({ receipt: null })
          expect(await b.result(list, {})).toEqual(empty)
          expect(records(path)).toHaveLength(0)
          remote.assertDiscoveredOnce()
          expect((await a.call(write, failed)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          const next = await a.result(candidates, {})
          expect(next.items).toEqual(initial.items)
          expect(next.discoveryId).not.toBe(failed.afterDiscoveryId)
          request.afterDiscoveryId = next.discoveryId
          remote.invalid(false)
          const resume = remote.holdDiscovery()
          const writing = a.result(write, request).catch(() => null)
          try {
            await b.waitFor(() => remote.calls() === 2 || undefined)
            await a.disconnect()
            expect(await writing).toBeNull()
            expect((await b.result(watch, {})).status).toBe('discovering')
            expect((await b.result(candidates, {})).discovering).toBe(true)
          } finally {
            resume()
          }
          const status = await b.result(read, request)
          expect(status.receipt?.requestId).toBe(request.requestId)
          expect((await b.result(list, {})).experts[0]?.expertId).toBe(
            entry.expertId,
          )
          expect(
            await b.result(read, {
              ...request,
              requestId: crypto.randomUUID(),
            }),
          ).toEqual({ receipt: null })
          expect(records(path)).toHaveLength(1)
          expect(remote.calls()).toBe(2)
        } finally {
          await host.close()
        }
        const moved = {
          ...entry,
          cardUrl: new URL('/private', entry.cardUrl).href,
        }
        const revised = { ...entry, configRevision: 'v3' }
        for (const candidate of [moved, revised, entry]) {
          const next = start(path, composition, {
            ...options,
            candidates: [candidate],
          })
          try {
            await next.request(HOST_IPC_HANDSHAKE_METHOD, next.handshake)
            const reader = await next.connect()
            await next.experts.drain()
            const current = await reader.result(candidates, {})
            expect(current.items).toHaveLength(candidate === revised ? 1 : 0)
            expect((await reader.result(list, {})).experts).toHaveLength(
              candidate === entry ? 1 : 0,
            )
            if (candidate === entry) {
              expect(
                (await reader.result(read, request)).receipt?.requestId,
              ).toBe(request.requestId)
            } else {
              expect(
                (await reader.call(read, request)).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
              if (candidate === revised)
                expect(
                  (
                    await reader.call(write, {
                      ...request,
                      configRevision: 'v3',
                      afterDiscoveryId: current.discoveryId,
                    })
                  ).error.data,
                ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
            }
            expect(remote.calls()).toBe(candidate === entry ? 3 : 2)
          } finally {
            await next.close()
          }
        }
        expect(remote.nonDiscovery()).toBe(0)
        expect(owner(path)).toBeNull()
      }),
    15000,
  )
}
