import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createHarnessClient } from '../../../client/src/client'
import { harnessMigrations } from '../../src/migrations/manifest'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { verifyC6Graph } from './verify-host-graph'

const artifact = process.argv[2]
const composition = process.argv[3] ?? 'static'
if (composition !== 'static' && composition !== 'cordis')
  throw new Error('验收装配方式必须为 static 或 cordis')
if (!artifact || process.platform !== 'win32')
  throw new Error('请在 Windows 上指定编译产物')

// 先核对实际已编译的依赖图，再从不含 workspace 的临时目录启动 exe。
const graph = verifyC6Graph(
  await Bun.file(`${artifact}.meta.json`).json(),
  artifact,
  composition,
)
await withSqliteFile(async (path) => {
  const token = crypto.randomUUID()
  const directory = dirname(path)
  const executable = join(directory, basename(artifact))
  await copyFile(resolve(artifact), executable)
  const child = spawn(executable, [path], {
    cwd: directory,
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: directory,
      TMP: directory,
      HARNESS_C6_TOKEN: token,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const exited = once(child, 'close')
  const timeout = setTimeout(() => child.kill(), 20000)
  const lines = createInterface({ input: child.stdout })
  let client: ReturnType<typeof createHarnessClient> | undefined
  try {
    const ready = await Promise.race([
      once(lines, 'line').then(([line]) => JSON.parse(line)),
      exited.then(([code]) => {
        throw new Error(`Host 就绪前退出: ${code}`)
      }),
    ])
    const url = new URL(ready.url)
    assert.equal(ready.composition, composition)
    assert.equal(url.hostname, '127.0.0.1')
    assert.equal(url.pathname, '/harness/ws')
    const Socket = WebSocket as unknown as new (
      url: string | URL,
      options: Bun.WebSocketOptions,
    ) => WebSocket
    client = createHarnessClient({
      url,
      clientInfo: { name: 'c6-verifier', version: '1' },
      maxReassembledBytes: 65536,
      createSocket: (address) =>
        new Socket(address, {
          headers: {
            origin: 'http://127.0.0.1:8080',
            authorization: `Bearer ${token}`,
          },
        }),
    })
    const init = await client.connect()
    assert.equal(init.hostEpoch, ready.hostEpoch)
    assert.equal(init.protocolVersion, HARNESS_PROTOCOL_VERSION)
    assert.deepEqual(init.serverInfo, { name: 'harness-c6', version: '1' })
    assert.equal(init.session.profileId, 'integration-profile')
    assert.equal(init.session.subjectId, 'integration-subject')
    assert.equal(ready.driver.kind, 'native-loop')
    assert.deepEqual(init.capabilities.drivers, [ready.driver])
    assert.deepEqual(
      await client.request('capabilities/read', undefined),
      init.capabilities,
    )
    assert.deepEqual(await client.request('health/ping', undefined), {
      status: 'ok',
      hostEpoch: ready.hostEpoch,
    })
    const { thread } = await client.request('thread/create', {})
    const { threadId } = thread
    const snapshot = await client.request('thread/read', { threadId })
    const page = await client.request('events/read', {
      threadId,
      afterSeq: 0,
    })
    assert.deepEqual(snapshot.thread, thread)
    assert.equal(snapshot.throughSeq, page.throughSeq)
    assert.equal(page.events.length, 1)
    assert.equal(page.events[0]?.type, 'thread/created')
    assert.equal(page.events[0]?.schemaVersion, HARNESS_EVENT_SCHEMA_VERSION)

    function readDatabase() {
      const db = new Database(path, { readonly: true })
      try {
        return {
          owner: db
            .query(
              'SELECT host_epoch FROM harness_host_ownership WHERE singleton = 1',
            )
            .get(),
          migration: db.query('PRAGMA user_version').get(),
        }
      } finally {
        db.close()
      }
    }
    assert.deepEqual(readDatabase(), {
      owner: { host_epoch: ready.hostEpoch },
      migration: { user_version: harnessMigrations.length },
    })
    // 保持客户端在线，请 Host 自行关闭连接并释放持久写入资格。
    child.stdin.end()
    const [code, signal] = await exited
    assert.equal(signal, null)
    assert.equal(code, 0)
    assert.deepEqual(readDatabase().owner, { host_epoch: null })
    const successor = await createSqliteStorage(
      sqliteOptions(path, 'c6-successor'),
    )
    try {
      assert.deepEqual(readDatabase().owner, { host_epoch: 'c6-successor' })
    } finally {
      await successor.owner.close()
    }
    const listener = createServer()
    const bound = once(listener, 'listening')
    listener.listen({
      host: url.hostname,
      port: Number(url.port),
      exclusive: true,
    })
    await bound
    const closed = once(listener, 'close')
    listener.close()
    await closed
    console.log(
      `C6 PASS (${composition}): ${graph.modules} modules (${graph.cordisModules} Cordis), protocol ${init.protocolVersion}, event ${HARNESS_EVENT_SCHEMA_VERSION}, SQLite ${harnessMigrations.length}, Thread and health OK, exit 0, port rebound, SQLite owner released`,
    )
  } finally {
    clearTimeout(timeout)
    client?.close()
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
})
