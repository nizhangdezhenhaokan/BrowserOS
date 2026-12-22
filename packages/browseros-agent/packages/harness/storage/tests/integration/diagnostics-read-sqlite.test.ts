import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const hostEpoch = 'diagnostics-read-sqlite'
const secret = 'private-user-prompt'

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 正式 Client 读取提交后的诊断，隔离主体并复核撤权和取消`,
    () =>
      withSqliteFile(async (path) => {
        const f = loopFixture(
          path,
          modelFixture({ argumentsText: () => '2', finalStep: 2 }),
          true,
          undefined,
          hostEpoch,
          composition === 'static' ? 'static' : 'plugin',
        )
        const otherSubject = {
          ...f.own,
          subjectId: 'diagnostics-other-subject',
        }
        const allowed = scope(hostEpoch, 'read').authorization
        let policyRevision = allowed.policyRevision
        let active = true
        let onStorageRead: (() => void) | undefined
        let onAccess: ((signal: AbortSignal) => Promise<void>) | undefined
        let writes = 0
        const diagnosticsAccess = createCallerAccess(
          hostEpoch,
          async (request, options) => {
            expect(request.access).toBe('read')
            expect(request.operation).toEqual({
              method: 'diagnostics/read',
              target: { threadId: expect.any(String) },
            })
            const signal = options?.signal
            if (!signal) throw new Error('缺少 WebSocket 读取消信号')
            await onAccess?.(signal)
            return active
              ? { allowed: true, authorization: { ...allowed, policyRevision } }
              : { allowed: false }
          },
        )
        const transport = createHarnessWebSocket({
          hostEpoch,
          port: 0,
          serverInfo: { name: 'diagnostics-read', version: '1' },
          allowedOrigins: [origin],
          maxConnections: 3,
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
            observability: {
              recentDiagnostics: {},
              ...(composition === 'cordis' && {
                sink: {
                  write() {
                    writes++
                    throw new Error('private sink failure')
                  },
                },
              }),
            },
            core: {
              ...f.options.core,
              callerAccess: {
                hostEpoch,
                resolve: (caller, request, options) =>
                  request.method === 'diagnostics/read'
                    ? diagnosticsAccess.resolve(caller, request, options)
                    : f.options.core.callerAccess.resolve(
                        caller,
                        request,
                        options,
                      ),
              },
            },
            storage: {
              ...f.options.storage,
              async resolveAccess(input, options) {
                if (
                  input.access === 'read' &&
                  input.principal.subjectId === otherSubject.subjectId
                )
                  return { type: 'profile' }
                const decision = await f.options.storage.resolveAccess(
                  input,
                  options,
                )
                const interrupt = onStorageRead
                onStorageRead = undefined
                if (input.access === 'read') interrupt?.()
                return decision
              },
            },
          },
          controlPlane: transport,
          startupRollbackTimeoutMs: 5000,
          ...(composition === 'static'
            ? { composition }
            : { composition, plugins: toolPlugin(f) }),
        })
        const cleanup: Array<() => Promise<void>> = []
        const release = Promise.withResolvers<void>()
        try {
          await host.start()
          const url = transport.url()
          if (!url) throw new Error('WebSocket 未启动')
          const connect = (identity: string) => {
            const wire = connectWire(url, `Bearer ${identity}`)
            cleanup.push(wire.close)
            return wire
          }
          const owner = connect('owner')
          const guest = connect('guest')
          const other = connect('other')
          await Promise.all([
            owner.initialize(),
            guest.initialize(),
            other.initialize(),
          ])
          const {
            thread: { threadId },
          } = await owner.result('thread/create', {})
          const params = { threadId }
          expect(
            (await owner.call('diagnostics/export', params)).error.data,
          ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
          const settled = Promise.withResolvers<void>()
          await owner.client.subscribeThread(
            { threadId, afterSeq: 0 },
            {
              applyEvent(event) {
                if (event.type === 'turn/settled') settled.resolve()
              },
            },
          )
          const { turnId } = await owner.result('turn/start', {
            threadId,
            clientRequestId: 'diagnostic-turn',
            input: [{ type: 'text', text: secret }],
          })
          const target = { threadId, turnId }
          await settled.promise
          expect((await owner.result('turn/read', target)).turn.status).toBe(
            'completed',
          )
          const snapshot = await owner.result('diagnostics/read', {
            ...params,
            limit: 64,
          })
          expect(snapshot).toMatchObject({
            ...params,
            coverage: 'retained-window',
            omittedInWindow: 0,
          })
          expect(JSON.stringify(snapshot)).not.toContain(secret)
          expect(JSON.stringify(snapshot)).not.toContain('private sink failure')
          expect(
            snapshot.entries.every((entry) => entry.turnId === turnId),
          ).toBe(true)
          const finish = snapshot.entries.find(
            (entry) => entry.operation === 'turn/commit',
          )
          const model = snapshot.entries.find(
            (entry) => entry.operation === 'model/request' && entry.model,
          )?.model
          const tool = snapshot.entries.find(
            (entry) => entry.operation === 'tool/commit',
          )?.invocationId
          if (!finish?.event || !model || !tool)
            throw new Error('缺少提交、模型或工具的诊断关联')
          expect(finish.state).toBe('completed')
          const original = (await owner.result('turn/read', target)).turn
          const scoped = await owner.result('diagnostics/read', {
            ...params,
            limit: 64,
            execution: { turnId, acceptedSeq: original.acceptedSeq },
          })
          expect(scoped).toEqual(snapshot)

          using db = new Database(path, { readonly: true })
          const before = () =>
            db.query('SELECT count(*) AS count FROM harness_events').get()
          const committed = before()
          expect(
            db
              .query(`SELECT event_id, seq, json_extract(event_json, '$.type') AS type
          FROM harness_events WHERE profile_id = ? AND thread_id = ? AND event_id = ?`)
              .get(f.own.profileId, threadId, finish.event.eventId),
          ).toEqual({
            event_id: finish.event.eventId,
            seq: finish.event.seq,
            type: 'turn/settled',
          })
          expect(
            db
              .query(`SELECT model_request_id, attempt FROM harness_model_attempts
          WHERE thread_id = ? AND turn_id = ? AND model_request_id = ? AND attempt = ?`)
              .get(threadId, turnId, model.modelRequestId, model.attempt),
          ).toEqual({
            model_request_id: model.modelRequestId,
            attempt: model.attempt,
          })
          expect(
            db
              .query(
                'SELECT invocation_id FROM harness_tool_invocations WHERE thread_id = ? AND turn_id = ? AND invocation_id = ?',
              )
              .get(threadId, turnId, tool),
          ).toEqual({ invocation_id: tool })
          expect(db.query('PRAGMA user_version').get()).toEqual({
            user_version: 29,
          })
          if (composition === 'cordis') expect(writes).toBeGreaterThan(0)

          expect(
            await owner.result('diagnostics/read', { ...params, limit: 1 }),
          ).toEqual({
            ...snapshot,
            entries: snapshot.entries.slice(0, 1),
            omittedInWindow: snapshot.entries.length - 1,
          })
          expect(await other.result('diagnostics/read', params)).toEqual({
            ...params,
            coverage: 'retained-window',
            entries: [],
            omittedInWindow: 0,
          })
          const unrelated = (await owner.result('thread/create', {})).thread
            .threadId
          expect(
            (await owner.result('diagnostics/read', { threadId: unrelated }))
              .entries,
          ).toEqual([])
          for (const [wire, target] of [
            [guest, params],
            [owner, { threadId: 'missing-thread' }],
          ] as const) {
            expect(
              (await wire.call('diagnostics/read', target)).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          }
          const afterThread = before()
          expect(afterThread).not.toEqual(committed)

          active = false
          expect(
            (await owner.call('diagnostics/read', params)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          active = true
          onStorageRead = () => {
            policyRevision = 'policy-rotated'
          }
          expect(
            (await owner.call('diagnostics/read', params)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          policyRevision = allowed.policyRevision
          expect(
            (await owner.result('diagnostics/read', { ...params, limit: 64 }))
              .entries,
          ).toEqual(snapshot.entries)
          expect(before()).toEqual(afterThread)

          const started = Promise.withResolvers<void>()
          const aborted = Promise.withResolvers<void>()
          onAccess = async (signal) => {
            started.resolve()
            signal.addEventListener('abort', () => aborted.resolve(), {
              once: true,
            })
            await release.promise
          }
          const cancelled = owner.result('diagnostics/read', params).then(
            () => false,
            () => true,
          )
          await started.promise
          await owner.disconnect()
          await aborted.promise
          release.resolve()
          expect(await cancelled).toBe(true)
          onAccess = undefined
          await owner.initialize()
          expect(
            await owner.result('diagnostics/read', { ...params, limit: 64 }),
          ).toEqual(snapshot)
        } finally {
          release.resolve()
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
