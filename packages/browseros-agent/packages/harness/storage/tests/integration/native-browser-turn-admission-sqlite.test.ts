import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  NATIVE_BROWSER_ENTERED,
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NATIVE_BROWSER_REVOKE,
  NATIVE_BROWSER_SNAPSHOT,
  NativeBrowserGrantReceiptSchema,
  NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import { HostIpcHandshakeResultSchema } from '@browseros/harness-protocol/native/host-ipc'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import type { NativeBrowserTurn } from '../../../../../apps/server/src/harness/native-browser-turn'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import type {
  HostControlPlaneServices,
  HostLifecycle,
} from '../../../boot/src/lifecycle/host-runtime'
import {
  loseSqliteCommitAcknowledgement,
  requireSuccess,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  browserPresetTurnInput,
  startBrowserPresetProvider,
} from '../fixtures/deepseek-sse'
import { settleNativeBrowserDelegation } from '../fixtures/delegate-agent-setup'
import { readPresetTurn } from '../fixtures/preset'
import { waitForValue } from '../fixtures/tool-task'

const stale = {
  ok: false,
  error: { data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE } },
}
const conflict = {
  ok: false,
  error: { data: { code: HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT } },
}

/** 只在验收中控制事务的末次活授权读取，写入仍由真实 SQLite 回滚。 */
function interruptFinalGrantCheck(
  host: HostLifecycle,
  stop: () => boolean,
): HostLifecycle {
  return Object.create(host, {
    startBrowserTurn: {
      get() {
        const start = host.startBrowserTurn
        if (!start || !stop()) return start
        return ((principal, params, selection) => {
          let checked = 0
          return start(principal, params, {
            ...selection,
            readTab: (id) => (++checked === 3 ? null : selection.readTab(id)),
          })
        }) satisfies typeof start
      },
    },
  })
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} Browser Turn 绑定原授予，原提交只结算一次`,
    () =>
      withSqliteFile(async (path) => {
        const profileBinding = {
          profileId: 'browser-profile',
          subjectId: 'browser-subject',
        }
        const identity = {
          browserEpoch: crypto.randomUUID(),
          launchId: crypto.randomUUID(),
          profileBinding,
        }
        const provider = await startBrowserPresetProvider(path)
        using _server = provider.server
        const gatewayReady = Promise.withResolvers<HostControlPlaneServices>()
        const ready = Promise.withResolvers<NativeBrowserTurn>()
        const product = createNativeProductOptions(
          { database: path, identity, extensionId: 'a'.repeat(32) },
          {
            ...provider.config,
            onGrant: (_grant, services) => gatewayReady.resolve(services),
          },
        )
        const { hostEpoch } = product.bootstrap
        const who = {
          type: 'internal',
          hostEpoch,
          principal: profileBinding,
        } as const
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        let pausePlan = true
        let revokeDuringWrite = false
        const core = product.bootstrap.core
        assert(core.modelCatalog)
        const resolvePlan = core.resolveAdmissionPlan
        const input = new PassThrough()
        const output = new PassThrough()
        const reader = createInterface({ input: output })
        const lines = reader[Symbol.asyncIterator]()
        const deadline = AbortSignal.timeout(16_000)
        deadline.addEventListener(
          'abort',
          () => {
            reader.close()
            input.end()
          },
          { once: true },
        )
        const run = runNativeHost({
          ...product,
          bootstrap: {
            ...product.bootstrap,
            core: {
              ...core,
              async resolveAdmissionPlan(request, signal) {
                const plan = await resolvePlan(request, signal)
                if (request.browserTab && pausePlan) {
                  pausePlan = false
                  entered.resolve()
                  await release.promise
                }
                return plan
              },
            },
          },
          identity,
          input,
          output,
          createHost: async (options) =>
            interruptFinalGrantCheck(
              await createHostLifecycle({ ...options, composition }),
              () => revokeDuringWrite,
            ),
          onBrowserTurnReady: ready.resolve,
        })
        const earlyExit = run.then(() => {
          throw new Error('Browser 测试 Host 提前退出')
        })
        void earlyExit.catch(() => {})
        const send = (frame: object) =>
          input.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
        async function next() {
          const line = await lines.next()
          assert(!line.done)
          const frame = parseJsonRpcMessage(line.value)
          assert(frame.success)
          return frame.data
        }
        async function install(grantId: string) {
          const expiresAt = Date.now() + 30_000
          send({
            id: `browser:grant:${grantId}`,
            method: NATIVE_BROWSER_GRANT,
            params: { ...profileBinding, grantId, expiresAt },
          })
          const reply = await next()
          expect(NativeBrowserGrantReceiptSchema.parse(reply.result)).toEqual({
            hostEpoch,
            grantId,
            expiresAt,
          })
        }
        async function revoke(grantId: string) {
          send({ method: NATIVE_BROWSER_REVOKE, params: { grantId } })
          send({ id: 'read-barrier', method: 'health/ping' })
          expect(await next()).toMatchObject({
            id: 'read-barrier',
            result: { status: 'ok' },
          })
        }
        try {
          const task = await Promise.race([ready.promise, earlyExit])
          send({
            id: 1,
            method: 'native/handshake',
            params: {
              ...identity,
              ipcVersion: 1,
              browserGateway: NATIVE_BROWSER_GATEWAY,
            },
          })
          expect(
            HostIpcHandshakeResultSchema.parse((await next()).result)
              .capabilities.browserGateway,
          ).toBe(NATIVE_BROWSER_GATEWAY)
          // 旧探针通知只借用现有观察器取得可信审批与查询入口。
          send({
            method: NATIVE_BROWSER_GRANT,
            params: {
              ...profileBinding,
              grantId: crypto.randomUUID(),
              expiresAt: Date.now() + 30000,
            },
          })
          const services = await Promise.race([gatewayReady.promise, earlyExit])
          const { thread } = requireSuccess(await task.createThread())
          const grantA = crypto.randomUUID()
          const grantB = crypto.randomUUID()
          const original = {
            ...browserPresetTurnInput,
            threadId: thread.threadId,
            grantId: grantA,
          }
          await install(grantA)
          const staleStart = task.start(original)
          try {
            await Promise.race([entered.promise, earlyExit])
            await install(grantB)
          } finally {
            release.resolve()
          }
          expect(await staleStart).toMatchObject(stale)
          const current = { ...original, grantId: grantB }
          const query = {
            threadId: current.threadId,
            clientRequestId: current.clientRequestId,
            input: current.input,
            browserGrantFingerprint: createHash('sha256')
              .update('browseros-browser-grant:v1\n')
              .update(grantB)
              .digest('hex'),
          }
          revokeDuringWrite = true
          expect(await task.start(current)).toMatchObject(stale)
          revokeDuringWrite = false
          expect(requireSuccess(await task.readAdmission(query))).toEqual({
            receipt: null,
          })
          using db = new Database(path, { readonly: true })
          expect(
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ).toEqual({ n: 0 })
          expect(provider.received).toEqual([])

          const [first, repeated] = await Promise.all([
            task.start(current),
            task.start(current),
          ])
          const receipt = requireSuccess(first)
          expect(requireSuccess(repeated)).toEqual(receipt)
          const target = { threadId: receipt.threadId, turnId: receipt.turnId }
          const settlement = settleNativeBrowserDelegation(
            services,
            target,
            who,
            deadline,
          )
          void settlement.catch(() => {})
          const operation = await next()
          expect(operation.method).toBe(NATIVE_BROWSER_SNAPSHOT)
          const { grantId, invocationId } = NativeBrowserSnapshotSchema.parse(
            operation.params,
          )
          expect(grantId).toBe(grantB)
          send({
            method: NATIVE_BROWSER_ENTERED,
            params: { grantId, invocationId },
          })
          send({
            id: operation.id,
            result: {
              grantId,
              invocationId,
              status: 'exited',
              outcome: 'ok',
              text: 'original browser tab',
            },
          })
          await settlement
          expect(
            requireSuccess(await services.facade.readTurn(who, target)).turn
              .status,
          ).toBe('completed')
          const { admission } = readPresetTurn(path, receipt.turnId)
          expect(admission.browserGrantFingerprint).toMatch(/^[a-f0-9]{64}$/)
          expect(JSON.stringify(admission)).not.toContain(grantB)
          expect(provider.received).toHaveLength(4)
          expect(
            db.query('SELECT count(*) AS n FROM harness_delegations').get(),
          ).toEqual({ n: 1 })

          await revoke(grantB)
          expect(requireSuccess(await task.readAdmission(query))).toEqual({
            receipt,
          })
          expect(
            await task.readAdmission({
              ...query,
              browserGrantFingerprint: 'f'.repeat(64),
            }),
          ).toMatchObject(conflict)
          expect(
            await task.readAdmission({
              ...query,
              input: [{ type: 'text', text: '修改原请求' }],
            }),
          ).toMatchObject(conflict)
          expect(
            requireSuccess(
              await task.readAdmission({
                ...query,
                clientRequestId: 'unaccepted-revoked',
              }),
            ),
          ).toEqual({ receipt: null })
          expect(requireSuccess(await task.start(current))).toEqual(receipt)
          expect(await task.start(original)).toMatchObject(conflict)
          expect(
            await task.start({
              ...current,
              input: [{ type: 'text', text: '修改原请求' }],
            }),
          ).toMatchObject(conflict)
          expect(
            await task.start({
              ...current,
              clientRequestId: 'unaccepted-revoked',
            }),
          ).toMatchObject(stale)
          expect(provider.received).toHaveLength(4)

          const grantC = crypto.randomUUID()
          await install(grantC)
          const later = requireSuccess(await task.createThread()).thread
          const accepted = requireSuccess(
            await task.start({
              ...current,
              threadId: later.threadId,
              grantId: grantC,
              clientRequestId: 'accepted-then-revoked',
            }),
          )
          const acceptedTarget = {
            threadId: accepted.threadId,
            turnId: accepted.turnId,
          }
          const approval = await waitForValue(async () => {
            const { events } = requireSuccess(
              await services.facade.readEvents(who, {
                threadId: accepted.threadId,
                afterSeq: 0,
              }),
            )
            for (const event of events) {
              if (
                event.type === 'approval/requested' &&
                event.turnId === accepted.turnId
              )
                return event.payload.approval
            }
            return undefined
          })
          await revoke(grantC)
          await services.respondApproval?.(who, {
            ...acceptedTarget,
            approvalId: approval.approvalId,
            invocationId: approval.invocationId,
            decision: 'approve_once',
          })
          await waitForValue(async () => {
            const { turn } = requireSuccess(
              await services.facade.readTurn(who, acceptedTarget),
            )
            return isTerminalTurnStatus(turn.status) ? turn.status : undefined
          })
          expect(
            db.query('SELECT count(*) AS n FROM harness_delegations').get(),
          ).toEqual({ n: 1 })
          expect(
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ).toEqual({ n: 3 })

          const grantD = crypto.randomUUID()
          await install(grantD)
          const pendingThread = requireSuccess(await task.createThread()).thread
          const pending = {
            ...current,
            threadId: pendingThread.threadId,
            grantId: grantD,
            clientRequestId: 'browser-unconfirmed',
          }
          const beforeUnknown = provider.received.length
          {
            using fault = loseSqliteCommitAcknowledgement(
              "SELECT 1 FROM harness_turns WHERE client_request_id = 'browser-unconfirmed'",
            )
            expect(await task.start(pending)).toMatchObject({
              ok: false,
              error: {
                data: { code: HARNESS_ERROR_CODES.RESULT_INDETERMINATE },
              },
            })
            expect(fault.lost()).toBe(true)
          }
          await revoke(grantD)
          const confirmed = requireSuccess(await task.start(pending))
          await waitForValue(async () => {
            const { turn } = requireSuccess(
              await services.facade.readTurn(who, {
                threadId: confirmed.threadId,
                turnId: confirmed.turnId,
              }),
            )
            return isTerminalTurnStatus(turn.status) ? turn.status : undefined
          })
          expect(readPresetTurn(path, confirmed.turnId).requests).toEqual([])
          expect(provider.received).toHaveLength(beforeUnknown)
          expect(
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ).toEqual({ n: 4 })
        } finally {
          release.resolve()
          input.end()
          reader.close()
          await run
        }
        const successor = await createSqliteStorage(
          sqliteOptions(path, 'browser-turn-successor'),
        )
        await successor.owner.close()
      }),
    22_000,
  )
}
