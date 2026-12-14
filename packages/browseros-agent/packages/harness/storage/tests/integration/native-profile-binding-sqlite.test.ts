import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import {
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
} from '@browseros/harness-protocol/native/browser-gateway'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import type { HostRuntimeOptions } from '../../../boot/src/lifecycle/host-runtime'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { delegateFixture } from '../fixtures/delegate-agent-setup'

const otherProfile = { profileId: 'other-profile' }
const otherSubject = { subjectId: 'other-subject' }

function owner(path: string) {
  using db = new Database(path, { readonly: true })
  return db.query('SELECT host_epoch FROM harness_host_ownership').get()
}

/** 管道对端可构造声明，原启动主体和真实 SQLite 仍由 Host 固定。 */
function start(path: string, composition: 'static' | 'cordis') {
  const hostEpoch = crypto.randomUUID()
  const fixture = delegateFixture(path, 'approval', hostEpoch, {})
  const binding = fixture.fixture.own
  const identity = {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
  }
  const input = new PassThrough()
  const output = new PassThrough()
  const ready = Promise.withResolvers<void>()
  const reader = createInterface({ input: output, crlfDelay: Infinity })
  const lines = reader[Symbol.asyncIterator]()
  AbortSignal.timeout(8_000).addEventListener(
    'abort',
    () => {
      reader.close()
      input.end()
    },
    { once: true },
  )
  const granted: NativeProfileBinding[] = []
  const accesses: NativeProfileBinding[] = []
  let storage: HostRuntimeOptions['bootstrap']['storage'] | undefined
  const run = runNativeHost({
    identity: { ...identity, profileBinding: binding },
    bootstrap: {
      ...fixture.bootstrap,
      storage: {
        ...fixture.bootstrap.storage,
        async resolveAccess({ principal }) {
          accesses.push(principal)
          return { type: 'profile' }
        },
      },
    },
    createHost: (options) => {
      storage = options.bootstrap.storage
      return createHostLifecycle({ ...options, composition })
    },
    input,
    output,
    onReady: ready.resolve,
    browserGateway: {
      scopes: fixture.fixture.scopes,
      onGrant(grant) {
        granted.push(grant)
      },
    },
  })
  void run.catch(() => reader.close())
  const send = (body: object) =>
    input.write(`${JSON.stringify({ jsonrpc: '2.0', ...body })}\n`)
  return {
    binding,
    hostEpoch,
    ready: Promise.race([ready.promise, run]),
    granted,
    accesses,
    run,
    async next() {
      const line = await lines.next()
      assert(!line.done)
      const parsed = parseJsonRpcMessage(line.value)
      assert(parsed.success)
      return parsed.data
    },
    handshake(id: string, declared?: NativeProfileBinding) {
      send({
        id,
        method: HOST_IPC_HANDSHAKE_METHOD,
        params: {
          ...identity,
          ipcVersion: HOST_IPC_VERSION,
          profileBinding: declared,
          browserGateway: NATIVE_BROWSER_GATEWAY,
        },
      })
    },
    grant(declared: NativeProfileBinding) {
      send({
        method: NATIVE_BROWSER_GRANT,
        params: {
          ...declared,
          grantId: crypto.randomUUID(),
          expiresAt: Date.now() + 30_000,
        },
      })
    },
    authorize(declared: NativeProfileBinding) {
      assert(storage)
      return storage.resolveAccess({
        ...scope(hostEpoch, 'read'),
        principal: declared,
      })
    },
    ping(id: string) {
      send({ id, method: 'health/ping' })
    },
    async close() {
      input.end()
      reader.close()
      await run.catch(() => {})
      output.destroy()
    },
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 启动主体限制握手和 SQLite 授权`,
    () =>
      withSqliteFile(async (path) => {
        const host = start(path, composition)
        try {
          await host.ready
          expect(owner(path)).toEqual({ host_epoch: host.hostEpoch })
          host.handshake('missing')
          host.handshake('profile', { ...host.binding, ...otherProfile })
          host.handshake('subject', { ...host.binding, ...otherSubject })
          host.ping('before')
          host.handshake('confirmed', host.binding)
          host.grant(host.binding)
          host.ping('after')
          for (const id of ['missing', 'profile', 'subject'])
            expect(await host.next()).toMatchObject({
              id,
              error: { code: -32602 },
            })
          expect(await host.next()).toMatchObject({
            id: 'before',
            error: { code: -32600 },
          })
          const handshake = HostIpcHandshakeResultSchema.parse(
            (await host.next()).result,
          )
          expect(handshake.profileBinding).toEqual(host.binding)
          expect(handshake.capabilities.browserGateway).toBe(
            NATIVE_BROWSER_GATEWAY,
          )
          expect(await host.next()).toMatchObject({
            id: 'after',
            result: { hostEpoch: host.hostEpoch },
          })
          expect(host.granted).toEqual([expect.objectContaining(host.binding)])
          const accessesBefore = host.accesses.length
          for (const foreign of [otherProfile, otherSubject])
            await expect(
              host.authorize({ ...host.binding, ...foreign }),
            ).rejects.toThrow('storage principal mismatch')
          await expect(host.authorize(host.binding)).resolves.toEqual({
            type: 'profile',
          })
          expect(host.accesses.slice(accessesBefore)).toEqual([host.binding])
        } finally {
          await host.close()
        }
        await host.run
        expect(owner(path)).toEqual({ host_epoch: null })
      }),
    15_000,
  )

  for (const foreign of [otherProfile, otherSubject]) {
    test(
      `${composition} 拒绝握手后的错误 ${Object.keys(foreign)[0]} 授予并释放 owner`,
      () =>
        withSqliteFile(async (path) => {
          const host = start(path, composition)
          try {
            await host.ready
            host.handshake('ready', host.binding)
            expect((await host.next()).id).toBe('ready')
            host.grant({ ...host.binding, ...foreign })
            await expect(host.run).rejects.toThrow(
              'Native Tab grant principal mismatch',
            )
            expect(host.granted).toEqual([])
            expect(owner(path)).toEqual({ host_epoch: null })
          } finally {
            await host.close()
          }
        }),
      15_000,
    )
  }
}

test('启用 Gateway 时缺少启动主体会在打开 Host 前拒绝', () =>
  withSqliteFile(async (path) => {
    const fixture = delegateFixture(path, 'approval', crypto.randomUUID(), {})
    const run = runNativeHost({
      identity: {
        browserEpoch: crypto.randomUUID(),
        launchId: crypto.randomUUID(),
      },
      bootstrap: fixture.bootstrap,
      createHost: () => {
        throw new Error('Host must not open')
      },
      browserGateway: { scopes: fixture.fixture.scopes },
    })
    await expect(run).rejects.toThrow('requires a launch profile binding')
    expect(await Bun.file(path).exists()).toBe(false)
  }))
