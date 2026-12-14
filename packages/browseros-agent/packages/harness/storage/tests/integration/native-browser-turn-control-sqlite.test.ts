import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import {
  ApprovalRespondResultSchema,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import {
  NATIVE_BROWSER_ENTERED,
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NATIVE_BROWSER_REVOKE,
  NATIVE_BROWSER_SNAPSHOT,
  NativeBrowserGrantReceiptSchema,
  NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import {
  NATIVE_CLIENT_CONNECT,
  NATIVE_CLIENT_CONNECTION,
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import {
  HARNESS_ERROR_CODES,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import type { HostLifecycle } from '../../../boot/src/lifecycle/host-runtime'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  browserPresetRootSummary,
  browserPresetTurnInput,
  startBrowserPresetProvider,
} from '../fixtures/deepseek-sse'
import { readPresetSummary, readPresetTurn } from '../fixtures/preset'
import { waitForValue } from '../fixtures/tool-task'
import { connectWire, origin } from '../fixtures/wire-client'

const extensionId = 'a'.repeat(32)
const extensionOrigin = `chrome-extension://${extensionId}`
const profileBinding = {
  profileId: 'browser-profile',
  subjectId: 'browser-subject',
}
const originalRequestId = 'signed-browser-original'
const receiptMethod = 'browser/turn/approval/receipt/read'
const resultMethod = 'browser/turn/result/read'

/** 对照独立 SQLite 连接，根正文成功与否取决于实际 AX 派发。 */
async function verifySettledSummary(
  path: string,
  db: Database,
  reopened: ReturnType<typeof connectWire>,
  fourth: ReturnType<typeof connectWire>,
  target: { threadId: string; turnId: string },
  outcome: 'approved' | 'rejected' | 'snapshot-failed',
) {
  const rootText = readPresetSummary(path, target.threadId, target.turnId)
  assert(rootText)
  expect(rootText.text).toBe(browserPresetRootSummary)
  const summary = outcome === 'approved' ? rootText : null
  expect(await reopened.result(resultMethod, target)).toEqual({ summary })
  expect(await fourth.result(resultMethod, target)).toEqual({ summary })
  if (outcome === 'rejected') return

  const child = db
    .query<{ child_thread_id: string; child_turn_id: string }, []>(
      'SELECT child_thread_id, child_turn_id FROM harness_delegations',
    )
    .get()
  assert(child)
  const childTarget = {
    threadId: child.child_thread_id,
    turnId: child.child_turn_id,
  }
  expect(
    (await reopened.call(resultMethod, childTarget)).error.data,
  ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
  expect(
    db
      .query(`SELECT json_extract(snapshot_json, '$.status') AS status
        FROM harness_tool_invocations WHERE thread_id = ? AND turn_id = ?
        AND dispatch_claimed = 1`)
      .all(childTarget.threadId, childTarget.turnId),
  ).toEqual([{ status: outcome === 'approved' ? 'succeeded' : 'failed' }])
}

/** 在真实提交之后、App Server 写回之前暂缓第一条回执。 */
function holdFirstReceipt(
  host: HostLifecycle,
  entered: () => void,
  released: Promise<void>,
  record: () => number,
): HostLifecycle {
  return Object.create(host, {
    startBrowserTurn: {
      get() {
        const start = host.startBrowserTurn
        if (!start) return null
        return (async (principal, params, selection) => {
          const first =
            params.clientRequestId === originalRequestId && record() === 1
          const result = await start(principal, params, selection)
          if (first && result.ok) {
            entered()
            await released
          }
          return result
        }) satisfies typeof start
      },
    },
  })
}

for (const composition of ['static', 'cordis'] as const) {
  test.each(['revoked', 'approved', 'rejected', 'snapshot-failed'] as const)(
    `${composition} 签名连接核对原接纳并按原授予处理 Browser 审批 (%s)`,
    (outcome) => {
      const snapshotResult =
        outcome === 'approved'
          ? { outcome: 'ok', text: 'original browser tab' }
          : { outcome: 'unavailable' }
      return withSqliteFile(async (path) => {
        const provider = await startBrowserPresetProvider(path)
        using _server = provider.server
        const identity = {
          browserEpoch: crypto.randomUUID(),
          launchId: crypto.randomUUID(),
          profileBinding,
        }
        const product = createNativeProductOptions(
          { database: path, identity, extensionId },
          provider.config,
        )
        const listening = Promise.withResolvers<URL>()
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const input = new PassThrough()
        const output = new PassThrough()
        const reader = createInterface({ input: output })
        const lines = reader[Symbol.asyncIterator]()
        const wires = new Set<ReturnType<typeof connectWire>>()
        const deadline = AbortSignal.timeout(16_000)
        const expire = () => {
          listening.reject(deadline.reason)
          entered.reject(deadline.reason)
          release.resolve()
          reader.close()
          input.end()
        }
        void listening.promise.catch(() => {})
        void entered.promise.catch(() => {})
        deadline.addEventListener('abort', expire, { once: true })
        let submissions = 0
        const run = runNativeHost({
          ...product,
          identity,
          input,
          output,
          createHost: async (options) =>
            holdFirstReceipt(
              await createHostLifecycle({
                ...options,
                composition,
              }),
              entered.resolve,
              release.promise,
              () => ++submissions,
            ),
          clientControl: {
            ...product.clientControl,
            allowedOrigins: [...product.clientControl.allowedOrigins, origin],
            authenticate: (request) =>
              request.headers.get('authorization') === 'Bearer fixture-owner'
                ? profileBinding
                : null,
            onListening: listening.resolve,
          },
        })
        void run.catch(listening.reject)

        let sequence = 0
        const send = (frame: object) =>
          input.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
        async function privateRequest(
          method: string,
          params?: object,
          id: string | number = ++sequence,
        ) {
          send({ id, method, params })
          const line = await lines.next()
          assert(!line.done)
          const reply = parseJsonRpcMessage(line.value)
          assert(reply.success && reply.data.id === id)
          return reply.data
        }
        async function presentGrant(
          grantId: string,
          profileId = profileBinding.profileId,
          expiresAt = Date.now() + 30_000,
        ) {
          return privateRequest(
            NATIVE_BROWSER_GRANT,
            { ...profileBinding, profileId, grantId, expiresAt },
            `browser:grant:${grantId}`,
          )
        }
        async function signedWire(endpoint: URL) {
          const reply = await privateRequest(NATIVE_CLIENT_CONNECT, {
            extensionId,
          })
          const connection = NativeClientConnectionSchema.parse(reply.result)
          expect(connection.hostEpoch).toBe(product.bootstrap.hostEpoch)
          const wire = connectWire(endpoint, {
            origin: extensionOrigin,
            'sec-websocket-protocol': `${NATIVE_CLIENT_WEBSOCKET_PROTOCOL}, ${NATIVE_CLIENT_TICKET_PREFIX}${connection.ticket}`,
          })
          wires.add(wire)
          return wire
        }
        try {
          const url = await listening.promise
          const hello = await privateRequest(HOST_IPC_HANDSHAKE_METHOD, {
            ...identity,
            ipcVersion: HOST_IPC_VERSION,
            browserGateway: NATIVE_BROWSER_GATEWAY,
            clientConnection: NATIVE_CLIENT_CONNECTION,
          })
          const negotiated = HostIpcHandshakeResultSchema.parse(
            hello.result,
          ).capabilities
          expect(negotiated.browserGateway).toBe(NATIVE_BROWSER_GATEWAY)
          expect(negotiated.clientConnection).toBe(NATIVE_CLIENT_CONNECTION)
          const ordinary = connectWire(url, 'Bearer fixture-owner')
          wires.add(ordinary)
          await ordinary.initialize()
          expect(
            (await ordinary.call('browser/turn/thread/create', undefined)).error
              .data,
          ).toMatchObject({
            code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
          })
          await ordinary.close()

          const first = await signedWire(url)
          const firstSession = (await first.initialize()).session.connectionId
          const second = await signedWire(url)
          await second.initialize()
          expect(
            await second.result('workspace/read/grant/current', undefined),
          ).toEqual({ workspaceId: null })
          const { thread } = await first.result(
            'browser/turn/thread/create',
            undefined,
          )
          expect(thread.agentDefinitionId).toBe('orchestrator')
          expect(thread.driver).toBe('native-loop')
          const oldGrant = crypto.randomUUID()
          const currentGrant = crypto.randomUUID()
          const foreignGrant = crypto.randomUUID()
          const expiredGrant = crypto.randomUUID()
          for (const id of [oldGrant, currentGrant])
            expect(
              NativeBrowserGrantReceiptSchema.parse(
                (await presentGrant(id)).result,
              ).grantId,
            ).toBe(id)
          expect(
            (await presentGrant(foreignGrant, 'different-profile')).error?.code,
          ).toBe(JSON_RPC_ERROR_CODES.INVALID_PARAMS)
          expect(
            (
              await presentGrant(
                expiredGrant,
                profileBinding.profileId,
                Date.now() - 1,
              )
            ).error?.code,
          ).toBe(JSON_RPC_ERROR_CODES.INVALID_REQUEST)
          using db = new Database(path, { readonly: true })
          const request = {
            threadId: thread.threadId,
            input: browserPresetTurnInput.input,
            clientRequestId: originalRequestId,
            grantId: currentGrant,
          }
          for (const grantId of [oldGrant, foreignGrant, expiredGrant])
            expect(
              (
                await first.call('browser/turn/start', {
                  ...request,
                  grantId,
                  clientRequestId: crypto.randomUUID(),
                })
              ).error.data,
            ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
          expect(
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ).toEqual({ n: 0 })
          expect(provider.received).toEqual([])

          const lost = first.result('browser/turn/start', request)
          void lost.catch(() => {})
          await entered.promise
          const original = await second.result('browser/turn/start', request)
          expect(original.status).toBe('created')
          expect(
            readPresetTurn(path, original.turnId).admission.receipt,
          ).toEqual(original)
          await first.disconnect()
          await expect(lost).rejects.toBeDefined()
          release.resolve()
          const third = await signedWire(url)
          const nextSession = (await third.initialize()).session.connectionId
          expect(nextSession).not.toBe(firstSession)
          expect(submissions).toBe(2)
          for (const override of [
            { grantId: oldGrant },
            { input: [{ type: 'text' as const, text: '不同原文' }] },
          ])
            expect(
              (
                await second.call('browser/turn/start', {
                  ...request,
                  ...override,
                })
              ).error.data,
            ).toMatchObject({
              code: HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
            })
          const approval = db.query<
            { request_json: string; requested_seq: number },
            []
          >(
            'SELECT request_json, requested_seq FROM harness_tool_approvals WHERE decision_json IS NULL',
          )
          const pending = await waitForValue(() => approval.get() ?? undefined)
          const originalApproval = PendingApprovalSchema.parse(
            JSON.parse(pending.request_json),
          )
          const target = {
            threadId: original.threadId,
            turnId: original.turnId,
          }
          for (const wrong of [
            { ...target, threadId: crypto.randomUUID() },
            { ...target, turnId: crypto.randomUUID() },
          ]) {
            expect(
              (await third.call('browser/turn/approval/read', wrong)).error
                .data,
            ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
            expect(
              (await third.call(resultMethod, wrong)).error.data,
            ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
          }
          const view = await third.result('browser/turn/approval/read', target)
          expect(view.snapshot.turn).toMatchObject({
            ...target,
            acceptedSeq: original.acceptedSeq,
            status: 'running',
          })
          expect(view.snapshot.throughSeq).toBeGreaterThanOrEqual(
            pending.requested_seq,
          )
          expect(view.pendingApproval).toEqual(originalApproval)
          expect(await third.result(resultMethod, target)).toEqual({
            summary: null,
          })
          const approvalTarget = {
            ...target,
            approvalId: originalApproval.approvalId,
            invocationId: originalApproval.invocationId,
          }
          const answer = {
            ...approvalTarget,
            decision: outcome === 'rejected' ? 'reject' : 'approve_once',
          } as const
          const opposite = {
            ...approvalTarget,
            decision: outcome === 'rejected' ? 'approve_once' : 'reject',
          } as const
          expect(await third.result(receiptMethod, approvalTarget)).toEqual({
            receipt: null,
          })
          expect(
            await second.result('browser/turn/approval/read', target),
          ).toEqual(view)
          await second.close()
          const unsigned = connectWire(url, 'Bearer fixture-owner')
          wires.add(unsigned)
          await unsigned.initialize()
          expect(
            (await unsigned.call('browser/turn/approval/read', target)).error
              .data,
          ).toMatchObject({ code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED })
          expect(
            (await unsigned.call('approval/respond', answer)).error.data,
          ).toMatchObject({ code: HARNESS_ERROR_CODES.PERMISSION_DENIED })
          expect(
            (await unsigned.call(receiptMethod, approvalTarget)).error.data,
          ).toMatchObject({ code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED })
          expect(
            (await unsigned.call(resultMethod, target)).error.data,
          ).toMatchObject({ code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED })
          await unsigned.close()
          for (const key of [
            'threadId',
            'turnId',
            'invocationId',
            'approvalId',
          ] as const) {
            const wrong = { ...approvalTarget, [key]: crypto.randomUUID() }
            expect(
              (await third.call(receiptMethod, wrong)).error.data,
            ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
            expect(
              (
                await third.call('approval/respond', {
                  ...wrong,
                  decision: answer.decision,
                })
              ).error.data,
            ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
          }
          expect(approval.get()).toEqual(pending)
          expect(provider.received).toHaveLength(1)
          expect(readPresetTurn(path, original.turnId).dispatches).toEqual([])
          if (outcome !== 'revoked') {
            const fourth = await signedWire(url)
            await fourth.initialize()
            const [recorded, repeated] = await Promise.all([
              third.result('approval/respond', answer),
              fourth.result('approval/respond', answer),
            ])
            expect(recorded).toMatchObject({ ...answer, status: 'recorded' })
            expect(repeated).toEqual(recorded)
            if (outcome !== 'rejected') {
              const line = await lines.next()
              assert(!line.done)
              const parsed = parseJsonRpcMessage(line.value)
              assert(
                parsed.success &&
                  parsed.data.method === NATIVE_BROWSER_SNAPSHOT,
              )
              const { grantId, invocationId } =
                NativeBrowserSnapshotSchema.parse(parsed.data.params)
              expect(grantId).toBe(currentGrant)
              // 暂缓原快照回复，签名读取必须仍能观察批准后的根 Turn。
              const inFlight = await fourth.result(
                'browser/turn/approval/read',
                target,
              )
              expect(inFlight.snapshot.turn).toMatchObject({
                ...target,
                acceptedSeq: original.acceptedSeq,
                status: 'running',
              })
              expect(inFlight.snapshot.throughSeq).toBeGreaterThanOrEqual(
                recorded.decidedSeq,
              )
              expect(inFlight.pendingApproval).toBeNull()
              expect(await fourth.result(resultMethod, target)).toEqual({
                summary: null,
              })
              send({
                method: NATIVE_BROWSER_ENTERED,
                params: { grantId, invocationId },
              })
              send({
                id: parsed.data.id,
                result: {
                  grantId,
                  invocationId,
                  status: 'exited',
                  ...snapshotResult,
                },
              })
            }
            const done = db.query(
              "SELECT turn_id FROM harness_turns WHERE turn_id = ? AND status = 'completed'",
            )
            await waitForValue(() => done.get(original.turnId) ?? undefined)
            send({
              method: NATIVE_BROWSER_REVOKE,
              params: { grantId: currentGrant },
            })
            await privateRequest('health/ping')
            expect(await fourth.result('approval/respond', answer)).toEqual(
              recorded,
            )
            expect(
              (await fourth.call('approval/respond', opposite)).error.data,
            ).toMatchObject({ code: HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT })
            await third.close()
            const reopened = await signedWire(url)
            await reopened.initialize()
            const terminal = await reopened.result(
              'browser/turn/approval/read',
              target,
            )
            const terminalRow = db
              .query<
                { turn_json: string; through_seq: number },
                [string, string]
              >(
                `SELECT u.turn_json, t.through_seq FROM harness_turns u
                 JOIN harness_threads t USING(profile_id, thread_id)
                 WHERE u.thread_id = ? AND u.turn_id = ?`,
              )
              .get(target.threadId, target.turnId)
            assert(terminalRow)
            expect(terminal).toEqual({
              snapshot: {
                turn: JSON.parse(terminalRow.turn_json),
                throughSeq: terminalRow.through_seq,
              },
              pendingApproval: null,
            })
            expect(terminal.snapshot.turn).toMatchObject({
              ...target,
              acceptedSeq: original.acceptedSeq,
              status: 'completed',
            })
            await verifySettledSummary(
              path,
              db,
              reopened,
              fourth,
              target,
              outcome,
            )
            expect(
              await reopened.result(receiptMethod, approvalTarget),
            ).toEqual({ receipt: recorded })
            expect(
              await reopened.result(receiptMethod, approvalTarget),
            ).toEqual({ receipt: recorded })

            const decisions = db
              .query<
                { decision_json: string; consumption_id: string | null },
                []
              >(
                'SELECT decision_json, consumption_id FROM harness_tool_approvals WHERE decision_json IS NOT NULL',
              )
              .all()
            expect(decisions).toHaveLength(1)
            assert(decisions[0])
            expect(
              ApprovalRespondResultSchema.parse(
                JSON.parse(decisions[0].decision_json),
              ),
            ).toEqual(recorded)
            // 拒绝只结算父调用，任何 Browser 子 Turn 或派发都使验收失败。
            const expected =
              outcome !== 'rejected'
                ? {
                    consumption: expect.stringMatching(/.+/),
                    children: 1,
                    invocation: { dispatch_claimed: 1, error: null },
                    dispatches: ['delegate_agent'],
                    requests: 4,
                  }
                : {
                    consumption: null,
                    children: 0,
                    invocation: {
                      dispatch_claimed: 0,
                      error: 'approval-rejected',
                    },
                    dispatches: [],
                    requests: 2,
                  }
            expect(decisions[0].consumption_id).toEqual(expected.consumption)
            expect(
              db
                .query(`SELECT seq FROM harness_events WHERE thread_id = ?
                  AND json_extract(event_json, '$.type') = 'approval/decided'`)
                .all(target.threadId),
            ).toEqual([{ seq: recorded.decidedSeq }])
            expect(
              db.query('SELECT count(*) AS n FROM harness_delegations').get(),
            ).toEqual({ n: expected.children })
            expect(
              db.query('SELECT count(*) AS n FROM harness_turns').get(),
            ).toEqual({ n: 1 + expected.children })
            expect(
              db
                .query(`SELECT dispatch_claimed,
                  json_extract(snapshot_json, '$.error.code') AS error
                  FROM harness_tool_invocations WHERE invocation_id = ?`)
                .get(approvalTarget.invocationId),
            ).toEqual(expected.invocation)
            expect(readPresetTurn(path, original.turnId).dispatches).toEqual(
              expected.dispatches,
            )
            expect(provider.received).toHaveLength(expected.requests)
            return
          }
          send({
            method: NATIVE_BROWSER_REVOKE,
            params: { grantId: currentGrant },
          })
          await privateRequest('health/ping')
          expect(await third.result(resultMethod, target)).toEqual({
            summary: null,
          })
          expect(await third.result(receiptMethod, approvalTarget)).toEqual({
            receipt: null,
          })
          expect(
            (await third.call('approval/respond', answer)).error.data,
          ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
          expect(
            (await third.call('approval/respond', opposite)).error.data,
          ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
          expect(
            (await third.result('browser/turn/approval/read', target))
              .pendingApproval,
          ).toBeNull()
          expect(approval.get()).toEqual(pending)
          expect(await third.result('browser/turn/start', request)).toEqual(
            original,
          )
          expect(
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ).toEqual({ n: 1 })
          expect(
            db.query('SELECT count(*) AS n FROM harness_delegations').get(),
          ).toEqual({ n: 0 })
        } finally {
          deadline.removeEventListener('abort', expire)
          release.resolve()
          await Promise.all([...wires].map((wire) => wire.close()))
          input.end()
          reader.close()
          await run
        }
        const successor = await createSqliteStorage(
          sqliteOptions(path, 'signed-browser-successor'),
        )
        await successor.owner.close()
      })
    },
    22_000,
  )
}
