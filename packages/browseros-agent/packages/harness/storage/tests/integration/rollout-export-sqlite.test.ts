import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { RolloutManifestSchema } from '@browseros/harness-protocol/app/rollout'
import {
  HarnessLifecycleEventSchema,
  type TurnSettledEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const hostEpoch = 'rollout-export-sqlite'
const retentionMs = 60_000
const maxEvents = 12

function parseRollout(text: string) {
  const lines = text.trimEnd().split('\n')
  const [manifest, ...events] = lines.map((line) => JSON.parse(line))
  return {
    manifest: RolloutManifestSchema.parse(manifest),
    events: events.map((event) => HarnessLifecycleEventSchema.parse(event)),
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 公开日志限时下载使用原 SQLite 水位及独立权限`,
    () =>
      withSqliteFile(async (path) => {
        const f = loopFixture(
          path,
          modelFixture({ finalStep: 1 }),
          true,
          undefined,
          hostEpoch,
          composition === 'static' ? 'static' : 'plugin',
        )
        const otherSubject = { ...f.own, subjectId: 'rollout-other-subject' }
        const authorization = scope(hostEpoch, 'read').authorization
        let allowed = false
        let offset = 0
        let beforeDelivery: (() => Promise<void>) | undefined
        let checks = 0
        const rolloutAccess = createCallerAccess(
          hostEpoch,
          async (request, options) => {
            expect(request.operation).toEqual({
              method: 'rollout/export',
              target: { threadId: expect.any(String) },
            })
            expect(options?.signal).toBeInstanceOf(AbortSignal)
            expect(request.access).toBe('read')
            if (
              request.caller.type === 'connection' &&
              beforeDelivery &&
              ++checks === 2
            )
              await beforeDelivery()
            return allowed
              ? { allowed: true, authorization }
              : { allowed: false }
          },
        )
        const transport = createHarnessWebSocket({
          hostEpoch,
          port: 0,
          serverInfo: { name: 'rollout-export', version: '1' },
          allowedOrigins: [origin],
          maxConnections: 2,
          maxPendingRequests: 4,
          maxMessageBytes: 8192,
          maxBufferedBytes: 65536,
          maxSubscriptionsPerConnection: 1,
          authenticate(request) {
            switch (request.headers.get('authorization')) {
              case 'Bearer owner':
                return f.own
              case 'Bearer guest':
                return f.guest
              case 'Bearer other':
                return otherSubject
              default:
                return null
            }
          },
        })
        const host = await createHostLifecycle({
          bootstrap: {
            ...f.options,
            rolloutExport: { maxArtifacts: 2, maxEvents, retentionMs },
            storage: {
              ...f.options.storage,
              limits: { ...f.options.storage.limits, maxPageSize: 2 },
            },
            core: {
              ...f.options.core,
              clock: {
                ...f.options.core.clock,
                now: () => Date.now() + offset,
              },
              callerAccess: {
                hostEpoch,
                resolve: (caller, request, options) =>
                  request.method === 'rollout/export'
                    ? rolloutAccess.resolve(caller, request, options)
                    : f.options.core.callerAccess.resolve(
                        caller,
                        request,
                        options,
                      ),
              },
            },
          },
          controlPlane: transport,
          startupRollbackTimeoutMs: 5000,
          ...(composition === 'static'
            ? { composition }
            : { composition, plugins: toolPlugin(f) }),
        })
        const sockets: Array<ReturnType<typeof connectWire>> = []
        const release = Promise.withResolvers<void>()
        const releaseCancelled = Promise.withResolvers<void>()
        try {
          await host.start()
          const url = transport.url()
          if (!url) throw new Error('WebSocket 未启动')
          const owner = connectWire(url, 'Bearer owner')
          const guest = connectWire(url, 'Bearer guest')
          sockets.push(owner, guest)
          await Promise.all([owner.initialize(), guest.initialize()])
          const {
            thread: { threadId },
          } = await owner.result('thread/create', {})
          const params = { threadId }
          const terminals = new Map<string, TurnSettledEvent>()
          await owner.client.subscribeThread(
            { threadId, afterSeq: 0 },
            {
              applyEvent(event) {
                if (event.type === 'turn/settled')
                  terminals.set(event.turnId, event)
              },
            },
          )
          const turn = async (text: string) => {
            const { turnId } = await owner.result('turn/start', {
              threadId,
              clientRequestId: text,
              input: [{ type: 'text', text }],
            })
            return owner.waitFor(() => terminals.get(turnId))
          }
          const first = await turn('公开第一轮\n多字节内容')
          expect(first.seq).toBeGreaterThan(2)
          expect(first.seq).toBeLessThanOrEqual(maxEvents)
          expect(
            (await owner.result('events/read', { ...params, afterSeq: 0 }))
              .events,
          ).toHaveLength(2)
          expect(
            (await owner.call('rollout/export', params)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          allowed = true
          expect(
            (await guest.call('rollout/export', params)).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(
            (
              await owner.call('rollout/export', {
                ...params,
                throughSeq: first.seq + 1,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })

          const boundaryRead = Promise.withResolvers<void>()
          beforeDelivery = async () => {
            boundaryRead.resolve()
            await release.promise
          }
          const requested = owner.result('rollout/export', params)
          await boundaryRead.promise
          const second = await turn('公开第二轮')
          expect(second.seq).toBeGreaterThan(maxEvents)
          release.resolve()
          const result = await requested
          beforeDelivery = undefined
          expect(result.throughSeq).toBe(first.seq)

          const download = (id: string, identity: string) => {
            const target = new URL(`/harness/artifacts/${id}`, url)
            target.protocol = 'http:'
            return fetch(target, {
              headers: { authorization: `Bearer ${identity}`, origin },
            })
          }
          const downloaded = await download(result.artifact.artifactId, 'owner')
          expect(downloaded.status).toBe(200)
          expect(downloaded.headers.get('content-type')).toBe(
            'application/jsonl',
          )
          expect(downloaded.headers.get('content-disposition')).toBe(
            'attachment; filename="thread-rollout.jsonl"',
          )
          expect(downloaded.headers.get('cache-control')).toBe('no-store')
          const body = await downloaded.text()
          expect(Buffer.byteLength(body, 'utf8')).toBe(
            result.artifact.byteLength,
          )
          expect(body).toContain('多字节内容')
          expect(body).not.toContain('公开第二轮')
          expect(body).not.toContain(f.own.subjectId)
          expect(body).not.toContain('"admission_json"')
          expect(body).not.toMatch(
            /context_evidence_json|request_json|settlement_json|checkpoint_json/u,
          )
          expect(body.split('\n')).toHaveLength(first.seq + 2)
          const { manifest, events } = parseRollout(body)
          expect(manifest).toMatchObject({
            threadId,
            throughSeq: first.seq,
            projectorVersion: 1,
            eventSchemaVersion: 1,
            profileId: f.own.profileId,
            attachments: 'references-only',
          })

          using db = new Database(path, { readonly: true })
          const rawEvents = db.query<
            { event_json: string },
            [string, string, number]
          >(
            'SELECT event_json FROM harness_events WHERE profile_id = ? AND thread_id = ? AND seq <= ? ORDER BY seq',
          )
          expect(events).toEqual(
            rawEvents
              .all(f.own.profileId, threadId, first.seq)
              .map(({ event_json }) => JSON.parse(event_json)),
          )
          const count = () =>
            db.query('SELECT count(*) AS count FROM harness_events').get()
          const before = count()
          expect(manifest.configurationVersions).toEqual(
            db
              .query<
                (typeof manifest.configurationVersions)[number],
                [string, string, number]
              >(`SELECT
          json_extract(admission_json, '$.receipt.turnId') AS turnId,
          json_extract(admission_json, '$.receipt.acceptedSeq') AS acceptedSeq,
          json_extract(admission_json, '$.configuration.revision') AS configurationRevision,
          json_extract(admission_json, '$.configuration.agent.revision') AS agentRevision
          FROM harness_admissions WHERE profile_id = ? AND thread_id = ?
            AND json_extract(admission_json, '$.receipt.acceptedSeq') <= ?
          ORDER BY acceptedSeq`)
              .all(f.own.profileId, threadId, first.seq),
          )

          expect(
            (await owner.call('rollout/export', params)).error.data,
          ).toMatchObject({
            code: 'RESOURCE_EXHAUSTED',
            retryable: false,
          })
          const oldParams = { ...params, throughSeq: first.seq }
          const historical = await owner.result('rollout/export', oldParams)
          expect(
            await (
              await download(historical.artifact.artifactId, 'owner')
            ).text(),
          ).toBe(body)
          expect(
            (await owner.call('rollout/export', oldParams)).error.data,
          ).toMatchObject({
            code: 'RESOURCE_EXHAUSTED',
            retryable: true,
          })
          for (const identity of ['guest', 'other']) {
            const denied = await download(result.artifact.artifactId, identity)
            expect(denied.status).toBe(404)
            expect(await denied.text()).toBe('')
          }
          allowed = false
          expect(
            (await download(result.artifact.artifactId, 'owner')).status,
          ).toBe(404)
          allowed = true
          offset = retentionMs
          expect(
            (await download(result.artifact.artifactId, 'owner')).status,
          ).toBe(404)

          // 同一 RPC 在离开 SQLite 后撤权，已经构造的正文不能发布。
          checks = 0
          beforeDelivery = async () => {
            allowed = false
          }
          expect(
            (await owner.call('rollout/export', oldParams)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          allowed = true

          // 读事务已完成时断线，原请求不能占用发布配额。
          checks = 0
          const cancelling = Promise.withResolvers<void>()
          beforeDelivery = async () => {
            cancelling.resolve()
            await releaseCancelled.promise
          }
          const cancelled = owner.result('rollout/export', oldParams).then(
            () => false,
            () => true,
          )
          await cancelling.promise
          await owner.disconnect()
          expect(await cancelled).toBe(true)
          releaseCancelled.resolve()
          beforeDelivery = undefined
          await owner.initialize()
          expect(count()).toEqual(before)

          // 制造缺页后，完整导出失败；仍可精确导出未受损的较早前缀。
          using corrupt = new Database(path)
          corrupt
            .query(
              'DELETE FROM harness_events WHERE profile_id = ? AND thread_id = ? AND seq = 2',
            )
            .run(f.own.profileId, threadId)
          expect(
            (await owner.call('rollout/export', oldParams)).error.code,
          ).toBe(-32603)
          for (let index = 0; index < 2; index++) {
            const old = await owner.result('rollout/export', {
              ...params,
              throughSeq: 1,
            })
            const file = await download(old.artifact.artifactId, 'owner')
            expect(file.status).toBe(200)
            const prefix = parseRollout(await file.text())
            expect(prefix.events.map(({ seq }) => seq)).toEqual([1])
            expect(prefix.manifest.configurationVersions).toEqual([])
          }
        } finally {
          release.resolve()
          releaseCancelled.resolve()
          try {
            await Promise.all(sockets.map((wire) => wire.close()))
          } finally {
            expect(
              await host.shutdown({
                deadlineAt: Date.now() + offset + 8000,
                signal: AbortSignal.timeout(8000),
              }),
            ).toMatchObject({ status: 'stopped' })
          }
        }
      }),
    20_000,
  )
}
