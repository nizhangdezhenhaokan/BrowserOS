import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { BROWSER_TAB_NAMESPACE } from '@browseros/harness-browser/api'
import { HEALTH_PING_METHOD } from '@browseros/harness-protocol/app/health'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  NATIVE_BROWSER_ENTERED,
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NATIVE_BROWSER_REVOKE,
  NATIVE_BROWSER_SNAPSHOT,
  NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import { NATIVE_CLIENT_CONNECTION } from '@browseros/harness-protocol/native/client-connection'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import {
  NATIVE_WORKSPACE_GRANT,
  NATIVE_WORKSPACE_GRANT_CAPABILITY,
  NativeWorkspaceGrantReceiptSchema,
} from '@browseros/harness-protocol/native/workspace-grant'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { directoryAuthorization } from '../../../../../apps/server/src/harness/native-product-experts'
import {
  isNativeWorkspaceThread,
  NATIVE_WORKSPACE_AGENT,
  type NativeWorkspaceTask,
} from '../../../../../apps/server/src/harness/native-workspace-task'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import type { HostControlPlaneServices } from '../../../boot/src/lifecycle/host-runtime'
import {
  caller,
  requireSuccess,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  browserPresetTurnInput,
  startBrowserPresetProvider,
} from '../fixtures/deepseek-sse'
import { driveNativeBrowserDelegation } from '../fixtures/delegate-agent-setup'
import { readExpertBinding } from '../fixtures/expert-catalog'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'
import { directoryIdentity } from '../fixtures/native-workspace-identity'
import { readPresetTurn } from '../fixtures/preset'
import { waitForValue } from '../fixtures/tool-task'

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)
const fileText = 'Original workspace evidence'
const pageText = 'heading Original tab evidence'

function sqliteOwner(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ host_epoch: string | null }, []>(
      'SELECT host_epoch FROM harness_host_ownership',
    )
    .get()?.host_epoch
}

for (const composition of ['static', 'cordis'] as const) {
  windows(
    `${composition} 同一 Native Host 结算固定工作区读取与原 Browser 委派`,
    () =>
      withSqliteFile(async (path) => {
        const identity = {
          browserEpoch: crypto.randomUUID(),
          launchId: crypto.randomUUID(),
          profileBinding: caller('fixture').principal,
        }
        const granted = Promise.withResolvers<HostControlPlaneServices>()
        await using expert = await startNativeExpertFixture(
          identity.profileBinding,
        )
        const provider = await startBrowserPresetProvider(path)
        using _providerServer = provider.server
        let hasTokenBound = true
        const product = createNativeProductOptions(
          { database: path, identity, extensionId: 'a'.repeat(32) },
          {
            ...provider.config,
            async estimateTokens(request, signal) {
              const estimate = await provider.config.estimateTokens(
                request,
                signal,
              )
              return hasTokenBound
                ? estimate
                : { ...estimate, upperBoundTokens: null }
            },
            onGrant: (_grant, services) => granted.resolve(services),
          },
          await expert.options(),
        )
        const { hostEpoch } = product.bootstrap
        const turnInput = browserPresetTurnInput
        const who = caller(hostEpoch)
        const root = join(dirname(path), 'coexistence-workspace')
        await mkdir(root)
        await writeFile(join(root, 'original.txt'), fileText)
        const input = new PassThrough()
        const deadline = AbortSignal.timeout(16_000)
        const endInput = () => input.end()
        deadline.addEventListener('abort', endInput, { once: true })
        const ready = Promise.withResolvers<NativeWorkspaceTask>()
        const grantId = crypto.randomUUID()
        const snapshots: string[] = []
        const responses = new Map<number, (value: unknown) => void>()
        const send = (frame: object) =>
          input.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
        const run = runNativeHost({
          ...product,
          identity,
          input,
          // 对端复用 Gateway 协议；原生文件读取仍实际进入 NTFS。
          output: new Writable({
            write(chunk, _encoding, done) {
              try {
                const parsed = parseJsonRpcMessage(chunk.toString())
                assert(parsed.success, 'Native Host 输出必须是有效的 JSON-RPC')
                const frame = parsed.data
                if (frame.method === NATIVE_BROWSER_SNAPSHOT) {
                  assert(frame.id !== undefined)
                  const {
                    grantId: selected,
                    profileId,
                    invocationId,
                  } = NativeBrowserSnapshotSchema.parse(frame.params)
                  expect({ selected, profileId }).toEqual({
                    selected: grantId,
                    profileId: identity.profileBinding.profileId,
                  })
                  snapshots.push(invocationId)
                  const original = { grantId, invocationId }
                  send({ method: NATIVE_BROWSER_ENTERED, params: original })
                  send({
                    id: frame.id,
                    result: {
                      ...original,
                      status: 'exited',
                      outcome: 'ok',
                      text: pageText,
                    },
                  })
                } else {
                  assert.equal(frame.method, undefined)
                  assert(typeof frame.id === 'number')
                  assert(
                    frame.result !== undefined,
                    JSON.stringify(frame.error),
                  )
                  const resolve = responses.get(frame.id)
                  assert(resolve, '缺少私有 IPC 请求配对')
                  responses.delete(frame.id)
                  resolve(frame.result)
                }
                done()
              } catch (error) {
                done(error as Error)
              }
            },
          }),
          createHost: (options) =>
            createHostLifecycle({ ...options, composition }),
          onWorkspaceTaskReady: ready.resolve,
        })
        const prematureExit = run.then(() => {
          throw new Error('Native Host 在验收完成前退出')
        })
        void prematureExit.catch(() => {})
        async function request(id: number, method: string, params?: object) {
          const reply = Promise.withResolvers<unknown>()
          responses.set(id, reply.resolve)
          send({ id, method, params })
          return Promise.race([reply.promise, prematureExit])
        }
        try {
          const task = await Promise.race([ready.promise, prematureExit])
          const handshake = HostIpcHandshakeResultSchema.parse(
            await request(1, HOST_IPC_HANDSHAKE_METHOD, {
              ...identity,
              ipcVersion: HOST_IPC_VERSION,
              browserGateway: NATIVE_BROWSER_GATEWAY,
              clientConnection: NATIVE_CLIENT_CONNECTION,
              workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY,
            }),
          )
          expect(handshake.capabilities).toMatchObject({
            browserGateway: NATIVE_BROWSER_GATEWAY,
            clientConnection: NATIVE_CLIENT_CONNECTION,
            workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY,
          })
          // 用同一通道的后续响应确认握手已写出，且发现已进入本代 Boot。
          await request(4, HEALTH_PING_METHOD)
          await product.bootstrap.experts?.drain()
          expert.assertDiscoveredOnce()
          expect(
            product.bootstrap.experts?.readDirectory({
              principal: identity.profileBinding,
              authorization: directoryAuthorization,
            }).experts,
          ).toHaveLength(1)
          const { workspaceId } = NativeWorkspaceGrantReceiptSchema.parse(
            await request(2, NATIVE_WORKSPACE_GRANT, {
              hostEpoch,
              profileBinding: identity.profileBinding,
              root,
              revision: 1,
              directoryIdentity: directoryIdentity(root),
            }),
          )
          const { thread } = requireSuccess(await task.createThread())
          expect(isNativeWorkspaceThread(thread)).toBe(true)
          const workspaceRequest = {
            threadId: thread.threadId,
            clientRequestId: 'mixed-workspace-1',
            workspaceId,
            path: 'original.txt',
          }
          const receipt = requireSuccess(await task.start(workspaceRequest))
          const target = { threadId: receipt.threadId, turnId: receipt.turnId }
          const status = await waitForValue(async () => {
            const { turn } = requireSuccess(await task.readTurn(target))
            return isTerminalTurnStatus(turn.status) ? turn.status : undefined
          })
          expect(status).toBe('completed')
          const queryOptions = { signal: AbortSignal.timeout(2000) }
          expect(
            requireSuccess(
              await task.readAdmission(workspaceRequest, queryOptions),
            ),
          ).toEqual({ receipt })
          expect(
            JSON.stringify(
              requireSuccess(await task.readResult(target, queryOptions)),
            ),
          ).toContain(fileText)
          expect(snapshots).toEqual([])
          expect(provider.received).toEqual([])

          send({
            method: NATIVE_BROWSER_GRANT,
            params: {
              ...identity.profileBinding,
              grantId,
              expiresAt: Date.now() + 30_000,
            },
          })
          const services = await Promise.race([granted.promise, prematureExit])
          const { facade } = services
          for (const agentDefinitionId of ['browser', 'unknown-agent'])
            expect(
              await facade.createThread(who, { agentDefinitionId }),
            ).toMatchObject({
              ok: false,
              error: { data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED } },
            })
          const guest = {
            ...who,
            principal: { ...who.principal, profileId: 'other-profile' },
          }
          expect(
            await facade.createThread(guest, {
              agentDefinitionId: NATIVE_WORKSPACE_AGENT,
            }),
          ).toMatchObject({ ok: false })
          expect(
            await facade.createThread(guest, {
              agentDefinitionId: 'orchestrator',
            }),
          ).toMatchObject({ ok: false })
          expect(
            await facade.startTurn(who, {
              threadId: thread.threadId,
              ...turnInput,
            }),
          ).toMatchObject({
            ok: false,
            error: {
              data: { code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED },
            },
          })
          const parent = await driveNativeBrowserDelegation(
            services,
            { bootstrap: product.bootstrap, turnInput },
            AbortSignal.timeout(9000),
          )
          const { turn: originalTurn } = requireSuccess(
            await facade.readTurn(who, parent),
          )
          assert.equal(
            originalTurn.status,
            'completed',
            JSON.stringify({ originalTurn, received: provider.received }),
          )
          expect(await task.readTurn(parent)).toMatchObject({
            ok: false,
            error: { data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED } },
          })
          expect(
            await task.start({
              ...workspaceRequest,
              threadId: parent.threadId,
              clientRequestId: 'workspace-on-preset-thread',
            }),
          ).toMatchObject({
            ok: false,
            error: {
              data: { code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED },
            },
          })

          // 从同一数据库的提交记录确认两个执行来源、唯一派发与资源分离。
          using db = new Database(path, { readonly: true })
          const children = db
            .query<{ turnId: string }, []>(
              'SELECT child_turn_id AS turnId FROM harness_delegations',
            )
            .all()
          assert.equal(
            children.length,
            1,
            JSON.stringify({
              tools: provider.received.map(({ tools }) => tools),
              calls: db
                .query(
                  "SELECT json_extract(snapshot_json, '$.error.code') AS error FROM harness_tool_invocations WHERE turn_id = ?",
                )
                .all(parent.turnId),
            }),
          )
          const child = children[0]
          assert(child)
          expect(
            db
              .query<{ status: string }, []>('SELECT status FROM harness_turns')
              .values(),
          ).toEqual([['completed'], ['completed'], ['completed']])
          const workspace = readPresetTurn(path, receipt.turnId)
          const orchestrator = readPresetTurn(path, parent.turnId)
          const browser = readPresetTurn(path, child.turnId)
          for (const turnId of [receipt.turnId, parent.turnId, child.turnId])
            expect(readExpertBinding(path, turnId)).toBeUndefined()
          expect(workspace.admission.configuration.driver.kind).toBe(
            'tool-task',
          )
          expect(workspace.admission.configuration.preset).toBeUndefined()
          expect(workspace.requests).toEqual([])
          expect(workspace.dispatches).toEqual(['workspace_read_text'])
          expect(orchestrator.admission.configuration.preset?.presetId).toBe(
            'orchestrator',
          )
          expect(orchestrator.dispatches).toEqual(['delegate_agent'])
          expect(browser.admission.configuration.preset?.presetId).toBe(
            'browser',
          )
          expect(browser.admission.context.authorization.readOnly).toBe(true)
          expect(browser.dispatches).toEqual(['snapshot'])
          const expectedModel = {
            providerId: provider.config.provider.providerId,
            providerRevision: provider.config.provider.providerRevision,
            modelId: provider.config.model.modelId,
          }
          for (const { admission, requests } of [orchestrator, browser]) {
            expect(admission.configuration.driver).toMatchObject({
              kind: 'native-loop',
              model: expectedModel,
            })
            expect(requests).toHaveLength(2)
          }
          expect(provider.received.map(({ tools }) => tools)).toEqual([
            ['delegate_agent'],
            ['snapshot'],
            ['snapshot'],
            ['delegate_agent'],
          ])
          expect(
            new Set(provider.received.map(({ inputTokens }) => inputTokens))
              .size,
          ).toBeGreaterThan(1)
          expect(
            provider.received.every(
              ({ committed, model }) =>
                committed && model === expectedModel.modelId,
            ),
          ).toBe(true)
          expect(JSON.stringify(browser.requests)).toContain(pageText)
          expect(JSON.stringify(browser.requests)).not.toContain(fileText)
          const invocation = db.query<
            {
              invocationId: string
              workspace: string | null
              references: string
            },
            [string]
          >(`
          SELECT invocation_id AS invocationId,
                 json_extract(snapshot_json, '$.intent.context.resources.workspace.resourceId') AS workspace,
                 json_extract(snapshot_json, '$.intent.context.resources.references') AS "references"
          FROM harness_tool_invocations WHERE turn_id = ?
        `)
          expect(invocation.get(receipt.turnId)).toMatchObject({
            workspace: workspaceId,
            references: '[]',
          })
          const snapshot = invocation.get(child.turnId)
          assert(snapshot)
          expect(snapshot.workspace).toBeNull()
          expect(JSON.parse(snapshot.references)).toEqual([
            expect.objectContaining({ namespace: BROWSER_TAB_NAMESPACE }),
          ])
          expect(snapshots).toEqual([snapshot.invocationId])
          expect(sqliteOwner(path)).toBe(hostEpoch)

          const probe = (clientRequestId: string) => ({
            bootstrap: product.bootstrap,
            turnInput: { ...turnInput, clientRequestId },
          })
          const rejected = await driveNativeBrowserDelegation(
            services,
            probe('reject-browser-approval'),
            AbortSignal.timeout(4000),
            who,
            'reject',
          )
          expect(readPresetTurn(path, rejected.turnId).dispatches).toEqual([])
          const { events } = requireSuccess(
            await facade.readEvents(who, {
              threadId: rejected.threadId,
              afterSeq: 0,
            }),
          )
          expect(events.some(({ type }) => type === 'approval/requested')).toBe(
            true,
          )

          // 撤权先经过原私有连接，再用同一连接的 ping 确认已处理。
          send({ method: NATIVE_BROWSER_REVOKE, params: { grantId } })
          await request(3, HEALTH_PING_METHOD)
          const noTab = await driveNativeBrowserDelegation(
            services,
            probe('browser-without-tab'),
            AbortSignal.timeout(4000),
          )
          const unavailable = readPresetTurn(path, noTab.turnId)
          expect(unavailable.requests).toHaveLength(1)
          expect(unavailable.requests[0]?.input.tools).toEqual([])
          expect(unavailable.dispatches).toEqual([])

          const beforeBlocked = provider.received.length
          const limitedProbe = probe('browser-input-budget-too-small')
          const limited = await driveNativeBrowserDelegation(
            services,
            {
              ...limitedProbe,
              turnInput: {
                ...limitedProbe.turnInput,
                budget: { maxInputTokens: 1 },
              },
            },
            AbortSignal.timeout(4000),
          )
          expect(
            requireSuccess(await facade.readTurn(who, limited)).turn.status,
          ).toBe('failed')
          expect(readPresetTurn(path, limited.turnId).requests).toEqual([])

          hasTokenBound = false
          const unknown = await driveNativeBrowserDelegation(
            services,
            probe('browser-unknown-token-bound'),
            AbortSignal.timeout(4000),
          )
          expect(
            requireSuccess(await facade.readTurn(who, unknown)).turn.status,
          ).toBe('failed')
          expect(provider.received).toHaveLength(beforeBlocked)
          expect(readPresetTurn(path, unknown.turnId).requests).toEqual([])
          expert.assertDiscoveredOnce()
          expect(
            db.query('SELECT child_turn_id FROM harness_delegations').all(),
          ).toHaveLength(1)
          expect(snapshots).toEqual([snapshot.invocationId])
        } finally {
          deadline.removeEventListener('abort', endInput)
          input.end()
          await run
        }
        expect(sqliteOwner(path)).toBeNull()
        const nextEpoch = 'coexistence-successor'
        const successor = await createSqliteStorage(
          sqliteOptions(path, nextEpoch),
        )
        try {
          expect(sqliteOwner(path)).toBe(nextEpoch)
        } finally {
          await successor.owner.close()
        }
      }),
    20_000,
  )
}
