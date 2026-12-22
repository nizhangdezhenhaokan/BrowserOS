import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { McpServerView } from '@browseros/harness-protocol/app/mcp'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { readNativeProductMcp } from '../../../../../apps/server/src/harness/native-product-mcp-config'
import { ledger } from '../acceptance/sidebar-thread-history'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { seedNativeMcp } from '../fixtures/native-mcp'
import { seedNativeSkills } from '../fixtures/native-skills'
import { mcpTool } from '../fixtures/outbound-mcp'

function request(row: McpServerView) {
  const { serverId, serverRevision, batch } = row
  return { serverId, serverRevision, expectedBatch: batch }
}
async function waitForValue<T>(
  read: () => T | Promise<T>,
  ready: (value: T) => boolean,
) {
  const deadline = AbortSignal.timeout(6000)
  for (;;) {
    deadline.throwIfAborted()
    const value = await read()
    if (ready(value)) return value
    await Bun.sleep(20)
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 已授权 HTTPS MCP 只读快照、并发发现、坏候选、连接失效与撤权`,
    () =>
      withSqliteFile(async (path) => {
        const fixture = await seedNativeMcp(path, profileBinding)
        const { remote } = fixture
        try {
          const options = await fixture.options()
          const prepared = prepare(
            path,
            undefined,
            undefined,
            undefined,
            undefined,
            profileBinding,
            { mcp: options },
          )
          const directory = prepared.product.bootstrap.serviceSources?.mcp
          assert(directory)
          const host = startProduct(composition, prepared)
          try {
            await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
            const a = await host.connect(),
              b = await host.connect()
            const before = ledger(path)
            for (const wire of [a, b])
              expect(await wire.result('service/catalog/watch', {})).toEqual({
                status: 'watching',
              })
            const list = async () => {
              const [row] = (await b.result('mcp/list', {})).servers
              assert(row)
              return row
            }
            const state = async (s: string) =>
              waitForValue(list, (row) => row.state === s)
            const [initial, readonly] = (await a.result('mcp/list', {})).servers
            assert(initial && readonly)
            expect(initial.state).toBe('configured')
            expect(initial.published).toBeNull()
            expect(readonly.canDiscover).toBe(false)
            for (const params of [
              request(readonly),
              { ...request(initial), serverRevision: 's0' },
              { ...request(initial), expectedBatch: crypto.randomUUID() },
            ]) {
              expect(
                (await a.call('mcp/discover', params)).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
            }
            expect(remote.initialized()).toBe(0)
            remote.hold()
            const replies = await Promise.all(
              [a, b].map((wire) =>
                wire.result('mcp/discover', request(initial)).then(
                  (result) => ({ result }),
                  (error: unknown) => ({ error }),
                ),
              ),
            )
            expect(replies.filter((v) => 'result' in v)).toHaveLength(1)
            expect(replies.filter((v) => 'error' in v)).toHaveLength(1)
            expect(replies.find((v) => 'error' in v)).toMatchObject({
              error: { data: { code: 'STALE_RESOURCE' } },
            })
            const inFlight = await state('discovering')
            expect(inFlight.batch).not.toBe(initial.batch)
            expect(
              (await a.call('mcp/discover', request(inFlight))).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            await waitForValue(remote.pages, (n) => n === 1)
            remote.release()
            const first = await state('published')
            expect(first.batch).toBe(inFlight.batch)
            expect(first.published?.tools).toEqual([mcpTool])
            expect(remote.pages()).toBe(2)
            expect(remote.initialized()).toBe(1)
            expect(
              (await a.call('mcp/discover', request(initial))).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            for (const bad of [
              'duplicate',
              'cursor',
              'schema',
              'denied',
              'expired',
              'redirect',
            ] as const) {
              remote.bad(bad)
              const current = await list()
              const accepted = await a.result('mcp/discover', request(current))
              const failed = await state('failed')
              expect(failed.batch).toBe(accepted.batch)
              expect(failed.published).toEqual(first.published)
            }
            remote.bad(undefined)
            await b.result('mcp/discover', request(await list()))
            const second = await state('published')
            expect(second.published?.catalogRevision).not.toBe(
              first.published?.catalogRevision,
            )
            await waitForValue(remote.streams, (n) => n === 1)
            expect(remote.sendChanged()).toBe(true)
            const invalid = await state('invalidated')
            expect(invalid.published).toBeNull()
            expect(invalid.batch).not.toBe(second.batch)
            await a.result('mcp/discover', request(invalid))
            await state('published')
            await waitForValue(remote.streams, (n) => n === 1)
            remote.disconnect()
            expect((await state('invalidated')).published).toBeNull()
            remote.hold()
            const old = remote.pages()
            await a.result('mcp/discover', request(await list()))
            await waitForValue(remote.pages, (n) => n > old)
            await fixture.revoke()
            remote.release()
            for (const wire of [a, b]) {
              await wire.waitFor(() =>
                wire.frames.find(
                  (v) =>
                    'method' in v &&
                    v.method === 'service/catalog/changed' &&
                    JSON.stringify(v).includes('unavailable'),
                ),
              )
              expect(
                (await wire.call('mcp/list', {})).error.data,
              ).toMatchObject({ code: 'PERMISSION_DENIED' })
              expect(Math.max(...wire.sizes)).toBeLessThanOrEqual(8192)
              const frames = JSON.stringify(wire.frames)
              expect(frames).not.toContain(fixture.secret)
              expect(frames).not.toMatch(
                /127\.0\.0\.1|Note revision|hidden|HARNESS_NATIVE|read\.note|credentialRef|session-id/,
              )
            }
            expect(ledger(path)).toEqual(before)
            expect(remote.calls()).toBe(0)
            expect(remote.offRoute()).toBe(0)
          } finally {
            remote.release()
            await host.close()
          }
          await waitForValue(remote.streams, (n) => n === 0)
          expect(owner(path)).toBeNull()
          expect(directory.enabled()).toBe(false)
        } finally {
          await remote.stop()
        }
      }),
    35000,
  )
}
test(
  '受信 MCP 端点、凭据用途、主体和配置版本严格匹配，缺少发现授权不发请求',
  () =>
    withSqliteFile(async (path) => {
      const fixture = await seedNativeMcp(path, profileBinding)
      const { manifest, environment, remote } = fixture
      const [server] = manifest.servers
      assert(server)
      try {
        for (const binding of [
          { ...profileBinding, profileId: 'different' },
          { ...profileBinding, subjectId: 'other' },
        ])
          expect(
            await readNativeProductMcp(environment, binding),
          ).toBeUndefined()
        for (const patch of [
          { url: 'http://loopback.invalid/mcp' },
          { url: 'https://user@localhost/a' },
          { url: `${remote.endpoint}?token=no` },
          { credentialRef: 'HARNESS_NATIVE_CHAT_API_KEY' },
          { headers: {} },
          { readOnlyTools: ['same', 'same'] },
        ]) {
          await fixture.write({
            ...manifest,
            servers: [{ ...server, ...patch }],
          })
          await expect(fixture.options()).rejects.toThrow('原生 MCP 配置不可用')
        }
        await fixture.write({
          ...manifest,
          servers: [{ ...server, allowPrivateEndpoint: false }],
        })
        const denied = await fixture.options()
        await expect(
          denied.fetch(new URL(server.url), {
            signal: AbortSignal.timeout(500),
          }),
        ).rejects.toThrow()
        await expect(
          readNativeProductMcp(
            { ...environment, HARNESS_NATIVE_MCP_KEY_FIXTURE: undefined },
            profileBinding,
          ),
        ).rejects.toThrow()
        await fixture.write({
          ...manifest,
          servers: [{ ...server, canDiscover: false }],
        })
        const mcp = await fixture.options()
        const skill = await seedNativeSkills(path, profileBinding)
        const { readNativeProductSkills } = await import(
          '../../../../../apps/server/src/harness/native-product-skill-config'
        )
        const skills = await readNativeProductSkills(
          skill.environment,
          profileBinding,
        )
        assert(skills)
        const prepared = prepare(
          path,
          undefined,
          undefined,
          undefined,
          undefined,
          profileBinding,
          { mcp, skills },
        )
        const host = startProduct('static', prepared)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const wire = await host.connect()
          await wire.result('service/catalog/watch', {})
          const [row] = (await wire.result('mcp/list', {})).servers
          assert(row)
          expect(
            (await wire.call('mcp/discover', request(row))).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          await fixture.revoke()
          await wire.waitFor(() =>
            wire.frames.find(
              (v) =>
                'method' in v &&
                v.method === 'service/catalog/changed' &&
                JSON.stringify(v).includes('changed'),
            ),
          )
          expect((await wire.call('mcp/list', {})).error.data).toMatchObject({
            code: 'PERMISSION_DENIED',
          })
          expect(
            (await wire.result('skill/list', {})).items.length,
          ).toBeGreaterThan(0)
          expect(remote.initialized()).toBe(0)
        } finally {
          await host.close()
        }
      } finally {
        await remote.stop()
      }
    }),
  15000,
)
