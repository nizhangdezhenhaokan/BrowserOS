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
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JsonRpcSuccessResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createNativeClientTickets } from '../../../../../apps/server/src/harness/native-client-ticket'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  attachFixtureExperts,
  createExpertFixtureServer,
  expertId,
} from '../fixtures/expert-catalog'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { connectWire, origin, privateCalls } from '../fixtures/wire-client'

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
  directory?: {
    server: Awaited<ReturnType<typeof createExpertFixtureServer>>
    canRead: () => boolean
  },
) {
  const hostEpoch = crypto.randomUUID()
  const fixture = loopFixture(path, modelFixture(), true, undefined, hostEpoch)
  const published =
    directory &&
    attachFixtureExperts(fixture, fixture.options, directory.server, {
      canRead: directory.canRead,
    })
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
    bootstrap: {
      ...(published?.bootstrap ?? fixture.options),
      rolloutExport: {},
    },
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
    published,
    endpoint: ready.promise,
    hostEpoch,
    identity,
    input,
    output,
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 签名连接只读已发布的专家摘要，换版、撤权、撤回不派发任务或触发发现`,
    () =>
      withSqliteFile(async (path) => {
        const server = await createExpertFixtureServer(crypto.randomUUID())
        let readable = true
        const host = start(path, composition, 0, false, true, {
          server,
          canRead: () => readable,
        })
        const { lines, rpc } = privateCalls(host)
        const { published } = host
        assert(published)
        let wire: ReturnType<typeof connectWire> | undefined
        let ordinary: ReturnType<typeof connectWire> | undefined
        try {
          const url = await host.endpoint
          const handshake = await rpc(HOST_IPC_HANDSHAKE_METHOD, {
            ...host.identity,
            ipcVersion: HOST_IPC_VERSION,
            clientConnection: NATIVE_CLIENT_CONNECTION,
          })
          assert.equal(
            handshake.result.capabilities.clientConnection,
            NATIVE_CLIENT_CONNECTION,
          )
          const { ticket } = NativeClientConnectionSchema.parse(
            (await rpc(NATIVE_CLIENT_CONNECT, { extensionId })).result,
          )
          wire = connectWire(url, {
            origin: extensionOrigin,
            'sec-websocket-protocol': ticketProtocols(ticket),
          })
          await wire.initialize()
          ordinary = connectWire(url, 'Bearer owner')
          await ordinary.initialize()
          const list = wire.result.bind(null, 'agent/list', {})
          const status = wire.result.bind(null, 'agent/list/watch', {})
          expect(await status()).toEqual({
            status: 'inactive',
            catalogRevision: 0,
          })
          expect(await list()).toEqual({
            builtins: [],
            experts: [],
            catalogRevision: 0,
          })
          await published.refresh(AbortSignal.timeout(5000))
          expect(await status()).toEqual({
            status: 'ready',
            catalogRevision: 1,
          })
          for (const method of ['agent/list', 'agent/list/watch'] as const) {
            const denied = await ordinary.call(method, {})
            expect(denied.error.data).toMatchObject({
              code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
            })
          }
          // 只有已启用可信发现的签名产品可请求下一批。预置目录没有此能力。
          for (const client of [ordinary, wire]) {
            for (const { error } of [
              await client.call('agent/discovery/watch', {}),
              await client.call('agent/discovery/refresh', {
                afterDiscoveryId: crypto.randomUUID(),
              }),
            ])
              expect(error.data).toMatchObject({
                code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
              })
          }
          const current = await wire.result('agent/list', {})
          const reference = published.catalog.capture(published.owner)
            ?.entries[0]
          assert(reference)
          expect(current).toEqual({
            builtins: [],
            catalogRevision: 1,
            experts: [
              {
                ...reference,
                name: 'Expert first',
                description: 'Read reports',
                skillNames: ['Read'],
                streaming: false,
                protocolBinding: 'JSONRPC',
              },
            ],
          })
          readable = false
          expect(await list()).toEqual({
            builtins: [],
            experts: [],
            catalogRevision: 1,
          })
          readable = true
          server.update('second')
          await published.refresh(AbortSignal.timeout(5000))
          const next = await wire.result('agent/list', {})
          expect(next.experts[0]?.name).toBe('Expert second')
          expect(next.experts[0]?.expertRevision).not.toBe(
            reference.expertRevision,
          )
          published.catalog.withdraw(published.owner, expertId)
          expect(await status()).toEqual({
            status: 'ready',
            catalogRevision: 3,
          })
          expect(await list()).toEqual({
            builtins: [],
            experts: [],
            catalogRevision: 3,
          })
          expect(server.authenticated()).toBe(2)
          expect(server.calls()).toBe(2)
          expect(server.nonDiscovery()).toBe(0)
          for (const hidden of [
            server.key,
            server.cardUrl,
            'expert.test',
            'private-card-metadata',
          ]) {
            expect(JSON.stringify(wire.frames)).not.toContain(hidden)
          }
        } finally {
          await Promise.all([wire?.close(), ordinary?.close()])
          host.input.end()
          lines.close()
          host.output.destroy()
          await server.stop()
          await host.run
        }
        expect(readOwner(path)).toEqual({ host_epoch: null })
        using db = new Database(path, { readonly: true })
        for (const table of [
          'harness_threads',
          'harness_admissions',
          'harness_tool_invocations',
          'harness_expert_tasks',
        ]) {
          expect(
            db.query(`SELECT COUNT(*) AS count FROM ${table}`).get(),
          ).toEqual({ count: 0 })
        }
      }),
    15000,
  )

  test(
    `${composition} 仅私有握手签发一次性扩展连接票`,
    () =>
      withSqliteFile(async (path) => {
        const host = start(path, composition, 0, false, true)
        const { lines, rpc } = privateCalls(host)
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
