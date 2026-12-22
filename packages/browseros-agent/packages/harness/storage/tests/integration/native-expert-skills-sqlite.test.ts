import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { directoryAuthorization } from '../../../../../apps/server/src/harness/native-product-experts'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { owner, profileBinding, start } from '../fixtures/native-expert-host'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const method = 'agent/expert/skills/read'
const access = {
  principal: profileBinding,
  authorization: directoryAuthorization,
}
const stale = { code: 'STALE_RESOURCE' }

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 两个签名面板只读取原技能，换版、撤下与断开不派发任务`,
    () =>
      withSqliteFile(async (path) => {
        await using server = await startNativeExpertFixture(profileBinding)
        const host = start(path, composition, await server.options())
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const left = await host.connect()
          const right = await host.connect()
          await host.experts.drain()
          const { experts, catalogRevision } = await left.result(
            'agent/list',
            {},
          )
          const [expert] = experts
          assert(expert)
          const { expertId, expertRevision } = expert
          const target = { expertId, expertRevision }
          const queued = host.experts.readSkills(access, target)
          assert(queued)
          expect(queued.canDeliver()).toBe(true)
          expect(
            host.experts.readSkills(
              {
                ...access,
                principal: { ...profileBinding, profileId: 'other' },
              },
              target,
            ),
          ).toBeUndefined()
          expect(
            host.experts.readSkills(
              {
                ...access,
                authorization: {
                  ...directoryAuthorization,
                  policyRevision: 'other',
                },
              },
              target,
            ),
          ).toBeUndefined()
          for (const panel of [left, right]) {
            const details = await panel.result(method, target)
            expect(details).toEqual({
              ...target,
              catalogRevision,
              skills: [
                { name: 'Read', description: 'Summarize', tags: ['read'] },
              ],
            })
            for (const secret of [
              server.key,
              server.cardUrl,
              'private-card-metadata',
              '/tasks',
            ]) {
              expect(JSON.stringify(details)).not.toContain(secret)
            }
            for (const change of [
              { expertId: 'other' },
              { expertRevision: crypto.randomUUID() },
            ]) {
              expect(
                (await panel.call(method, { ...target, ...change })).error.data,
              ).toMatchObject(stale)
            }
          }
          server.assertDiscoveredOnce()
          const batch = await right.result('agent/discovery/watch', {})
          assert('discoveryId' in batch)
          server.update('second')
          await right.result('agent/discovery/refresh', {
            afterDiscoveryId: batch.discoveryId,
          })
          await host.experts.drain()
          expect(queued.canDeliver()).toBe(false)
          expect((await left.call(method, target)).error.data).toMatchObject(
            stale,
          )
          await left.disconnect()
          const restored = await host.connect()
          const next = (await restored.result('agent/list', {})).experts[0]
          assert(next)
          expect(next.expertRevision).not.toBe(expertRevision)
          const current = { expertId, expertRevision: next.expertRevision }
          const pending = host.experts.readSkills(access, current)
          assert(pending)
          expect(pending.canDeliver()).toBe(true)
          expect(await restored.result(method, current)).toEqual(pending.data)
          const settings = await right.result('agent/expert/settings/read', {})
          await right.result('agent/expert/enabled/set', {
            expertId,
            configRevision: 'v1',
            expectedRevision: 0,
            afterDiscoveryId: settings.discoveryId,
            enabled: false,
          })
          expect(pending.canDeliver()).toBe(false)
          expect(
            (await restored.call(method, current)).error.data,
          ).toMatchObject(stale)
          expect(server.calls()).toBe(2)
          expect(server.authenticated()).toBe(2)
          expect(server.nonDiscovery()).toBe(0)
          using db = new Database(path, { readonly: true })
          for (const table of [
            'harness_expert_tasks',
            'harness_turns',
            'harness_tool_invocations',
          ]) {
            expect(db.query(`SELECT * FROM ${table}`).all()).toEqual([])
          }
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    20_000,
  )
}
