import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createHarnessClient } from '../../../client/src/client'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'

const artifact = process.argv[2]
const composition = process.argv[3] ?? 'static'
if (composition !== 'static' && composition !== 'cordis')
  throw new Error('验收装配方式必须为 static 或 cordis')
if (!artifact || process.platform !== 'win32')
  throw new Error('请在 Windows 上指定编译产物')
await withSqliteFile(async (path) => {
  const token = crypto.randomUUID()
  const child = spawn(resolve(artifact), [path], {
    cwd: resolve(path, '..'),
    env: {
      ...process.env,
      HARNESS_C6_TOKEN: token,
      HARNESS_COMPOSITION: composition,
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
    function readOwner() {
      const db = new Database(path, { readonly: true })
      try {
        return db
          .query(
            'SELECT host_epoch FROM harness_host_ownership WHERE singleton = 1',
          )
          .get()
      } finally {
        db.close()
      }
    }
    assert.deepEqual(readOwner(), { host_epoch: ready.hostEpoch })
    // 保持客户端在线，请 Host 自行关闭连接并释放持久写入资格。
    child.stdin.end()
    const [code, signal] = await exited
    assert.equal(signal, null)
    assert.equal(code, 0)
    assert.deepEqual(readOwner(), { host_epoch: null })
    const successor = await createSqliteStorage(
      sqliteOptions(path, 'c6-successor'),
    )
    try {
      assert.deepEqual(readOwner(), { host_epoch: 'c6-successor' })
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
      `C6 PASS (${composition}): ${url}, native-loop, health/ping OK, exit 0, port rebound, SQLite owner released`,
    )
  } finally {
    clearTimeout(timeout)
    client?.close()
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
})
