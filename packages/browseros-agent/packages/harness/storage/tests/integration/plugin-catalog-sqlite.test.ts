import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import type { CatalogPlugin } from '@browseros/harness-protocol/app/plugins'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createPluginCatalog } from '../../../boot/src/catalog/plugin-catalog'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { registerPluginTool } from '../../../cordis/src/bindings/tool-registration'
import { defineStaticPlugin } from '../../../cordis/src/loader/static-plugins'
import { TOOL_REGISTRY_SERVICE } from '../../../cordis/src/services/tool-registry-service'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const hostEpoch = 'plugin-catalog-sqlite'
const publication = {
  pluginId: 'bundled-probe',
  version: '1.0.0',
  apiVersion: 1 as const,
  displayName: 'Bundled probe',
  ownerId: 'private-probe-owner',
}

function wireOptions() {
  return {
    hostEpoch,
    port: 0,
    serverInfo: { name: 'plugin-catalog', version: '1' },
    allowedOrigins: [origin],
    maxConnections: 3,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 正式 Client 读取按主体授权的目录并跟随原工具撤销`,
    () =>
      withSqliteFile(async (path) => {
        const f = loopFixture(
          path,
          modelFixture(),
          true,
          undefined,
          hostEpoch,
          composition === 'static' ? 'static' : 'plugin',
        )
        const sameProfile = { ...f.own, subjectId: 'same-profile-guest' }
        const { registry, definition, implementation } = f.tool
        const tool = {
          ...definition,
          toolName: 'probe-tool',
          ownerId: publication.ownerId,
          scopeId: 'private-probe-scope',
          description: 'private-tool-description',
        }
        const { ownerId, scopeId, ...toolMetadata } = tool
        const register = () => registry.register(tool, implementation)
        let retire: () => void | Promise<void> = () => {
          throw new Error('缺少原工具 owner')
        }
        const installer = toolPlugin(f)
        const probe = defineStaticPlugin({
          id: publication.pluginId,
          schema: { parse: () => null },
          inject: [TOOL_REGISTRY_SERVICE],
          apply(ctx, _config, owner) {
            registerPluginTool(ctx, owner, toolMetadata, implementation)
            retire = async () => {
              await ctx.fiber.dispose()
            }
          },
        })
        if (composition === 'static') retire = register().dispose

        let canRead = true
        let visible = true
        let discloseTool = true
        const catalog = createPluginCatalog({
          hostEpoch,
          registry,
          canReadPlugin: ({ authorization }) =>
            visible && authorization.policyRevision === 'policy-1',
          canReadTool: ({ principal }) =>
            discloseTool && principal.subjectId !== sameProfile.subjectId,
        })
        const callerAccess = createCallerAccess(
          hostEpoch,
          async ({ caller, operation, access }, options) => {
            expect(options?.signal).toBeInstanceOf(AbortSignal)
            expect(operation).toEqual({
              method: 'plugins/snapshot',
              target: {},
            })
            expect(access).toBe('read')
            return caller.type === 'connection' && canRead
              ? {
                  allowed: true,
                  authorization: scope(hostEpoch, 'read').authorization,
                }
              : { allowed: false }
          },
        )
        const transport = createHarnessWebSocket({
          ...wireOptions(),
          authenticate: (request) => {
            switch (request.headers.get('authorization')) {
              case 'Bearer owner':
                return f.own
              case 'Bearer guest':
                return f.guest
              case 'Bearer observer':
                return sameProfile
              default:
                return null
            }
          },
        })
        const host = await createHostLifecycle({
          bootstrap: {
            ...f.options,
            pluginCatalog: catalog,
            core: { ...f.options.core, callerAccess },
          },
          controlPlane: transport,
          startupRollbackTimeoutMs: 5000,
          ...(composition === 'static'
            ? { composition }
            : {
                composition,
                plugins: {
                  ...installer,
                  catalog: [...installer.catalog, probe],
                  beforeCore: [
                    ...installer.beforeCore,
                    { id: probe.id, ownerId, scopeId, config: null },
                  ],
                },
              }),
        })
        const cleanup: Array<() => Promise<void>> = []
        try {
          const descriptor = registry.find(scopeId, tool.toolName)
          if (!descriptor) throw new Error('缺少原工具注册')
          const original = { ...publication, tools: [descriptor] }
          catalog.publish(f.own.profileId, 1, [original])
          catalog.publish(f.guest.profileId, 7, [
            { ...original, pluginId: 'guest-probe' },
          ])
          await host.start()
          const url = transport.url()
          if (!url) throw new Error('缺少正式 Client 地址')
          const [owner, guest, observer] = (
            ['owner', 'guest', 'observer'] as const
          ).map((identity) => {
            const wire = connectWire(url, `Bearer ${identity}`)
            cleanup.push(wire.close)
            return wire
          })
          if (!owner || !guest || !observer) throw new Error('缺少测试主体')
          await Promise.all([
            owner.initialize(),
            guest.initialize(),
            observer.initialize(),
          ])
          const view = await owner.result('plugins/snapshot', {})
          const publicPlugin: CatalogPlugin = {
            pluginId: 'bundled-probe',
            version: '1.0.0',
            apiVersion: 1,
            displayName: 'Bundled probe',
            contributions: [
              { kind: 'tool', toolName: 'probe-tool', revision: tool.revision },
            ],
          }
          expect(view).toEqual({ catalogRevision: 1, plugins: [publicPlugin] })
          expect(await guest.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 7,
            plugins: [{ ...publicPlugin, pluginId: 'guest-probe' }],
          })
          expect(await observer.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 1,
            plugins: [{ ...publicPlugin, contributions: [] }],
          })

          expect(() =>
            catalog.publish(f.own.profileId, 2, [
              original,
              { ...original, pluginId: 'invalid' },
            ]),
          ).toThrow()
          expect(await owner.result('plugins/snapshot', {})).toEqual(view)
          discloseTool = false
          expect(await owner.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 1,
            plugins: [{ ...publicPlugin, contributions: [] }],
          })
          discloseTool = true
          visible = false
          expect(await owner.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 1,
            plugins: [],
          })
          visible = true
          canRead = false
          expect(
            (await owner.call('plugins/snapshot', {})).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          canRead = true

          await retire()
          expect(
            registry.resolve(scopeId, descriptor.reference),
          ).toBeUndefined()
          expect(await owner.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 2,
            plugins: [],
          })
          expect(await guest.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 8,
            plugins: [],
          })
          const replacement = register()
          cleanup.push(async () => {
            replacement.dispose()
          })
          expect(await owner.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 2,
            plugins: [],
          })
          expect(() =>
            catalog.publish(f.own.profileId, 3, [original]),
          ).toThrow()
          catalog.publish(f.own.profileId, 3, [
            { ...original, tools: [replacement.descriptor] },
          ])
          await owner.disconnect()
          await owner.initialize()
          expect(await owner.result('plugins/snapshot', {})).toEqual({
            catalogRevision: 3,
            plugins: [publicPlugin],
          })

          using db = new Database(path, { readonly: true })
          expect(
            db.query('SELECT count(*) AS count FROM harness_events').get(),
          ).toEqual({ count: 0 })
          expect(db.query('PRAGMA user_version').get()).toEqual({
            user_version: 12,
          })
        } finally {
          try {
            await Promise.all(cleanup.map((close) => close()))
          } finally {
            expect(
              await host.shutdown({
                deadlineAt: Date.now() + 8000,
                signal: AbortSignal.timeout(8000),
              }),
            ).toMatchObject({ status: 'stopped' })
          }
        }
      }),
    20_000,
  )
}

test(
  '未装配插件目录的 Host 公开明确的能力不可用结果',
  () =>
    withSqliteFile(async (path) => {
      const f = loopFixture(path, modelFixture(), true, undefined, hostEpoch)
      const transport = createHarnessWebSocket({
        ...wireOptions(),
        authenticate: () => f.own,
      })
      const host = await createHostLifecycle({
        bootstrap: f.options,
        controlPlane: transport,
        startupRollbackTimeoutMs: 5000,
      })
      let wire: ReturnType<typeof connectWire> | undefined
      try {
        await host.start()
        const url = transport.url()
        if (!url) throw new Error('缺少正式 Client 地址')
        wire = connectWire(url, 'Bearer owner')
        await wire.initialize()
        expect(
          (await wire.call('plugins/snapshot', {})).error.data,
        ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
      } finally {
        await wire?.close()
        expect(
          await host.shutdown({
            deadlineAt: Date.now() + 8000,
            signal: AbortSignal.timeout(8000),
          }),
        ).toMatchObject({ status: 'stopped' })
      }
    }),
  14_000,
)
