import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { PresentationChange } from '@browseros/harness-protocol/app/plugins'
import type { UiContributions } from '@browseros/harness-protocol/app/ui-contributions'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { ledger } from '../acceptance/sidebar-thread-history'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { changePlugin, seedNativePlugins } from '../fixtures/native-plugins'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const list = 'ui/contributions/read'
const write = 'ui/presentation/set'
const read = 'plugins/mutation/read'
const settings = 'plugins/settings/read'
const client = { enabled: true, manage: true, bind: true }

function target(
  data: UiContributions,
  key = 'reports.text',
  enabled = true,
): PresentationChange {
  const m = data.modules.find((row) => row.key === key)
  assert(m)
  const e = data.experts.find((entry) => entry.expertId === m.expertId)
  assert(e)
  const { expertRevision, registration } = e
  const { apiVersion: _, ...entry } = m
  return {
    ...entry,
    side: 'client',
    clientRequestId: crypto.randomUUID(),
    expertRevision,
    registration,
    configRevision: data.configRevision,
    catalogRevision: data.catalogRevision,
    expectedRevision: data.revision,
    enabled,
  }
}
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 运行中注册与原版本展示绑定，重启恢复配置和回执，旧展示不自动授予新专家`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(
          profileBinding,
          'candidate',
          undefined,
          undefined,
          'reports',
        )
        const fixture = await seedNativePlugins(path, profileBinding, {
          client,
          outline: { manage: true },
        })
        async function start() {
          const prepared = prepare(
            path,
            await server.options(),
            undefined,
            undefined,
            undefined,
            profileBinding,
            { plugins: await fixture.options() },
          )
          const host = startProduct(composition, prepared)
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          await prepared.product.bootstrap.experts?.drain()
          return host
        }
        const host = await start()
        let command: PresentationChange
        try {
          const a = await host.connect(),
            b = await host.connect()
          const before = ledger(path)
          expect((await a.result(list, {})).experts).toEqual([])
          await b.result('service/catalog/watch', {})
          const { discoveryId } = await a.result(
            'agent/expert/candidates/read',
            {},
          )
          const registration = await a.result('agent/expert/register', {
            expertId: 'reports',
            configRevision: 'v1',
            requestId: crypto.randomUUID(),
            afterDiscoveryId: discoveryId,
          })
          await b.waitFor(() =>
            b.frames.find((f) => f.method === 'service/catalog/changed'),
          )
          const data = await b.result(list, {})
          expect(data.experts).toHaveLength(1)
          expect(data.experts[0]?.bindings).toEqual([])
          expect(data.experts[0]?.registration).not.toEqual(
            registration.discoveryId,
          )
          command = target(data)
          for (const patch of [
            { expertId: 'support' },
            { expertRevision: crypto.randomUUID() },
            { registration: 'e'.repeat(64) },
            { key: 'support.answer' },
            { schemaVersion: 2 },
            { generation: crypto.randomUUID() },
            { catalogRevision: data.catalogRevision + 1 },
            { expectedRevision: 1 },
            { configRevision: 'f'.repeat(64) },
            { version: '2' },
            { slot: 'sidebar.expert-tabs' as const },
          ]) {
            expect(
              (await b.call(write, { ...command, ...patch })).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          }
          expect(await b.result(read, command)).toEqual({ receipt: null })
          const initial = await b.result(settings, {})
          const receipt = await a.result(write, command)
          expect((await b.result(read, command)).receipt).toEqual(receipt)
          expect(await b.result(write, command)).toEqual(receipt)
          expect(
            (await a.call(write, { ...command, enabled: false })).error.data,
          ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          const bound = await a.result(list, {})
          expect(bound.experts[0]?.bindings).toMatchObject([
            { key: 'reports.text', expertRevision: command.expertRevision },
          ])
          const tabs = target(bound, 'skills')
          const step = await b.result(write, tabs)
          expect(step.revision).toBe(2)
          const both = await a.result(list, {})
          expect(both.experts[0]?.bindings).toHaveLength(2)
          await a.result(write, target(both, 'skills', false))
          expect((await b.result(list, {})).experts[0]?.bindings).toHaveLength(
            1,
          )
          const next = await a.result(settings, {})
          expect(initial.entries[0]).toEqual(next.entries[0])
          const disable = changePlugin(next, 1)
          await a.result('plugins/enabled/set', disable)
          const disabled = await b.result(list, {})
          expect(disabled.modules[0]?.enabled).toBe(false)
          expect(disabled.experts[0]?.bindings).toHaveLength(1)
          expect(disabled.modules[0]?.generation).not.toBe(command.generation)
          expect(ledger(path)).toEqual(before)
          expect(server.nonDiscovery()).toBe(0)
          for (const panel of [a, b]) {
            expect(Math.max(...panel.sizes)).toBeLessThanOrEqual(8192)
            expect(JSON.stringify(panel.frames)).not.toMatch(
              /HARNESS_NATIVE|127\.0\.0\.1|modulePath|endpointUrl|credentialRef/,
            )
          }
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        const second = await start()
        try {
          const a = await second.connect()
          const current = await a.result(list, {})
          expect(current.revision).toBe(4)
          expect(current.experts[0]?.registration).toBe(command.registration)
          expect(current.experts[0]?.expertRevision).not.toBe(
            command.expertRevision,
          )
          expect(current.experts[0]?.bindings).toEqual([])
          expect(current.modules[0]?.enabled).toBe(false)
          expect((await a.result(read, command)).receipt?.revision).toBe(1)
          expect(
            (
              await a.call(write, {
                ...command,
                expectedRevision: 4,
                clientRequestId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          await a.result(
            'plugins/enabled/set',
            changePlugin(await a.result(settings, {}), 1),
          )
          const fresh = target(await a.result(list, {}))
          await a.result(write, fresh)
          await a.result('service/catalog/watch', {})
          await fixture.revoke()
          await a.waitFor(() =>
            a.frames.find(
              (f) =>
                f.method === 'service/catalog/changed' &&
                JSON.stringify(f).includes('unavailable'),
            ),
          )
          for (const [method, params] of [
            [list, {}],
            [write, command],
            [read, command],
          ] as const) {
            expect((await a.call(method, params)).error.data).toMatchObject({
              code: 'PERMISSION_DENIED',
            })
          }
          using db = new Database(path, { readonly: true })
          expect(
            db.query('SELECT count(*) AS n FROM harness_plugin_settings').get(),
          ).toEqual({ n: 6 })
        } finally {
          await second.close()
        }
        expect(owner(path)).toBeNull()
      }),
    20000,
  )

  test(
    `${composition} 只读展示与设置权互不推导，目录刷新换版不借用旧绑定`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(
          profileBinding,
          'preset',
          undefined,
          undefined,
          'reports',
        )
        const fixture = await seedNativePlugins(path, profileBinding, {
          client: { enabled: true, bind: true },
        })
        const prepared = prepare(
          path,
          await server.options(),
          undefined,
          undefined,
          undefined,
          profileBinding,
          { plugins: await fixture.options() },
        )
        const host = startProduct(composition, prepared)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          await prepared.product.bootstrap.experts?.drain()
          const a = await host.connect()
          const data = await a.result(list, {})
          const request = target(data)
          const cmd = changePlugin(await a.result(settings, {}))
          expect(
            (await a.call('plugins/enabled/set', cmd)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          await a.result(write, request)
          server.update('new')
          const { discoveryId } = await a.result(
            'agent/expert/settings/read',
            {},
          )
          await a.result('agent/discovery/refresh', {
            afterDiscoveryId: discoveryId,
          })
          await prepared.product.bootstrap.experts?.drain()
          const current = await a.result(list, {})
          expect(current.experts[0]?.expertRevision).not.toBe(
            request.expertRevision,
          )
          expect(current.experts[0]?.bindings).toHaveLength(0)
          expect((await a.result(read, request)).receipt?.revision).toBe(1)
          expect(server.nonDiscovery()).toBe(0)
        } finally {
          await host.close()
        }
      }),
    20000,
  )
}
