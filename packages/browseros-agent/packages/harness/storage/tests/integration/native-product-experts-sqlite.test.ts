import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { PassThrough, Writable } from 'node:stream'
import { NATIVE_CLIENT_CONNECT } from '@browseros/harness-protocol/native/client-connection'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { expertId } from '../fixtures/expert-catalog'
import {
  extensionId,
  owner,
  prepare,
  profileBinding,
  start,
} from '../fixtures/native-expert-host'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 签名启停按原配置提交一次，重启恢复，切断在途发现且保留另一专家`,
    () =>
      withSqliteFile(async (path) => {
        await using primary = await startNativeExpertFixture(profileBinding)
        await using secondary = await startNativeExpertFixture(profileBinding)
        const options = await primary.options(secondary)
        const read = 'agent/expert/settings/read'
        const set = 'agent/expert/enabled/set'
        const list = 'agent/list'
        const watch = 'agent/discovery/watch'
        const refresh = 'agent/discovery/refresh'
        const first = start(path, composition, options)
        let oldBatch = ''
        try {
          await first.request(HOST_IPC_HANDSHAKE_METHOD, first.handshake)
          const left = await first.connect()
          const right = await first.connect()
          await first.experts.drain()
          const original = await left.result(list, {})
          const current = await right.result(read, {})
          expect(original.experts).toHaveLength(2)
          const retained = original.experts[1]
          assert(retained)
          expect(current.items).toEqual([
            { expertId, configRevision: 'v1', revision: 0, enabled: true },
            {
              expertId: 'second-expert',
              configRevision: 'v2',
              revision: 0,
              enabled: true,
            },
          ])
          const disable = {
            expertId,
            configRevision: 'v1',
            expectedRevision: 0,
            afterDiscoveryId: current.discoveryId,
            enabled: false,
          }
          for (const extra of [
            { expertId: 'unknown' },
            { configRevision: 'v2' },
            { expectedRevision: 1 },
            { enabled: true },
            { afterDiscoveryId: crypto.randomUUID() },
          ])
            expect(
              (await left.call(set, { ...disable, ...extra })).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          const [receipt, duplicate] = await Promise.all([
            left.result(set, disable),
            right.result(set, disable),
          ])
          expect(duplicate).toEqual(receipt)
          expect(receipt).toMatchObject({
            expertId,
            configRevision: 'v1',
            enabled: false,
            revision: 1,
            previousDiscoveryId: current.discoveryId,
          })
          expect(await right.result(set, disable)).toEqual(receipt)
          expect(
            (
              await left.call(refresh, {
                afterDiscoveryId: current.discoveryId,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(await left.result(list, {})).toEqual({
            ...original,
            catalogRevision: 2,
            experts: [retained],
          })
          expect(await right.result(watch, {})).toMatchObject({
            discoveryId: receipt.discoveryId,
            status: 'ready',
            catalogRevision: 2,
          })
          const rediscovered = await left.result(refresh, {
            afterDiscoveryId: receipt.discoveryId,
          })
          await first.experts.drain()
          expect((await right.result(list, {})).experts).toEqual([retained])
          primary.assertDiscoveredOnce()
          expect(secondary.authenticated()).toBe(2)
          const resume = {
            ...disable,
            afterDiscoveryId: rediscovered.discoveryId,
            expectedRevision: 1,
            enabled: true,
          }
          const release = primary.holdDiscovery()
          try {
            const [a, b] = await Promise.all([
              left.result(set, resume),
              right.result(set, resume),
            ])
            expect(b).toEqual(a)
            await left.close()
            expect((await right.result(read, {})).items[0]).toMatchObject({
              enabled: true,
              revision: 2,
            })
            expect(await right.result(watch, {})).toMatchObject({
              status: 'discovering',
              discoveryId: a.discoveryId,
            })
            expect((await right.result(list, {})).experts).toEqual([retained])
          } finally {
            release()
          }
          await first.experts.drain()
          const remounted = await first.connect()
          const active = await remounted.result(list, {})
          expect(active.catalogRevision).toBe(3)
          expect(active.experts[0]?.expertId).toBe(expertId)
          expect(active.experts[0]?.expertRevision).not.toBe(
            original.experts[0]?.expertRevision,
          )
          expect(active.experts[1]).toEqual(original.experts[1])
          expect((await remounted.call(set, disable)).error.data).toMatchObject(
            { code: 'STALE_RESOURCE' },
          )
          const hold = primary.holdDiscovery()
          try {
            const batch = await remounted.result(refresh, {
              afterDiscoveryId: (await right.result(read, {})).discoveryId,
            })
            await remounted.waitFor(() =>
              primary.calls() === 3 ? true : undefined,
            )
            expect(await remounted.result(watch, {})).toMatchObject({
              ...batch,
              status: 'discovering',
            })
            const off = await right.result(set, {
              ...disable,
              afterDiscoveryId: batch.discoveryId,
              expectedRevision: 2,
            })
            oldBatch = off.discoveryId
            expect(off.revision).toBe(3)
            await remounted.waitFor(() =>
              remounted.frames.find(
                (frame) => frame.method === 'agent/discovery/changed',
              ),
            )
            expect((await remounted.result(read, {})).items[0]).toMatchObject({
              enabled: false,
              revision: 3,
            })
          } finally {
            hold()
          }
          await first.experts.drain()
          expect(await right.result(watch, {})).toMatchObject({
            status: 'ready',
            catalogRevision: 4,
            discoveryId: oldBatch,
          })
          expect((await right.result(list, {})).experts).toEqual([retained])
          expect(secondary.authenticated()).toBe(3)
        } finally {
          await first.close()
        }
        expect(owner(path)).toBeNull()
        const second = start(path, composition, options)
        try {
          await second.request(HOST_IPC_HANDSHAKE_METHOD, second.handshake)
          const panel = await second.connect()
          await second.experts.drain()
          const restored = await panel.result(read, {})
          expect(restored.items[0]).toEqual({
            expertId,
            configRevision: 'v1',
            enabled: false,
            revision: 3,
          })
          expect(restored.discoveryId).not.toBe(oldBatch)
          expect(
            (await panel.result(list, {})).experts.map((item) => item.expertId),
          ).toEqual(['second-expert'])
          expect(primary.authenticated()).toBe(3)
          expect(secondary.authenticated()).toBe(4)
          const enable = {
            expertId,
            enabled: true,
            configRevision: 'v1',
            expectedRevision: 3,
            afterDiscoveryId: oldBatch,
          }
          expect((await panel.call(set, enable)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          primary.invalid(true)
          const accepted = await panel.result(set, {
            ...enable,
            afterDiscoveryId: restored.discoveryId,
          })
          await second.experts.drain()
          expect(accepted.revision).toBe(4)
          expect(await panel.result(watch, {})).toMatchObject({
            discoveryId: accepted.discoveryId,
            status: 'failed',
            catalogRevision: 1,
          })
          expect(
            (await panel.result(list, {})).experts.map((item) => item.expertId),
          ).toEqual(['second-expert'])
          expect((await panel.result(read, {})).items[0]).toMatchObject({
            enabled: true,
            revision: 4,
          })
          primary.invalid(false)
          await panel.result(refresh, {
            afterDiscoveryId: accepted.discoveryId,
          })
          await second.experts.drain()
          expect((await panel.result(list, {})).experts).toHaveLength(2)
          expect(secondary.authenticated()).toBe(5)
          expect(primary.authenticated()).toBe(5)
        } finally {
          await second.close()
        }
        expect(primary.nonDiscovery() + secondary.nonDiscovery()).toBe(0)
        expect(owner(path)).toBeNull()
        using db = new Database(path, { readonly: true })
        expect(
          db
            .query(
              'SELECT expert_id,config_revision,revision,enabled FROM harness_expert_settings',
            )
            .values(),
        ).toEqual([[expertId, 'v1', 4, 1]])
        expect(db.query('SELECT * FROM harness_threads').all()).toEqual([])
        expect(db.query('SELECT * FROM harness_expert_tasks').all()).toEqual([])
      }),
    15000,
  )

  test(
    `${composition} 首次发现失败时可管理，全部停用后零网络启动，只有原配置生效`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const options = await server.options()
        const read = 'agent/expert/settings/read'
        const set = 'agent/expert/enabled/set'
        server.invalid(true)
        for (const version of [
          'initial',
          'disabled',
          'other',
          'original',
        ] as const) {
          const configRevision = version === 'other' ? 'v3' : 'v1'
          const host = start(path, composition, {
            ...options,
            experts: options.experts.map((expert) => ({
              ...expert,
              configRevision,
            })),
          })
          try {
            await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
            const panel = await host.connect()
            await host.experts.drain()
            const current = await panel.result(read, {})
            const enabled = version === 'initial' || version === 'other'
            expect(current.items).toEqual([
              { expertId, configRevision, enabled, revision: enabled ? 0 : 1 },
            ])
            if (version === 'initial') {
              expect(
                (await panel.result('agent/discovery/watch', {})).status,
              ).toBe('failed')
              const disabled = await panel.result(set, {
                expertId,
                configRevision,
                expectedRevision: 0,
                enabled: false,
                afterDiscoveryId: current.discoveryId,
              })
              await host.experts.drain()
              expect(
                await panel.result('agent/discovery/watch', {}),
              ).toMatchObject({
                discoveryId: disabled.discoveryId,
                status: 'ready',
                catalogRevision: 1,
              })
              server.invalid(false)
            }
            if (!enabled) {
              expect((await panel.result('agent/list', {})).experts).toEqual([])
              await panel.result('agent/discovery/refresh', {
                afterDiscoveryId: current.discoveryId,
              })
              await host.experts.drain()
            }
            expect(server.calls()).toBe(
              version === 'initial' || version === 'disabled' ? 1 : 2,
            )
          } finally {
            await host.close()
          }
        }
        expect(server.nonDiscovery()).toBe(0)
      }),
    15000,
  )

  test(
    `${composition} 签名双面板从失败重试，按原批次合并、断线核对、原子换版并保留最后有效目录`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        server.invalid(true)
        const host = start(path, composition, await server.options())
        const method = 'agent/discovery/watch'
        const changed = 'agent/discovery/changed'
        const refresh = 'agent/discovery/refresh'
        let release = server.holdDiscovery()
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const first = await host.connect()
          const other = await host.connect()
          const initial = await first.result(method, {})
          expect(initial).toMatchObject({
            previousDiscoveryId: null,
            status: 'discovering',
            catalogRevision: 0,
          })
          const retry = { afterDiscoveryId: initial.discoveryId }
          expect((await other.call(refresh, retry)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          release()
          const failure = { ...initial, status: 'failed' } as const
          await first.waitFor(() =>
            first.frames.find((frame) => frame.method === changed),
          )
          expect(await other.result(method, {})).toEqual(failure)
          server.assertDiscoveredOnce()
          server.invalid(false)
          release = server.holdDiscovery()
          const [resumed, duplicate] = await Promise.all([
            first.result(refresh, retry),
            other.result(refresh, retry),
          ])
          expect(resumed).toEqual(duplicate)
          expect(resumed.previousDiscoveryId).toBe(initial.discoveryId)
          const pending = {
            ...resumed,
            status: 'discovering',
            catalogRevision: 0,
          } as const
          expect(await first.result(method, {})).toEqual(pending)
          expect(await other.result(method, {})).toEqual(pending)
          expect(
            await other.result('workspace/read/grant/watch', undefined),
          ).toEqual({ status: 'watching' })
          expect(
            (await other.call('agent/list/watch', {})).error.data,
          ).toMatchObject({ code: 'HOST_UNAVAILABLE' })
          await first.close()
          const panel = await host.connect()
          expect(await panel.result(method, {})).toEqual(pending)
          expect(await panel.result('agent/list', {})).toMatchObject({
            catalogRevision: 0,
            experts: [],
          })
          release()
          const completed = {
            ...resumed,
            status: 'ready',
            catalogRevision: 1,
          } as const
          for (const view of [panel, other]) {
            await view.waitFor(() =>
              view.frames.find((frame) => frame.method === changed),
            )
            expect(
              view.frames.filter((frame) => frame.method === changed),
            ).toEqual([{ jsonrpc: '2.0', method: changed, params: completed }])
            expect(await view.result(method, {})).toEqual(completed)
          }
          expect(
            first.frames.filter((frame) => frame.method === changed),
          ).toHaveLength(1)
          expect(await panel.result(refresh, retry)).toEqual(resumed)
          const old = await other.result('agent/list', {})
          expect(old.experts[0]?.name).toBe('Expert first')
          expect(server.calls()).toBe(2)

          // 相同 Card 换批不换版。再次换版前，旧连接仍能按原授权读取版本 1。
          const same = await panel.result(refresh, {
            afterDiscoveryId: resumed.discoveryId,
          })
          await host.experts.drain()
          expect(await other.result(method, {})).toEqual({
            ...same,
            status: 'ready',
            catalogRevision: 1,
          })
          expect(await panel.result('agent/list', {})).toEqual(old)
          expect((await other.call(refresh, retry)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          server.update('second')
          release = server.holdDiscovery()
          const next = await panel.result(refresh, {
            afterDiscoveryId: same.discoveryId,
          })
          expect(await other.result('agent/list/watch', {})).toEqual({
            status: 'ready',
            catalogRevision: 1,
          })
          expect(await other.result('agent/list', {})).toEqual(old)
          expect(await panel.result(method, {})).toEqual({
            ...next,
            status: 'discovering',
            catalogRevision: 1,
          })
          await panel.close()
          release()
          await host.experts.drain()
          const restored = await host.connect()
          expect(await restored.result(method, {})).toEqual({
            ...next,
            status: 'ready',
            catalogRevision: 2,
          })
          const updated = await other.result('agent/list', {})
          expect(updated.experts[0]?.name).toBe('Expert second')
          expect(updated.experts[0]?.expertRevision).not.toBe(
            old.experts[0]?.expertRevision,
          )
          server.invalid(true)
          const failed = await restored.result(refresh, {
            afterDiscoveryId: next.discoveryId,
          })
          await host.experts.drain()
          expect(await other.result(method, {})).toEqual({
            ...failed,
            status: 'failed',
            catalogRevision: 2,
          })
          expect(await restored.result('agent/list', {})).toEqual(updated)
          expect(await restored.result('agent/list/watch', {})).toEqual({
            status: 'ready',
            catalogRevision: 2,
          })
          for (const secret of [
            server.key,
            server.cardUrl,
            'private-card-metadata',
            'invalid candidate',
          ])
            expect(
              JSON.stringify([other.frames, restored.frames]),
            ).not.toContain(secret)
          expect(server.calls()).toBe(5)
          expect(server.authenticated()).toBe(5)
          expect(server.nonDiscovery()).toBe(0)
        } finally {
          release()
          await host.close()
        }
        expect(owner(path)).toBeNull()
        using db = new Database(path, { readonly: true })
        for (const table of [
          'harness_threads',
          'harness_admissions',
          'harness_tool_invocations',
          'harness_expert_tasks',
        ])
          expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({
            n: 0,
          })
      }),
    15000,
  )

  test(
    `${composition} 握手回执写入失败时不启动发现并释放 writer`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const { product, identity, handshake } = prepare(
          path,
          await server.options(),
        )
        const { expertDiscovery } = product
        assert(expertDiscovery)
        let started = false
        const input = new PassThrough()
        const output = new Writable({
          write(chunk, _encoding, done) {
            const response = JSON.parse(chunk.toString())
            expect(response.result.hostEpoch).toBe(product.bootstrap.hostEpoch)
            done(new Error('handshake output failed'))
          },
        })
        const running = runNativeHost({
          ...product,
          expertDiscovery: {
            ...expertDiscovery,
            start(signal) {
              started = true
              expertDiscovery.start(signal)
            },
          },
          identity,
          input,
          output,
          createHost: (boot) => createHostLifecycle({ ...boot, composition }),
        })
        const request = {
          jsonrpc: '2.0',
          id: 'handshake',
          method: HOST_IPC_HANDSHAKE_METHOD,
          params: handshake,
        }
        input.write(`${JSON.stringify(request)}\n`)
        await expect(running).rejects.toThrow('handshake output failed')
        expect(started).toBe(false)
        expect(server.calls()).toBe(0)
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 正式产品仅在原身份协商完成后发现，发现期间可取票，重连只读同一 HTTPS 目录`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const options = await server.options()
        let attempts = 0
        const started = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const host = start(path, composition, {
          ...options,
          fetch: (async (input, init) => {
            attempts++
            started.resolve()
            await release.promise
            return options.fetch(input, init)
          }) as typeof fetch,
        })
        try {
          expect(
            (
              await host.request(HOST_IPC_HANDSHAKE_METHOD, {
                ...host.handshake,
                profileBinding: { ...profileBinding, subjectId: 'other' },
              })
            ).error,
          ).toBeDefined()
          expect(
            (await host.request(NATIVE_CLIENT_CONNECT, { extensionId })).error,
          ).toBeDefined()
          expect(attempts).toBe(0)
          const reply = await host.request(
            HOST_IPC_HANDSHAKE_METHOD,
            host.handshake,
          )
          expect(reply.result.hostEpoch).toBe(host.hostEpoch)
          await started.promise
          expect(
            (await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake))
              .error,
          ).toBeDefined()
          const first = await host.connect()
          const second = await host.connect()
          const discovering = {
            status: 'discovering',
            catalogRevision: 0,
          } as const
          for (const panel of [first, second])
            expect(await panel.result('agent/list/watch', {})).toEqual(
              discovering,
            )
          expect(
            await second.result('workspace/read/grant/watch', undefined),
          ).toEqual({ status: 'watching' })
          expect(
            (await second.call('agent/list/watch', {})).error.data,
          ).toMatchObject({ code: 'HOST_UNAVAILABLE' })
          expect(await first.result('agent/list', {})).toEqual({
            builtins: ['native-workspace-read'],
            catalogRevision: 0,
            experts: [],
          })
          // 发现不占连接额度。两条签名连接已满时，第三张票在兑换前被限流。
          const waiting = await host.issue()
          const full = await fetch(waiting.url.href.replace(/^ws:/, 'http:'), {
            headers: { ...waiting.headers, upgrade: 'websocket' },
          })
          expect(full.status).toBe(429)
          await first.close()
          const wire = await host.connect(waiting)
          expect(await wire.result('agent/list/watch', {})).toEqual(discovering)
          const change = (frame: { method?: string }) =>
            frame.method === 'agent/list/changed'
          expect(second.frames.some(change)).toBe(false)
          release.resolve()
          await host.experts.drain()
          const published = { status: 'ready', catalogRevision: 1 } as const
          for (const panel of [second, wire]) {
            await panel.waitFor(() => panel.frames.find(change))
            expect(panel.frames.filter(change)).toEqual([
              {
                jsonrpc: '2.0',
                method: 'agent/list/changed',
                params: published,
              },
            ])
            // 原工作区观察仍在，完成的目录监听不能继续占位。
            for (let i = 0; i < 2; i++)
              expect(await panel.result('agent/list/watch', {})).toEqual(
                published,
              )
          }
          expect(first.frames.some(change)).toBe(false)
          const snapshot = await wire.result('agent/list', {})
          expect(snapshot).toEqual({
            builtins: ['native-workspace-read'],
            catalogRevision: 1,
            experts: [
              {
                expertId,
                expertRevision: expect.any(String),
                name: 'Expert first',
                description: 'Read reports',
                skillNames: ['Read'],
                protocolBinding: 'JSONRPC',
                streaming: false,
              },
            ],
          })
          server.update('unpublished')
          expect(await second.result('agent/list', {})).toEqual(snapshot)
          expect(await wire.result('agent/list', {})).toEqual(snapshot)
          for (const privateValue of [
            server.key,
            server.cardUrl,
            'private-card-metadata',
            '/tasks',
            'HARNESS_NATIVE_EXPERT_TOKEN',
          ])
            expect(JSON.stringify(wire.frames)).not.toContain(privateValue)
          expect(owner(path)).toBe(host.hostEpoch)
        } finally {
          release.resolve()
          await host.close()
        }
        server.assertDiscoveredOnce()
        expect(owner(path)).toBeNull()
        using db = new Database(path, { readonly: true })
        for (const table of [
          'harness_threads',
          'harness_admissions',
          'harness_tool_invocations',
          'harness_expert_tasks',
        ])
          expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({
            n: 0,
          })
        const successor = await createSqliteStorage(
          sqliteOptions(path, 'successor'),
        )
        await successor.owner.close()
      }),
    15000,
  )

  test(
    `${composition} 发现失败版本仍为零，通知原连接且重挂不重发 Card`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const release = Promise.withResolvers<void>()
        let attempts = 0
        const host = start(path, composition, {
          ...(await server.options()),
          fetch: (async (_input, _init) => {
            attempts++
            await release.promise
            return new Response('sensitive response', { status: 503 })
          }) as typeof fetch,
        })
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const panel = await host.connect()
          expect(await panel.result('agent/list/watch', {})).toEqual({
            status: 'discovering',
            catalogRevision: 0,
          })
          release.resolve()
          const failed = { status: 'failed', catalogRevision: 0 } as const
          expect(
            await panel.waitFor(() =>
              panel.frames.find(
                (frame) => frame.method === 'agent/list/changed',
              ),
            ),
          ).toEqual({
            jsonrpc: '2.0',
            method: 'agent/list/changed',
            params: failed,
          })
          await panel.close()
          const next = await host.connect()
          expect(await next.result('agent/list/watch', {})).toEqual(failed)
          expect(await next.result('agent/list', {})).toEqual({
            builtins: ['native-workspace-read'],
            catalogRevision: 0,
            experts: [],
          })
          expect(attempts).toBe(1)
          expect(JSON.stringify([panel.frames, next.frames])).not.toContain(
            'sensitive response',
          )
        } finally {
          release.resolve()
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 健康握手未协商签名连接，不能后补发现或取票`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const host = start(path, composition, await server.options())
        try {
          const reply = await host.request(HOST_IPC_HANDSHAKE_METHOD, {
            ...host.handshake,
            clientConnection: undefined,
          })
          expect(reply.result.capabilities.clientConnection).toBeUndefined()
          expect(
            (await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake))
              .error,
          ).toBeDefined()
          expect(
            (await host.request(NATIVE_CLIENT_CONNECT, { extensionId })).error,
          ).toBeDefined()
          await host.experts.drain()
        } finally {
          await host.close()
        }
        expect(server.calls()).toBe(0)
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test(
    `${composition} 在途发现被禁用后立即重新启用，先等旧请求实际退出再发布新版本`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const options = await server.options()
        const held = Promise.withResolvers<AbortSignal>()
        const release = Promise.withResolvers<void>()
        let delay = false
        const host = start(path, composition, {
          ...options,
          fetch: (async (input, init) => {
            const response = await options.fetch(input, init)
            if (delay) {
              assert(init?.signal)
              held.resolve(init.signal)
              await release.promise
            }
            return response
          }) as typeof fetch,
        })
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const panel = await host.connect()
          await host.experts.drain()
          const original = await panel.result('agent/list', {})
          const initial = await panel.result('agent/expert/settings/read', {})
          delay = true
          server.update('late')
          const pending = await panel.result('agent/discovery/refresh', {
            afterDiscoveryId: initial.discoveryId,
          })
          const interrupted = await held.promise
          const control = 'agent/expert/enabled/set'
          const config = { expertId, configRevision: 'v1' }
          const disabled = await panel.result(control, {
            ...config,
            enabled: false,
            expectedRevision: 0,
            afterDiscoveryId: pending.discoveryId,
          })
          expect(interrupted.aborted).toBe(true)
          delay = false
          server.update('first')
          const enabled = await panel.result(control, {
            ...config,
            enabled: true,
            expectedRevision: 1,
            afterDiscoveryId: disabled.discoveryId,
          })
          const drained = host.experts.drain()
          expect(await panel.result('agent/discovery/watch', {})).toMatchObject(
            {
              status: 'discovering',
              discoveryId: enabled.discoveryId,
              catalogRevision: 2,
            },
          )
          expect((await panel.result('agent/list', {})).experts).toEqual([])
          expect(server.calls()).toBe(2)
          release.resolve()
          await drained
          const published = await panel.result('agent/list', {})
          expect(published.catalogRevision).toBe(3)
          expect(published.experts[0]?.name).toBe('Expert first')
          expect(published.experts[0]?.expertRevision).not.toBe(
            original.experts[0]?.expertRevision,
          )
          expect(server.authenticated()).toBe(3)
          expect(server.nonDiscovery()).toBe(0)
        } finally {
          release.resolve()
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )

  test.each(['startup', 'refresh'] as const)(
    `${composition} EOF 中止 %s 发现，原请求实际退出前保留 SQLite writer`,
    (phase) =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const options = await server.options()
        const started = Promise.withResolvers<AbortSignal>()
        const aborted = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        let hold = phase === 'startup'
        const host = start(path, composition, {
          ...options,
          fetch: (async (input, init) => {
            // 显式发现把有效的第二份 HTTPS 响应暂扣到 EOF 之后。
            const response =
              phase === 'refresh'
                ? await options.fetch(input, init)
                : new Response(null, { status: 503 })
            if (!hold) return response
            assert(init?.signal)
            init.signal.addEventListener('abort', () => aborted.resolve(), {
              once: true,
            })
            started.resolve(init.signal)
            await release.promise
            return response
          }) as typeof fetch,
        })
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          if (phase === 'refresh') {
            const panel = await host.connect()
            await host.experts.drain()
            const original = await panel.result('agent/discovery/watch', {})
            assert.equal(original.status, 'ready')
            hold = true
            server.update('late')
            const receipt = await panel.result('agent/discovery/refresh', {
              afterDiscoveryId: original.discoveryId,
            })
            await started.promise
            expect(await panel.result('agent/discovery/watch', {})).toEqual({
              ...receipt,
              status: 'discovering',
              catalogRevision: 1,
            })
            await panel.close()
          }
          const request = await started.promise
          expect(request.aborted).toBe(false)
          host.input.end()
          await Promise.race([
            aborted.promise,
            host.running.then(() => {
              throw new Error('提前释放 writer')
            }),
          ])
          await Bun.sleep(10)
          expect(owner(path)).toBe(host.hostEpoch)
        } finally {
          release.resolve()
          await host.close()
        }
        expect(owner(path)).toBeNull()
        expect(server.calls()).toBe(phase === 'startup' ? 0 : 2)
        expect(server.authenticated()).toBe(server.calls())
        expect(server.nonDiscovery()).toBe(0)
      }),
    15000,
  )
}
