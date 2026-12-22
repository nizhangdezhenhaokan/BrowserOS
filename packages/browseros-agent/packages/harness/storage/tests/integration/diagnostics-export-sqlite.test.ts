import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { DiagnosticsExportPackageSchema } from '@browseros/harness-protocol/app/diagnostics'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const hostEpoch = 'diagnostics-export-sqlite'
const retentionMs = 60_000
const shutdownOptions = (offset: number) => ({
  deadlineAt: Date.now() + offset + 8000,
  signal: AbortSignal.timeout(8000),
})

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 正式 Client 导出并通过 HTTP 下载，核验鉴权、撤权、过期与关闭`,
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
        const differentSubject = {
          ...f.own,
          subjectId: 'artifact-other-subject',
        }
        const authorization = scope(hostEpoch, 'read').authorization
        let allowed = false
        let offset = 0
        let waitForHttp: ((signal: AbortSignal) => Promise<void>) | undefined
        const diagnosticsAccess = createCallerAccess(
          hostEpoch,
          async (request, options) => {
            expect(request.access).toBe('read')
            expect(request.operation.target).toEqual({
              threadId: expect.any(String),
            })
            const signal = options?.signal
            if (!signal) throw new Error('缺少诊断操作信号')
            if (request.caller.type === 'internal') await waitForHttp?.(signal)
            return request.operation.method === 'diagnostics/read' || allowed
              ? { allowed: true, authorization }
              : { allowed: false }
          },
        )
        const transport = createHarnessWebSocket({
          hostEpoch,
          port: 0,
          serverInfo: { name: 'diagnostics-export', version: '1' },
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
                return differentSubject
              default:
                return null
            }
          },
        })
        const host = await createHostLifecycle({
          bootstrap: {
            ...f.options,
            observability: { recentDiagnostics: {} },
            diagnosticsExport: { maxArtifacts: 1, retentionMs },
            core: {
              ...f.options.core,
              clock: {
                ...f.options.core.clock,
                now: () => Date.now() + offset,
              },
              callerAccess: {
                hostEpoch,
                resolve: (caller, request, options) =>
                  request.method === 'diagnostics/read' ||
                  request.method === 'diagnostics/export'
                    ? diagnosticsAccess.resolve(caller, request, options)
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
          const settled = Promise.withResolvers<void>()
          await owner.client.subscribeThread(
            { threadId, afterSeq: 0 },
            {
              applyEvent(event) {
                if (event.type === 'turn/settled') settled.resolve()
              },
            },
          )
          const secret = 'diagnostics-private-prompt'
          await owner.result('turn/start', {
            threadId,
            clientRequestId: 'diagnostics-export-turn',
            input: [{ type: 'text', text: secret }],
          })
          await settled.promise

          using db = new Database(path, { readonly: true })
          const eventCount = () =>
            db.query('SELECT count(*) AS count FROM harness_events').get()
          const before = eventCount()
          const params = { threadId, limit: 1 }
          expect(
            (await owner.call('rollout/export', { threadId })).error.data,
          ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
          const snapshot = await owner.result('diagnostics/read', params)
          expect(snapshot.entries).toHaveLength(1)
          expect(snapshot.omittedInWindow).toBeGreaterThan(0)
          expect(
            (await owner.call('diagnostics/export', params)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          allowed = true
          expect(
            (await guest.call('diagnostics/export', params)).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })

          const { artifact } = await owner.result('diagnostics/export', params)
          const downloadUrl = (id: string) =>
            new URL(`/harness/artifacts/${id}`, url.href.replace(/^ws/, 'http'))
          const download = (
            id: string,
            identity?: string,
            init?: RequestInit,
          ) =>
            fetch(downloadUrl(id), {
              ...init,
              headers: {
                origin,
                ...(identity && { authorization: `Bearer ${identity}` }),
                ...init?.headers,
              },
            })
          const response = await download(artifact.artifactId, 'owner')
          expect(response.status).toBe(200)
          expect(response.headers.get('cache-control')).toBe('no-store')
          expect(response.headers.get('content-type')).toBe(artifact.mediaType)
          expect(response.headers.get('content-disposition')).toBe(
            'attachment; filename="thread-diagnostics.json"',
          )
          const body = await response.text()
          expect(Buffer.byteLength(body, 'utf8')).toBe(artifact.byteLength)
          expect(body).not.toContain(secret)
          const payload = DiagnosticsExportPackageSchema.parse(JSON.parse(body))
          expect(payload.diagnostics).toEqual(snapshot)
          expect(Object.keys(payload.manifest).sort()).toEqual([
            'createdAt',
            'kind',
            'version',
          ])
          expect(body).not.toMatch(
            /providerConfig|modelRequestSnapshot|request_json|input_upper_bound_tokens|context_evidence_json/u,
          )
          expect(payload.manifest.createdAt + retentionMs).toBe(
            artifact.expiresAt,
          )

          for (const [identity, status] of [
            ['guest', 404],
            ['other', 404],
            [undefined, 401],
          ] as const) {
            const denied = await download(artifact.artifactId, identity)
            expect(denied.status).toBe(status)
            expect(await denied.text()).toBe('')
          }
          expect(
            (
              await download(artifact.artifactId, 'owner', {
                headers: { origin: 'https://unrelated.test' },
              })
            ).status,
          ).toBe(403)
          expect((await download(crypto.randomUUID(), 'owner')).status).toBe(
            404,
          )
          expect(
            (await owner.call('diagnostics/export', params)).error.data,
          ).toMatchObject({ code: 'RESOURCE_EXHAUSTED', retryable: true })
          expect(
            await (await download(artifact.artifactId, 'owner')).text(),
          ).toBe(body)

          // 在同一次下载的入站鉴权和 SQLite 核对之间撤权，不能交付已缓存的包。
          let firstCheck = true
          waitForHttp = async () => {
            if (!firstCheck) allowed = false
            firstCheck = false
          }
          expect((await download(artifact.artifactId, 'owner')).status).toBe(
            404,
          )
          waitForHttp = undefined
          expect((await download(artifact.artifactId, 'owner')).status).toBe(
            404,
          )
          allowed = true
          offset = retentionMs
          expect((await download(artifact.artifactId, 'owner')).status).toBe(
            404,
          )

          const replacement = (await owner.result('diagnostics/export', params))
            .artifact
          expect(replacement.artifactId).not.toBe(artifact.artifactId)
          expect(eventCount()).toEqual(before)
          // 真正的 HTTP 请求中止必须取消正在等待的授权查询。
          const allowPrepare = Promise.withResolvers<AbortSignal>()
          waitForHttp = async (signal) => {
            allowPrepare.resolve(signal)
            await releaseCancelled.promise
          }
          const clientAbort = new AbortController()
          const cancelledFetch = download(replacement.artifactId, 'owner', {
            signal: clientAbort.signal,
          }).then(
            () => false,
            () => true,
          )
          const requestSignal = await allowPrepare.promise
          const sawRequestAbort = Promise.withResolvers<void>()
          requestSignal.addEventListener(
            'abort',
            () => sawRequestAbort.resolve(),
            { once: true },
          )
          clientAbort.abort()
          expect(await cancelledFetch).toBe(true)
          await sawRequestAbort.promise
          releaseCancelled.resolve()

          const entered = Promise.withResolvers<AbortSignal>()
          waitForHttp = async (signal) => {
            entered.resolve(signal)
            await release.promise
          }
          const result = download(replacement.artifactId, 'owner').catch(
            () => undefined,
          )
          const signal = await entered.promise
          const aborted = Promise.withResolvers<void>()
          signal.addEventListener('abort', () => aborted.resolve(), {
            once: true,
          })
          const stopping = host.shutdown(shutdownOptions(offset))
          await aborted.promise
          expect(host.phase()).toBe('stopping')
          const ownerRow = () =>
            db
              .query(
                'SELECT host_epoch FROM harness_host_ownership WHERE singleton = 1',
              )
              .get()
          expect(ownerRow()).toEqual({ host_epoch: hostEpoch })
          release.resolve()
          expect(await stopping).toMatchObject({ status: 'stopped' })
          expect(ownerRow()).toEqual({ host_epoch: null })
          const stoppedResponse = await result
          if (stoppedResponse) {
            expect(stoppedResponse.status).toBe(503)
            expect(await stoppedResponse.text()).toBe('')
          }
          await expect(
            download(replacement.artifactId, 'owner'),
          ).rejects.toThrow()
        } finally {
          releaseCancelled.resolve()
          release.resolve()
          try {
            await Promise.all(sockets.map((wire) => wire.close()))
          } finally {
            expect(await host.shutdown(shutdownOptions(offset))).toMatchObject({
              status: 'stopped',
            })
          }
        }
      }),
    20_000,
  )
}
