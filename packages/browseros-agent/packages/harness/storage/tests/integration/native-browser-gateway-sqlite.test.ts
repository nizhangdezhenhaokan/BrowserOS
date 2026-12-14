import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { BrowserSnapshotUncertainError } from '@browseros/harness-browser/api'
import {
  NATIVE_BROWSER_CANCEL,
  NATIVE_BROWSER_ENTERED,
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NATIVE_BROWSER_REVOKE,
  NATIVE_BROWSER_SNAPSHOT,
  NativeBrowserGrantReceiptSchema,
  NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import { HostIpcHandshakeResultSchema } from '@browseros/harness-protocol/native/host-ipc'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createNativeRpc } from '../../../../../apps/server/src/harness/native-rpc'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  delegateFixture,
  driveNativeBrowserDelegation,
} from '../fixtures/delegate-agent-setup'

function snapshotRows(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ invocationId: string; json: string }, []>(`
    SELECT invocation_id AS invocationId, snapshot_json AS json
    FROM harness_tool_invocations
    WHERE json_extract(snapshot_json, '$.tool.toolName') = 'snapshot'
  `)
    .all()
}

/** 真实 Bun SQLite 和两种 Boot 装配。对端仅用管道注入精确的回执顺序。 */
for (const composition of ['static', 'cordis'] as const) {
  for (const mode of [
    'success',
    'revoke',
    'lost-entry',
    'lost-exit',
  ] as const) {
    test(`${composition} Native Gateway ${mode} 按原 invocation 结算`, async () => {
      await withSqliteFile(async (path) => {
        const hostEpoch = crypto.randomUUID()
        const fixture = delegateFixture(path, 'approval', hostEpoch, {})
        const identity = {
          browserEpoch: crypto.randomUUID(),
          launchId: crypto.randomUUID(),
          profileBinding: fixture.fixture.own,
        }
        const input = new PassThrough()
        const output = new PassThrough()
        const ready = Promise.withResolvers<void>()
        const grantSeen =
          Promise.withResolvers<
            Parameters<typeof driveNativeBrowserDelegation>[0]
          >()
        const reader = createInterface({ input: output, crlfDelay: Infinity })
        const lines = reader[Symbol.asyncIterator]()
        const signal = AbortSignal.timeout(8_000)
        signal.addEventListener(
          'abort',
          () => {
            reader.close()
            input.end()
          },
          { once: true },
        )
        const run = runNativeHost({
          identity,
          input,
          output,
          onReady: ready.resolve,
          bootstrap: fixture.bootstrap,
          createHost: (options) =>
            createHostLifecycle({ ...options, composition }),
          browserGateway: {
            scopes: fixture.fixture.scopes,
            onGrant(_grant, services) {
              grantSeen.resolve(services)
            },
          },
        })
        void run.catch(() => reader.close())
        const send = (body: object) =>
          input.write(`${JSON.stringify({ jsonrpc: '2.0', ...body })}\n`)
        async function next() {
          const line = await lines.next()
          assert(!line.done)
          const parsed = parseJsonRpcMessage(line.value)
          assert(parsed.success)
          return parsed.data
        }
        try {
          await Promise.race([ready.promise, run])
          send({
            id: 'browser:1',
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
          send({ id: 'browser:2', method: 'health/ping' })
          expect((await next()).result).toEqual({ status: 'ok', hostEpoch })
          const grantId = crypto.randomUUID()
          // 先用旧通知取得可信夹具门面，再用扩展请求替换原授予。
          send({
            method: NATIVE_BROWSER_GRANT,
            params: {
              ...fixture.fixture.own,
              grantId: mode === 'success' ? crypto.randomUUID() : grantId,
              expiresAt: Date.now() + 30_000,
            },
          })
          const services = await grantSeen.promise
          if (mode === 'success') {
            const expiresAt = Date.now() + 30_000
            const params = { ...fixture.fixture.own, grantId, expiresAt }
            const id = `browser:grant:${grantId}`
            for (const [requestId, grant] of [
              ['browser:grant:other', params],
              [id, { ...params, profileId: 'other-profile' }],
              [id, { ...params, expiresAt: Date.now() - 1 }],
            ] as const) {
              send({
                id: requestId,
                method: NATIVE_BROWSER_GRANT,
                params: grant,
              })
              expect(await next()).toMatchObject({ id: requestId, error: {} })
            }
            send({ id, method: NATIVE_BROWSER_GRANT, params })
            const receipt = await next()
            expect(receipt.id).toBe(id)
            expect(
              NativeBrowserGrantReceiptSchema.parse(receipt.result),
            ).toEqual({
              hostEpoch,
              grantId,
              expiresAt,
            })
            send({ id, method: NATIVE_BROWSER_GRANT, params })
            expect(await next()).toMatchObject({ id, error: {} })
            using db = new Database(path, { readonly: true })
            expect(
              db.query('SELECT count(*) AS count FROM harness_turns').get(),
            ).toEqual({ count: 0 })
          }
          const delegated = driveNativeBrowserDelegation(
            services,
            fixture,
            signal,
          )
          // 断线由 Host drain 原调用，门面的查询可以先结束。
          void delegated.catch(() => {})
          const request = await next()
          expect(request.method).toBe(NATIVE_BROWSER_SNAPSHOT)
          const snapshot = NativeBrowserSnapshotSchema.parse(request.params)
          const { invocationId, profileId } = snapshot
          expect(snapshot.grantId).toBe(grantId)
          expect(profileId).toBe(fixture.fixture.own.profileId)
          expect(request.id).toBe(`host:${invocationId}`)
          const evidence = { grantId, invocationId }
          if (mode !== 'lost-entry')
            send({ method: NATIVE_BROWSER_ENTERED, params: evidence })
          if (mode === 'lost-exit' || mode === 'lost-entry') {
            input.end()
          } else if (mode === 'revoke') {
            while (
              JSON.parse(snapshotRows(path)[0]?.json ?? '{}').status !==
              'dispatched'
            ) {
              signal.throwIfAborted()
              await Bun.sleep(5)
            }
            send({ method: NATIVE_BROWSER_REVOKE, params: { grantId } })
            expect(await next()).toMatchObject({
              method: NATIVE_BROWSER_CANCEL,
              params: evidence,
            })
            expect(JSON.parse(snapshotRows(path)[0]?.json ?? '{}').status).toBe(
              'dispatched',
            )
            send({
              id: request.id,
              result: { ...evidence, status: 'exited', outcome: 'cancelled' },
            })
            await delegated
            input.end()
          } else {
            send({
              id: request.id,
              result: {
                ...evidence,
                status: 'exited',
                outcome: 'ok',
                text: 'native AX evidence',
              },
            })
            await delegated
            input.end()
          }
          await run
          const rows = snapshotRows(path)
          expect(rows.map((row) => row.invocationId)).toEqual([invocationId])
          const result = JSON.parse(rows[0]?.json ?? '{}')
          expect(result.status).toBe(
            {
              success: 'succeeded',
              revoke: 'cancelled',
              'lost-entry': 'indeterminate',
              'lost-exit': 'indeterminate',
            }[mode],
          )
          if (mode === 'success')
            expect(rows[0]?.json).toContain('native AX evidence')
          if (mode === 'lost-entry') expect(result.dispatch).toBe('unknown')
          if (mode === 'lost-exit') expect(result.dispatch).toBe('dispatched')
        } finally {
          reader.close()
          input.end()
          await run
          output.destroy()
        }
      })
    }, 15_000)
  }
}

test('Native RPC 不接收其他调用的进出回执，关闭连接清理原等待', async () => {
  const rpc = createNativeRpc(() => {})
  const request = {
    invocationId: 'original',
    grantId: crypto.randomUUID(),
    profileId: 'profile',
    maxBytes: 100,
    deadlineAt: Date.now() + 500,
  }
  let marked = 0
  const result = rpc.snapshot(request, new AbortController().signal, () => {
    marked += 1
  })
  const received = { invocationId: 'other', grantId: request.grantId }
  expect(() => rpc.enter(received)).toThrow('Unpaired')
  expect(() =>
    rpc.receive({
      jsonrpc: '2.0',
      id: 'host:other',
      result: { ...received, status: 'denied' },
    }),
  ).toThrow('Unpaired')
  expect(marked).toBe(0)
  rpc.close(new Error('test disconnect'))
  await expect(result).rejects.toBeInstanceOf(BrowserSnapshotUncertainError)
})
