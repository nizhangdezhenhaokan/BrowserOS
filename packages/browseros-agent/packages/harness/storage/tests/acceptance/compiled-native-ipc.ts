import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  HEALTH_PING_METHOD,
  HealthPingSuccessResponseSchema,
} from '@browseros/harness-protocol/app/health'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_MAX_FRAME_BYTES,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import { JsonlFramer } from '@browseros/harness-protocol/rpc/jsonl-framing'
import { JsonRpcSuccessResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import type {
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { sqliteOptions } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

/** 以本次 Host epoch 启动既有编译验收装配。 */
export async function runCompiledNativeIpc(
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
) {
  const [path, browserEpoch, launchId] = process.argv.slice(3)
  assert(
    path && browserEpoch && launchId,
    'Native Host requires launch identity and DB',
  )
  const hostEpoch = crypto.randomUUID()
  const { options } = loopFixture(
    path,
    modelFixture(),
    false,
    undefined,
    hostEpoch,
  )
  try {
    await runNativeHost({
      bootstrap: options,
      createHost,
      identity: { browserEpoch, launchId },
      // 真实 Chromium 探针可在握手前填满 stderr，验证独立排空。
      onReady() {
        if (process.env.HARNESS_C6_NATIVE_STDERR_STRESS === '1')
          process.stderr.write(`${'x'.repeat(128 * 1024)}\n`)
        process.stderr.write('Harness Native Host ready\n')
      },
    })
  } catch (error) {
    console.error(error)
    // 生命周期已完成收尾。退出释放超期的 Windows fd 写入。
    process.exit(1)
  }
}

/** 用独立 TS 父进程核对双管道方向、原进程退出与 SQLite 接管。 */
export async function verifyCompiledNativeIpc(
  executable: string,
  directory: string,
) {
  const path = join(directory, 'native-ipc.sqlite')
  const browserEpoch = crypto.randomUUID()
  const launchId = crypto.randomUUID()
  const child = Bun.spawn(
    [executable, '--native-stdio', path, browserEpoch, launchId],
    {
      cwd: directory,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    },
  )
  const stderr = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  const framer = new JsonlFramer(HOST_IPC_MAX_FRAME_BYTES)
  const nextChunk = async function* () {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      yield* framer.push(chunk.value)
    }
    framer.finish()
  }
  const lines = nextChunk()
  const timeout = setTimeout(() => child.kill(), 20_000)
  async function rpc(id: string, method: string, params?: object) {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
    )
    await child.stdin.flush()
    const line = await lines.next()
    assert(!line.done, 'Native Host closed before its reply')
    const response = JsonRpcSuccessResponseSchema.parse(JSON.parse(line.value))
    assert.equal(response.id, id)
    return response
  }
  function readOwner() {
    using db = new Database(path, { readonly: true })
    return db.query('SELECT host_epoch FROM harness_host_ownership').get()
  }
  try {
    const { result } = await rpc('browser:1', HOST_IPC_HANDSHAKE_METHOD, {
      ipcVersion: HOST_IPC_VERSION,
      browserEpoch,
      launchId,
    })
    const handshake = HostIpcHandshakeResultSchema.parse(result)
    assert.equal(handshake.browserEpoch, browserEpoch)
    assert.equal(handshake.launchId, launchId)
    const ping = HealthPingSuccessResponseSchema.parse(
      await rpc('browser:2', HEALTH_PING_METHOD),
    )
    assert.equal(ping.result.hostEpoch, handshake.hostEpoch)
    assert.deepEqual(readOwner(), { host_epoch: handshake.hostEpoch })
    await child.stdin.end()
    assert.equal(
      (await lines.next()).done,
      true,
      'Unexpected stdout after health/ping',
    )
    assert.equal(await child.exited, 0, await stderr)
    assert.match(await stderr, /^Harness Native Host ready\r?\n$/)
    assert.deepEqual(readOwner(), { host_epoch: null })
    const successor = await createSqliteStorage(
      sqliteOptions(path, 'native-ipc-successor'),
    )
    try {
      assert.deepEqual(readOwner(), { host_epoch: 'native-ipc-successor' })
    } finally {
      await successor.owner.close()
    }
    console.log(
      'Native IPC PASS: private JSONL, matching epochs, stderr drained, EOF exit 0, SQLite owner handed off',
    )
  } finally {
    clearTimeout(timeout)
    if (child.exitCode === null) child.kill()
    await child.exited
    await reader.cancel()
    await stderr
  }

  const blockedPath = join(directory, 'native-ipc-blocked.sqlite')
  const blocked = Bun.spawn(
    [
      executable,
      '--native-stdio',
      blockedPath,
      browserEpoch,
      crypto.randomUUID(),
    ],
    {
      cwd: directory,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      lazy: true,
      windowsHide: true,
    },
  )
  const blockedStderr = new Response(blocked.stderr).text()
  const blockedDeadline = setTimeout(() => blocked.kill(), 15_000)
  try {
    // 不读 stdout。连续回执会填满 Windows 管道，形成真实背压。
    blocked.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'x'.repeat(60_000),
        method: HEALTH_PING_METHOD,
      })}\n`.repeat(8),
    )
    // 写端也可能背压，退出确认独立于请求队列排空。
    void Promise.resolve(blocked.stdin.flush()).catch(() => {})
    assert.equal(await blocked.exited, 1, await blockedStderr)
    assert.match(await blockedStderr, /Native stdio write timed out/)
    using db = new Database(blockedPath, { readonly: true })
    assert.deepEqual(
      db.query('SELECT host_epoch FROM harness_host_ownership').get(),
      { host_epoch: null },
    )
    console.log(
      'Native IPC PASS: blocked Windows stdout reached deadline and released SQLite owner',
    )
  } finally {
    clearTimeout(blockedDeadline)
    if (blocked.exitCode === null) blocked.kill()
    await blocked.exited
    await blocked.stdout.cancel()
    await blockedStderr
  }
}
