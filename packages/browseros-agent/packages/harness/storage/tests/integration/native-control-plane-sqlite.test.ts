import { Database } from 'bun:sqlite'
import { expect, spyOn, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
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
import { JsonRpcSuccessResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createNativeClientTickets } from '../../../../../apps/server/src/harness/native-client-ticket'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { connectWire, origin } from '../fixtures/wire-client'

const extensionId = 'a'.repeat(32)
const extensionOrigin = `chrome-extension://${extensionId}`
const ticketProtocols = (ticket: string) =>
  `${NATIVE_CLIENT_WEBSOCKET_PROTOCOL}, ${NATIVE_CLIENT_TICKET_PREFIX}${ticket}`

function readOwner(path: string) {
  using db = new Database(path, { readonly: true })
  return db.query('SELECT host_epoch FROM harness_host_ownership').get()
}

/** 仅管道对端和认证器由测试提供，两个入口共用真实 Boot 与 SQLite。 */
function start(
  path: string,
  composition: 'static' | 'cordis',
  port = 0,
  omitBinding = false,
  enableTickets = false,
) {
  const hostEpoch = crypto.randomUUID()
  const fixture = loopFixture(path, modelFixture(), true, undefined, hostEpoch)
  const input = new PassThrough()
  const output = new PassThrough()
  const ready = Promise.withResolvers<URL>()
  const identity = {
    launchId: crypto.randomUUID(),
    browserEpoch: crypto.randomUUID(),
    ...(!omitBinding && { profileBinding: fixture.own }),
  }
  const run = runNativeHost({
    identity,
    input,
    output,
    bootstrap: { ...fixture.options, rolloutExport: {} },
    createHost: (options) => createHostLifecycle({ ...options, composition }),
    clientControl: {
      port,
      serverInfo: { name: 'native-control-test', version: '1' },
      allowedOrigins: enableTickets ? [origin, extensionOrigin] : [origin],
      ...(enableTickets && { extensionId }),
      authenticate(request) {
        switch (request.headers.get('authorization')) {
          case 'Bearer owner':
            return fixture.own
          case 'Bearer foreign-profile':
            return { ...fixture.own, profileId: 'foreign-profile' }
          case 'Bearer foreign-subject':
            return { ...fixture.own, subjectId: 'foreign-subject' }
          default:
            return null
        }
      },
      maxConnections: 2,
      maxPendingRequests: 4,
      maxMessageBytes: 8192,
      maxBufferedBytes: 65536,
      maxSubscriptionsPerConnection: 1,
      onListening: ready.resolve,
    },
  })
  void run.catch(ready.reject)
  // 即使本场景预期启动失败，也保持发布 Promise 的拒绝已被接收。
  void ready.promise.catch(() => {})
  return {
    run,
    endpoint: ready.promise,
    hostEpoch,
    identity,
    input,
    output,
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 仅私有握手签发一次性扩展连接票`,
    () =>
      withSqliteFile(async (path) => {
        const host = start(path, composition, 0, false, true)
        const lines = createInterface({
          input: host.output,
          crlfDelay: Infinity,
        })
        const responses = lines[Symbol.asyncIterator]()
        async function rpc(method: string, params: object) {
          const id = crypto.randomUUID()
          host.input.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
          )
          const line = await responses.next()
          assert(!line.done)
          const response = JSON.parse(line.value)
          assert.equal(response.id, id)
          return response
        }
        try {
          const url = await host.endpoint
          assert((await rpc(NATIVE_CLIENT_CONNECT, { extensionId })).error)
          const rejected = await rpc(HOST_IPC_HANDSHAKE_METHOD, {
            ...host.identity,
            profileBinding: {
              ...host.identity.profileBinding,
              profileId: 'foreign',
            },
            ipcVersion: HOST_IPC_VERSION,
            clientConnection: NATIVE_CLIENT_CONNECTION,
          })
          assert(rejected.error)
          const handshake = await rpc(HOST_IPC_HANDSHAKE_METHOD, {
            ...host.identity,
            ipcVersion: HOST_IPC_VERSION,
            clientConnection: NATIVE_CLIENT_CONNECTION,
          })
          assert.equal(
            handshake.result.capabilities.clientConnection,
            NATIVE_CLIENT_CONNECTION,
          )
          assert(
            (await rpc(NATIVE_CLIENT_CONNECT, { extensionId: 'b'.repeat(32) }))
              .error,
          )
          assert(
            (
              await rpc(NATIVE_CLIENT_CONNECT, {
                extensionId,
                profileId: 'foreign',
              })
            ).error,
          )
          const { ticket, port, hostEpoch } =
            NativeClientConnectionSchema.parse(
              (await rpc(NATIVE_CLIENT_CONNECT, { extensionId })).result,
            )
          expect(hostEpoch).toBe(host.hostEpoch)
          expect(port).toBe(Number(url.port))
          const wrongOrigin = await fetch(url.href.replace(/^ws:/, 'http:'), {
            headers: {
              origin,
              upgrade: 'websocket',
              'sec-websocket-protocol': ticketProtocols(ticket),
            },
          })
          expect(wrongOrigin.status).toBe(401)

          // 两个真实升级竞争同一张票，只有一个获得会话。
          const BunWebSocket = WebSocket as unknown as new (
            url: URL,
            options: Bun.WebSocketOptions,
          ) => WebSocket
          function open() {
            const ws = new BunWebSocket(url, {
              headers: {
                origin: extensionOrigin,
                'sec-websocket-protocol': ticketProtocols(ticket),
              },
            })
            return new Promise<boolean>((resolve) => {
              ws.addEventListener(
                'open',
                () => {
                  resolve(true)
                  ws.close()
                },
                { once: true },
              )
              ws.addEventListener('error', () => resolve(false), { once: true })
            })
          }
          expect(
            (await Promise.all([open(), open()])).filter(Boolean),
          ).toHaveLength(1)
        } finally {
          host.input.end()
          await host.run
          lines.close()
          host.output.destroy()
        }
        expect(readOwner(path)).toEqual({ host_epoch: null })
      }),
    15000,
  )
  test(
    `${composition} Native Client 和私有握手共用主体、epoch 和 EOF`,
    () =>
      withSqliteFile(async (path) => {
        const host = start(path, composition)
        const lines = createInterface({
          input: host.output,
          crlfDelay: Infinity,
        })
        let wire: ReturnType<typeof connectWire> | undefined
        try {
          const url = await host.endpoint
          const httpUrl = new URL(url.href.replace(/^ws:/, 'http:'))
          expect(url.hostname).toBe('127.0.0.1')
          for (const [requestOrigin, credential, status] of [
            ['https://unrelated.test', 'Bearer owner', 403],
            [origin, 'Bearer invalid', 401],
            [origin, 'Bearer foreign-profile', 401],
            [origin, 'Bearer foreign-subject', 401],
          ] as const) {
            const response = await fetch(httpUrl, {
              headers: {
                origin: requestOrigin,
                upgrade: 'websocket',
                authorization: credential,
              },
            })
            expect(response.status).toBe(status)
          }

          // 公共控制面可在 Chromium 握手前读写该 Profile 的 Thread。
          wire = connectWire(url, 'Bearer owner')
          const initialization = await wire.initialize()
          assert(host.identity.profileBinding)
          expect(initialization.session).toMatchObject(
            host.identity.profileBinding,
          )
          const { thread } = await wire.result('thread/create', {})
          expect(readOwner(path)).toEqual({
            host_epoch: initialization.hostEpoch,
          })
          // HTTP 下载须和同一端口上的 WebSocket 一样服从启动主体绑定。
          const { artifact } = await wire.result('rollout/export', {
            threadId: thread.threadId,
          })
          const download = new URL(
            `/harness/artifacts/${artifact.artifactId}`,
            httpUrl,
          )
          for (const credential of [
            'Bearer foreign-profile',
            'Bearer foreign-subject',
          ]) {
            const response = await fetch(download, {
              headers: { origin, authorization: credential },
            })
            expect(response.status).toBe(401)
          }
          const exported = await fetch(download, {
            headers: { origin, authorization: 'Bearer owner' },
          })
          expect(exported.status).toBe(200)
          expect(await exported.text()).toContain(thread.threadId)
          const responses = lines[Symbol.asyncIterator]()
          host.input.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: 'chromium:1',
              method: HOST_IPC_HANDSHAKE_METHOD,
              params: { ipcVersion: HOST_IPC_VERSION, ...host.identity },
            })}\n`,
          )
          const line = await responses.next()
          assert(!line.done)
          const response = JsonRpcSuccessResponseSchema.parse(
            JSON.parse(line.value),
          )
          const result = HostIpcHandshakeResultSchema.parse(response.result)
          expect(response.id).toBe('chromium:1')
          expect(result.hostEpoch).toBe(initialization.hostEpoch)
          expect(result.profileBinding).toEqual(host.identity.profileBinding)

          await wire.disconnect()
          const resumed = await wire.client.reconnect()
          expect(resumed.session.connectionId).not.toBe(
            initialization.session.connectionId,
          )
          expect(resumed.hostEpoch).toBe(initialization.hostEpoch)
          expect(
            await wire.result('thread/read', { threadId: thread.threadId }),
          ).toMatchObject({ thread })
          const closed = wire.closed
          host.input.end()
          await host.run
          await closed
          expect(readOwner(path)).toEqual({ host_epoch: null })
          using rebound = Bun.serve({
            hostname: '127.0.0.1',
            port: Number(url.port),
            fetch: () => new Response(),
          })
          expect(rebound.port).toBe(Number(url.port))
          const successor = await createSqliteStorage(
            sqliteOptions(path, 'native-client-successor'),
          )
          try {
            expect(readOwner(path)).toEqual({
              host_epoch: 'native-client-successor',
            })
          } finally {
            await successor.owner.close()
          }
        } finally {
          host.input.end()
          lines.close()
          await wire?.close()
          await host.run.catch(() => {})
          host.output.destroy()
        }
      }),
    15_000,
  )

  test(
    `${composition} WebSocket 端口冲突后回滚私有入口和 SQLite owner`,
    () =>
      withSqliteFile(async (path) => {
        using occupied = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch: () => new Response('occupied'),
        })
        assert(occupied.port)
        const host = start(path, composition, occupied.port)
        try {
          await expect(host.run).rejects.toThrow(
            /EADDRINUSE|port \d+ in use|address already in use/i,
          )
          expect(host.input.destroyed).toBe(true)
          expect(readOwner(path)).toEqual({ host_epoch: null })
          expect(await (await fetch(occupied.url)).text()).toBe('occupied')
        } finally {
          host.input.destroy()
          host.output.destroy()
          await host.run.catch(() => {})
        }
      }),
    15_000,
  )
}

test('连接票的有效期、单 Host 归属和关闭由票务核验持有', () => {
  const owner = createNativeClientTickets(extensionId, crypto.randomUUID())
  const successor = createNativeClientTickets(extensionId, crypto.randomUUID())
  const request = (ticket: string) =>
    new Request('http://127.0.0.1:45550/harness/ws', {
      headers: {
        origin: extensionOrigin,
        'sec-websocket-protocol': ticketProtocols(ticket),
      },
    })
  const expiring = owner.issue(extensionId, 45550)
  assert(expiring)
  expect(successor.redeem(request(expiring.ticket), 45550)).toBe(false)
  const now = performance.now()
  const clock = spyOn(performance, 'now').mockReturnValue(now + 16000)
  try {
    expect(owner.redeem(request(expiring.ticket), 45550)).toBe(false)
  } finally {
    clock.mockRestore()
  }
  const pending = owner.issue(extensionId, 45550)
  assert(pending)
  const defaultPort = owner.issue(extensionId, 80)
  assert(defaultPort)
  expect(
    owner.redeem(
      new Request('http://127.0.0.1/harness/ws', {
        headers: {
          origin: extensionOrigin,
          'sec-websocket-protocol': ticketProtocols(defaultPort.ticket),
        },
      }),
      80,
    ),
  ).toBe(true)
  owner.close()
  expect(owner.redeem(request(pending.ticket), 45550)).toBe(false)
  expect(owner.issue(extensionId, 45550)).toBeNull()
})

test('缺少启动主体的 Native Host 在分配 SQLite 和监听器前拒绝 Client 入口', () =>
  withSqliteFile(async (path) => {
    const host = start(path, 'static', 0, true)
    try {
      await expect(host.run).rejects.toThrow(
        'requires a launch profile binding',
      )
      expect(await Bun.file(path).exists()).toBe(false)
    } finally {
      host.input.destroy()
      host.output.destroy()
    }
  }))
