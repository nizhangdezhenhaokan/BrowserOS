import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { PassThrough, Writable } from 'node:stream'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_MAX_FRAME_BYTES,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

/** SQLite owner 由独立连接读取，核对 EOF 与异常共用 Boot 收尾。 */
function owner(path: string) {
  using db = new Database(path, { readonly: true })
  return db.query('SELECT host_epoch FROM harness_host_ownership').get()
}

describe.each(['static', 'cordis'] as const)(
  'Native IPC SQLite %s',
  (composition) => {
    function start(path: string, output: Writable, writeTimeoutMs?: number) {
      const identity = {
        browserEpoch: crypto.randomUUID(),
        launchId: crypto.randomUUID(),
      }
      const hostEpoch = crypto.randomUUID()
      const { options } = loopFixture(
        path,
        modelFixture(),
        false,
        undefined,
        hostEpoch,
      )
      const input = new PassThrough()
      const ready = Promise.withResolvers<void>()
      const run = runNativeHost({
        identity,
        bootstrap: options,
        createHost: (options) =>
          createHostLifecycle({ ...options, composition }),
        input,
        output,
        onReady: () => ready.resolve(),
        ...(writeTimeoutMs === undefined ? {} : { writeTimeoutMs }),
      })
      const handshake = { ...identity, ipcVersion: HOST_IPC_VERSION }
      const request = (id: string, method: string, params?: object) =>
        `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
      return { run, input, ready: ready.promise, hostEpoch, handshake, request }
    }

    test('校验启动身份和版本，只在握手后允许本次 Host 健康查询', () =>
      withSqliteFile(async (path) => {
        const lines: unknown[] = []
        const peer = start(
          path,
          new Writable({
            write(chunk, _encoding, done) {
              lines.push(JSON.parse(chunk.toString()))
              done()
            },
          }),
        )
        await peer.ready
        expect(owner(path)).toEqual({ host_epoch: peer.hostEpoch })
        const { input, request, handshake } = peer
        const send = (id: string, params: object) =>
          request(id, HOST_IPC_HANDSHAKE_METHOD, params)
        input.write(
          request('before', 'health/ping') +
            send('version', {
              ...handshake,
              ipcVersion: HOST_IPC_VERSION + 1,
            }) +
            send('browser', {
              ...handshake,
              browserEpoch: crypto.randomUUID(),
            }) +
            send('launch', { ...handshake, launchId: crypto.randomUUID() }) +
            request('still-before', 'health/ping') +
            send('ready', handshake),
        )
        const ping = Buffer.from(request('测试', 'health/ping'))
        const split = ping.indexOf(Buffer.from('测')) + 1
        input.write(ping.subarray(0, split))
        input.end(
          Buffer.concat([
            ping.subarray(split),
            Buffer.from(
              request('params', 'health/ping', {}) +
                request('other', 'capabilities/read'),
            ),
          ]),
        )
        await peer.run
        expect(lines).toEqual([
          {
            jsonrpc: '2.0',
            id: 'before',
            error: expect.objectContaining({ code: -32600 }),
          },
          {
            jsonrpc: '2.0',
            id: 'version',
            error: expect.objectContaining({ code: -32602 }),
          },
          {
            jsonrpc: '2.0',
            id: 'browser',
            error: expect.objectContaining({ code: -32602 }),
          },
          {
            jsonrpc: '2.0',
            id: 'launch',
            error: expect.objectContaining({ code: -32602 }),
          },
          {
            jsonrpc: '2.0',
            id: 'still-before',
            error: expect.objectContaining({ code: -32600 }),
          },
          {
            jsonrpc: '2.0',
            id: 'ready',
            result: expect.objectContaining({
              ...handshake,
              hostEpoch: peer.hostEpoch,
            }),
          },
          {
            jsonrpc: '2.0',
            id: '测试',
            result: { status: 'ok', hostEpoch: peer.hostEpoch },
          },
          {
            jsonrpc: '2.0',
            id: 'params',
            error: expect.objectContaining({ code: -32602 }),
          },
          {
            jsonrpc: '2.0',
            id: 'other',
            error: expect.objectContaining({ code: -32601 }),
          },
        ])
        const ack = lines[5] as { result: unknown }
        expect(
          HostIpcHandshakeResultSchema.parse(ack.result).capabilities.methods,
        ).toEqual(['health/ping'])
        expect(owner(path)).toEqual({ host_epoch: null })
        const successor = await createSqliteStorage(
          sqliteOptions(path, 'successor'),
        )
        try {
          expect(owner(path)).toEqual({ host_epoch: 'successor' })
        } finally {
          await successor.owner.close()
        }
      }))

    test.each([
      ['半帧 EOF', '{}', 'Incomplete'],
      ['超限帧', 'x'.repeat(HOST_IPC_MAX_FRAME_BYTES + 1), 'byte limit'],
    ])('%s 释放 SQLite', (_name, input, message) =>
      withSqliteFile(async (path) => {
        const peer = start(
          path,
          new Writable({
            write() {
              throw new Error('错误帧不应写回')
            },
          }),
        )
        peer.input.end(input)
        await expect(peer.run).rejects.toThrow(message)
        expect(owner(path)).toEqual({ host_epoch: null })
      }),
    )

    test('写入阻塞时后续帧不排队，到期即释放 SQLite', () =>
      withSqliteFile(async (path) => {
        let writes = 0
        const output = new Writable({
          write() {
            writes++
          },
        })
        const peer = start(path, output, 30)
        peer.input.write(
          peer.request('handshake', HOST_IPC_HANDSHAKE_METHOD, peer.handshake) +
            peer.request('ping', 'health/ping'),
        )
        await expect(peer.run).rejects.toThrow('write timed out')
        expect(writes).toBe(1)
        expect(output.destroyed).toBe(true)
        expect(owner(path)).toEqual({ host_epoch: null })
      }))
  },
)
