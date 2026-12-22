import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { open, writeFile } from 'node:fs/promises'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { readNativeProductSkills } from '../../../../../apps/server/src/harness/native-product-skill-config'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { sampleSkillText, seedNativeSkills } from '../fixtures/native-skills'

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 签名技能查看独立核权、同内容替换、坏发布、读取中撤权和跨页清空`,
    () =>
      withSqliteFile(async (path) => {
        const fixture = await seedNativeSkills(path, profileBinding)
        for (const principal of [
          { ...profileBinding, subjectId: 'another' },
          { ...profileBinding, profileId: 'another' },
        ])
          expect(
            await readNativeProductSkills(fixture.environment, principal),
          ).toBeUndefined()
        const policy = await readNativeProductSkills(
          fixture.environment,
          profileBinding,
        )
        assert(policy)
        let reading = false
        const entered = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        let opens = 0,
          closed = 0
        const prepared = prepare(
          path,
          undefined,
          undefined,
          undefined,
          undefined,
          profileBinding,
          {
            skills: {
              ...policy,
              async openFile(file, flags) {
                const handle = await open(file, flags)
                opens++
                return {
                  stat: (opts) => handle.stat(opts),
                  read: async (buffer, offset, length, position) => {
                    if (reading) {
                      entered.resolve()
                      await resume.promise
                    }
                    return handle.read(buffer, offset, length, position)
                  },
                  close: async () => {
                    await handle.close()
                    closed++
                  },
                }
              },
            },
          },
        )
        const directory = prepared.product.bootstrap.serviceSources?.skills
        assert(directory)
        const host = startProduct(composition, prepared)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect(),
            b = await host.connect()
          for (const wire of [a, b])
            expect(await wire.result('service/catalog/watch', {})).toEqual({
              status: 'watching',
            })
          await a.result('thread/list/watch', {})
          expect(
            (await a.call('service/catalog/watch', {})).error.data,
          ).toMatchObject({ code: 'HOST_UNAVAILABLE', retryable: true })
          const page = await b.result('skill/list', {})
          const { catalogRevision } = page
          expect(page.items.map((i) => i.skillId)).toEqual([
            'alpha',
            'bravo',
            'charlie',
          ])
          expect(page.items[0]?.modelDisabled).toBe(true)
          expect(page.items[1]?.readable).toBe(false)
          const tail = await b.result('skill/list', {
            offset: 3,
            catalogRevision,
          })
          expect(tail.items.map((i) => i.skillId)).toEqual(['delta', 'echo'])
          const select = (index: number) => {
            const row = [...page.items, ...tail.items][index]
            assert(row)
            const { skillId, revision, digest } = row
            return { catalogRevision, skillId, revision, digest }
          }
          const blocked = opens
          for (const denial of [
            select(1),
            { ...select(0), digest: 'a'.repeat(64) },
            { ...select(0), catalogRevision: 9 },
          ]) {
            expect(
              (await a.call('skill/read', denial)).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          }
          expect(opens).toBe(blocked)
          expect((await a.result('skill/read', select(0))).body.trim()).toBe(
            sampleSkillText,
          )
          const long = await a.result('skill/read', select(3))
          expect(long.truncated).toBe(true)
          expect(long.body).not.toContain('�')
          const safe = await b.result('skill/read', select(4))
          expect(safe.body).not.toMatch(/Bearer|hidden|fixture-token|loopback/)
          expect(safe.body).not.toMatch(
            /PRIVATE KEY|路径含空格|10\.4\.2\.1|\[::1\]|8123/,
          )
          expect(safe.body).toContain('正文末行')
          const scope = {
            hostEpoch: directory.hostEpoch,
            principal: profileBinding,
            authorization: {
              scopeId: 'native-skill-list',
              policyRevision: '1',
            },
            access: 'read',
          } as const
          expect((await directory.list(scope, {}))?.data).toEqual(page)
          for (const mismatch of [
            { principal: { ...profileBinding, subjectId: 'other' } },
            { principal: { ...profileBinding, profileId: 'other' } },
            { access: 'write' as const },
            { authorization: { ...scope.authorization, policyRevision: '2' } },
            { hostEpoch: 'another' },
          ]) {
            expect(
              await directory.list({ ...scope, ...mismatch }, {}),
            ).toBeUndefined()
            expect(
              await directory.read(
                {
                  ...scope,
                  ...mismatch,
                  authorization: {
                    ...scope.authorization,
                    ...mismatch.authorization,
                    scopeId: 'native-skill-read',
                  },
                },
                select(0),
              ),
            ).toBeUndefined()
          }
          await Promise.all([directory.refresh(), directory.refresh()])
          expect(await a.result('skill/list', {})).toEqual(page)
          await fixture.replace(sampleSkillText)
          await directory.refresh()
          const next = await b.result('skill/list', {})
          expect(next.items[0]?.digest).toBe(select(0).digest)
          expect(next.items[0]?.revision).not.toBe(select(0).revision)
          expect(
            (await a.call('skill/read', select(0))).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(
            (await a.call('skill/list', { offset: 3, catalogRevision })).error
              .data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          await writeFile(fixture.original, 'broken')
          await directory.refresh()
          expect(
            (await b.result('skill/list', {})).items.map((row) => row.skillId),
          ).toEqual(['bravo', 'charlie', 'delta'])
          await fixture.replace('新内容')
          await directory.refresh()
          const current = await b.result('skill/list', {})
          const row = current.items[0]
          assert(row?.skillId === 'alpha')
          reading = true
          const read = b.call('skill/read', {
            catalogRevision: current.catalogRevision,
            skillId: row.skillId,
            digest: row.digest,
            revision: row.revision,
          })
          await entered.promise
          await fixture.revoke()
          resume.resolve()
          expect((await read).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          for (const wire of [a, b]) {
            await wire.waitFor(() =>
              wire.frames.find(
                (f) =>
                  'method' in f &&
                  f.method === 'service/catalog/changed' &&
                  JSON.stringify(f).includes('unavailable'),
              ),
            )
            expect(
              (await wire.call('skill/list', {})).error.data,
            ).toMatchObject({ code: 'PERMISSION_DENIED' })
            expect(Math.max(...wire.sizes)).toBeLessThanOrEqual(8192)
            expect(JSON.stringify(wire.frames)).not.toMatch(
              /hidden|trigger-finance-audit|SKILL.md|authorized-skills|fixture-token|loopback/,
            )
          }
        } finally {
          resume.resolve()
          await host.close()
        }
        expect(directory.enabled()).toBe(false)
        expect(opens).toBe(closed)
        expect(owner(path)).toBeNull()
        using db = new Database(path, { readonly: true })
        for (const table of ['turns', 'model_attempts', 'tool_invocations']) {
          expect(
            db.query(`SELECT count(*) n FROM harness_${table}`).get(),
          ).toEqual({ n: 0 })
        }
      }),
    20000,
  )
}
