import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { PluginMutationSchema } from '@browseros/harness-protocol/app/plugins'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import {
  readNativeProductPlugins,
  resolveNativePluginPolicy,
} from '../../../../../apps/server/src/harness/native-product-plugin-config'
import { ledger } from '../acceptance/sidebar-thread-history'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { startBrowserPresetProvider } from '../fixtures/deepseek-sse'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { changePlugin, seedNativePlugins } from '../fixtures/native-plugins'

type Panel = Awaited<ReturnType<ReturnType<typeof startProduct>['connect']>>
const settings = (wire: Panel) => wire.result('plugins/settings/read', {})
const snapshot = (wire: Panel) => wire.result('plugins/snapshot', {})
async function watch(wire: Panel) {
  expect(await wire.result('service/catalog/watch', {})).toEqual({
    status: 'watching',
  })
}
async function notified(wire: Panel, status: string) {
  await wire.waitFor(() =>
    wire.frames.find(
      (v) =>
        'method' in v &&
        v.method === 'service/catalog/changed' &&
        JSON.stringify(v).includes(status),
    ),
  )
}
async function stable(wire: Panel) {
  const limit = AbortSignal.timeout(5000)
  for (;;) {
    limit.throwIfAborted()
    const value = await settings(wire)
    if (value.entries[0]?.phase !== 'draining') return value
    await Bun.sleep(10)
  }
}
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 已指定但不可用的插件清单保持展示受管，拒绝回退到静态绑定`,
    () =>
      withSqliteFile(async (path) => {
        const file = `${path}.plugins.json`
        const env = { HARNESS_NATIVE_PLUGINS_CONFIG: file }
        expect(await resolveNativePluginPolicy({}, profileBinding)).toEqual({})
        expect(await resolveNativePluginPolicy(env, profileBinding)).toEqual({
          plugins: null,
        })
        await Bun.write(
          file,
          JSON.stringify({
            ...profileBinding,
            subjectId: 'another-subject',
            revision: 'other',
            client: { enabled: true },
          }),
        )
        expect(await resolveNativePluginPolicy(env, profileBinding)).toEqual({
          plugins: null,
        })
        await Bun.write(file, '{')
        const policy = await resolveNativePluginPolicy(env, profileBinding)
        expect(policy).toEqual({ plugins: null })
        const prepared = prepare(
          path,
          undefined,
          undefined,
          undefined,
          undefined,
          profileBinding,
          policy,
        )
        const host = startProduct(composition, prepared)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const before = ledger(path)
          const wire = await host.connect()
          expect((await wire.initialize()).serverInfo.version).toBe('1+ui.1')
          const command = {
            pluginId: 'browseros.page-outline',
            version: '1',
            side: 'host',
            enabled: true,
            configRevision: 'a'.repeat(64),
            generation: crypto.randomUUID(),
            expectedRevision: 0,
            clientRequestId: crypto.randomUUID(),
          } as const
          const binding = {
            ...command,
            clientRequestId: crypto.randomUUID(),
            side: 'client',
            pluginId: 'browseros.reports',
            expertId: 'reports',
            expertRevision: crypto.randomUUID(),
            registration: 'b'.repeat(64),
            catalogRevision: 1,
            slot: 'sidebar.expert-result',
            key: 'reports.text',
            schemaVersion: 1,
          } as const
          for (const [method, params] of [
            ['plugins/snapshot', {}],
            ['plugins/settings/read', {}],
            ['ui/contributions/read', {}],
            ['plugins/enabled/set', command],
            ['ui/presentation/set', binding],
            ['plugins/mutation/read', command],
            ['plugins/mutation/read', binding],
          ] as const) {
            expect((await wire.call(method, params)).error.data).toMatchObject({
              code: 'PERMISSION_DENIED',
            })
          }
          expect(ledger(path)).toEqual(before)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )
  test(
    `${composition} 仅插件目录双页签名读取、缺依赖、跨主体拒绝、撤权与资源释放`,
    () =>
      withSqliteFile(async (path) => {
        const fixture = await seedNativePlugins(path, profileBinding, {
          outline: { enabled: true },
        })
        expect(
          await readNativeProductPlugins(fixture.environment, {
            ...profileBinding,
            subjectId: 'other',
          }),
        ).toBeUndefined()
        const plugins = await fixture.options()
        const prepared = prepare(
          path,
          undefined,
          undefined,
          undefined,
          undefined,
          profileBinding,
          { plugins },
        )
        const host = startProduct(composition, prepared)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const before = ledger(path)
          const a = await host.connect(),
            b = await host.connect()
          for (const wire of [a, b]) {
            expect((await wire.initialize()).serverInfo.version).toBe('1')
            await watch(wire)
            const list = await settings(wire)
            expect(list.entries).toMatchObject([
              { phase: 'blocked', enabled: true, canChange: false },
            ])
            expect(await snapshot(wire)).toEqual({
              catalogRevision: 0,
              plugins: [],
            })
            for (const method of [
              'plugins/enabled/set',
              'plugins/mutation/read',
            ] as const)
              expect(
                (await wire.call(method, changePlugin(list))).error.data,
              ).toMatchObject({ code: 'PERMISSION_DENIED' })
          }
          expect(await settings(a)).toEqual(await settings(b))
          await fixture.revoke()
          for (const wire of [a, b]) {
            await notified(wire, 'unavailable')
            for (const method of [
              'plugins/settings/read',
              'plugins/snapshot',
            ] as const)
              expect((await wire.call(method, {})).error.data).toMatchObject({
                code: 'PERMISSION_DENIED',
              })
            expect(JSON.stringify(wire.frames)).not.toMatch(
              /modulePath|scopeId|ownerId|registrationId|HARNESS_NATIVE|127\.0\.0\.1/,
            )
            expect(Math.max(...wire.sizes)).toBeLessThanOrEqual(8192)
          }
          expect(ledger(path)).toEqual(before)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    20000,
  )
  test(
    `${composition} Host 原请求竞争、实例撤下、旧代失效、重启换票及配置换版`,
    () =>
      withSqliteFile(async (path) => {
        const fixture = await seedNativePlugins(path, profileBinding, {
          outline: { manage: true, discover: true, execute: true },
        })
        const provider = await startBrowserPresetProvider(path)
        using _server = provider.server
        async function launch() {
          const plugins = await fixture.options()
          const prepared = prepare(
            path,
            undefined,
            undefined,
            undefined,
            provider.config,
            profileBinding,
            { plugins },
          )
          const directory = prepared.product.bootstrap.serviceSources?.plugins
          assert(directory)
          const host = startProduct(composition, prepared)
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          return { host, directory }
        }
        const { host, directory } = await launch()
        let saved: ReturnType<typeof changePlugin> | undefined
        let old: string | undefined
        const before = ledger(path)
        try {
          const a = await host.connect(),
            b = await host.connect()
          await watch(a)
          await watch(b)
          const initial = await settings(a)
          expect(initial.entries).toMatchObject([
            { enabled: false, phase: 'disabled', canChange: true },
          ])
          expect(directory.selected()).toBeUndefined()
          const enable = changePlugin(initial)
          for (const mutation of [
            { pluginId: 'core' },
            { version: '2' },
            { side: 'client' as const },
            { generation: crypto.randomUUID() },
            { configRevision: 'a'.repeat(64) },
            { expectedRevision: 1 },
          ]) {
            expect(
              (await a.call('plugins/enabled/set', { ...enable, ...mutation }))
                .error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          }
          const cmds = [enable, changePlugin(initial)]
          const applied = await Promise.all(
            [a, b].map(async (wire, i) => {
              const command = cmds[i]
              assert(command)
              try {
                return await wire.result('plugins/enabled/set', command)
              } catch (error) {
                expect(error).toMatchObject({
                  data: { code: 'STALE_RESOURCE' },
                })
              }
            }),
          )
          expect(applied.filter(Boolean)).toHaveLength(1)
          const receipt = applied.find(Boolean)
          assert(receipt)
          for (const wire of [a, b]) await notified(wire, 'changed')
          expect(receipt.revision).toBe(1)
          const first = directory.selected()
          assert(first)
          expect(
            await b.result('plugins/enabled/set', receipt.request),
          ).toEqual(receipt)
          expect(directory.selected()).toEqual(first)
          const active = await settings(b)
          expect(active.entries).toMatchObject([
            { enabled: true, phase: 'active' },
          ])
          expect(await snapshot(a)).toMatchObject({
            catalogRevision: active.catalogRevision,
            plugins: [
              {
                pluginId: enable.pluginId,
                contributions: [{ toolName: 'page_outline' }],
              },
            ],
          })
          for (const method of [
            'plugins/enabled/set',
            'plugins/mutation/read',
          ] as const)
            expect(
              (await a.call(method, { ...receipt.request, enabled: false }))
                .error.data,
            ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          const off = changePlugin(active)
          expect((await a.result('plugins/enabled/set', off)).revision).toBe(2)
          expect(directory.selected()).toBeUndefined()
          expect((await snapshot(b)).plugins).toHaveLength(0)
          const next = await stable(b)
          expect(next.entries[0]?.phase).toBe('disabled')
          expect(next.catalogRevision).toBeGreaterThan(active.catalogRevision)
          saved = changePlugin(next)
          expect((await b.result('plugins/enabled/set', saved)).revision).toBe(
            3,
          )
          const second = directory.selected()
          assert(second)
          expect(second.instance).not.toBe(first.instance)
          expect(second.reference).not.toEqual(first.reference)
          old = second.instance
          expect(
            (await b.result('plugins/mutation/read', off)).receipt?.revision,
          ).toBe(2)
          expect(
            (
              await b.result('plugins/mutation/read', {
                ...off,
                clientRequestId: crypto.randomUUID(),
              })
            ).receipt,
          ).toBeNull()
        } finally {
          await host.close()
        }
        expect(directory.selected()).toBeUndefined()
        expect(owner(path)).toBeNull()
        assert(saved && old)
        for (const same of [true, false]) {
          if (!same) await fixture.revoke()
          const restored = await launch()
          try {
            const wire = await restored.host.connect()
            const value = await settings(wire)
            expect(value.revision).toBe(same ? 3 : 0)
            expect(value.entries[0]?.enabled).toBe(same)
            expect(!!restored.directory.selected()).toBe(same)
            expect(restored.directory.selected()?.instance).not.toBe(old)
            expect(
              (await wire.result('plugins/mutation/read', saved)).receipt,
            ).toEqual({ request: saved, revision: 3 })
            expect(
              (
                await wire.call('plugins/enabled/set', {
                  ...changePlugin(value),
                  generation: saved.generation,
                })
              ).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            expect(ledger(path)).toEqual(before)
            expect(provider.received).toHaveLength(0)
          } finally {
            await restored.host.close()
          }
          expect(owner(path)).toBeNull()
        }
      }),
    30000,
  )
}

for (const from of ['static', 'cordis'] as const) {
  for (const point of ['before', 'committed', 'published']) {
    test(
      `${from} ${point} 设置写入时进程硬退出，异装配只读恢复原请求`,
      () =>
        withSqliteFile(async (path) => {
          const script = fileURLToPath(
            new URL('../fixtures/plugin-crash-child.ts', import.meta.url),
          )
          const child = Bun.spawn(
            [process.execPath, script, path, from, point],
            { stdout: 'ignore', stderr: 'pipe' },
          )
          const timer = setTimeout(() => child.kill('SIGKILL'), 16000)
          try {
            const [code, error] = await Promise.all([
              child.exited,
              new Response(child.stderr).text(),
            ])
            assert.equal(code, 87, error)
          } finally {
            clearTimeout(timer)
          }
          const { hostEpoch, pid, change } = await Bun.file(
            `${path}.pending`,
          ).json()
          expect(pid).toBe(child.pid)
          expect(owner(path)).toBe(hostEpoch)
          const command = PluginMutationSchema.parse(change)
          const plugins = await readNativeProductPlugins(
            { HARNESS_NATIVE_PLUGINS_CONFIG: `${path}.plugins.json` },
            profileBinding,
          )
          assert(plugins)
          const provider = await startBrowserPresetProvider(path)
          using _server = provider.server
          const prepared = prepare(
            path,
            undefined,
            undefined,
            undefined,
            provider.config,
            profileBinding,
            { plugins },
          )
          const { bootstrap } = prepared.product
          let checks = 0
          const host = startProduct(from === 'static' ? 'cordis' : 'static', {
            ...prepared,
            product: {
              ...prepared.product,
              bootstrap: {
                ...bootstrap,
                storage: {
                  ...bootstrap.storage,
                  async verifyPreviousHost(previous) {
                    checks++
                    return (
                      child.exitCode === 87 &&
                      previous.hostEpoch === hostEpoch &&
                      previous.generation === 1n
                    )
                  },
                },
              },
            },
          })
          try {
            await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
            const panel = await host.connect()
            const applied = point !== 'before'
            expect(checks).toBe(1)
            expect((await settings(panel)).revision).toBe(applied ? 1 : 0)
            expect((await snapshot(panel)).plugins).toHaveLength(
              applied ? 1 : 0,
            )
            expect(
              await panel.result('plugins/mutation/read', command),
            ).toEqual({
              receipt: applied ? { request: command, revision: 1 } : null,
            })
            expect(provider.received).toHaveLength(0)
          } finally {
            await host.close()
          }
          expect(owner(path)).toBeNull()
        }),
      30000,
    )
  }
}

test(
  '仅目录、无观察和工具发现时保留获准条目，不能据插件名获知或执行工具',
  () =>
    withSqliteFile(async (path) => {
      const fixture = await seedNativePlugins(path, profileBinding, {
        observe: false,
        outline: { enabled: true },
      })
      const provider = await startBrowserPresetProvider(path)
      using _server = provider.server
      const prepared = prepare(
        path,
        undefined,
        undefined,
        undefined,
        provider.config,
        profileBinding,
        { plugins: await fixture.options() },
      )
      const directory = prepared.product.bootstrap.serviceSources?.plugins
      assert(directory)
      const host = startProduct('static', prepared)
      try {
        await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
        const panel = await host.connect()
        expect(
          (await panel.call('service/catalog/watch', {})).error.data,
        ).toMatchObject({ code: 'PERMISSION_DENIED' })
        expect((await settings(panel)).observable).toBe(false)
        expect((await snapshot(panel)).plugins).toMatchObject([
          { pluginId: 'browseros.page-outline', contributions: [] },
        ])
        expect(directory.selected()).toBeUndefined()
        expect(directory.readable()).toBe(false)
      } finally {
        await host.close()
      }
      expect(owner(path)).toBeNull()
    }),
  20000,
)
