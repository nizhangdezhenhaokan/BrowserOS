import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { copyFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'

const [browser, ...hosts] = process.argv.slice(2)
assert(
  process.platform === 'win32' && browser && hosts.length,
  'Specify chrome.exe and compiled Harness Host exe paths',
)

/** 轮询只等自有测试进程产物，失败时保留最后的浏览器日志。 */
async function waitFor<T>(
  read: () => Promise<T | undefined>,
  timeoutMs: number,
) {
  const deadline = performance.now() + timeoutMs
  do {
    const result = await read()
    if (result !== undefined) return result
    await Bun.sleep(50)
  } while (performance.now() < deadline)
  throw new Error('Chromium Native IPC evidence timed out')
}

async function closeBrowser(directory: string) {
  const [port, endpoint] = (
    await Bun.file(join(directory, 'DevToolsActivePort')).text()
  )
    .trim()
    .split(/\r?\n/)
  assert(
    port && /^\d+$/.test(port) && endpoint?.startsWith('/devtools/browser/'),
  )
  const ws = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('Chromium did not open its local shutdown endpoint'))
    }, 5_000)
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer)
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
        resolve()
      },
      { once: true },
    )
    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer)
        reject(new Error('Chromium shutdown socket failed'))
      },
      { once: true },
    )
  })
  return ws
}

/** 真实 Chromium manager 持有的进程和管道必须先退出，SQLite 才能交接。 */
async function verifyChromium(executable: string, host: string) {
  await withSqliteFile(async (unusedFixturePath) => {
    const directory = dirname(unusedFixturePath)
    const isolatedHost = join(directory, 'Harness Host.exe')
    await copyFile(resolve(host), isolatedHost)
    const profile = join(directory, 'profile')
    const path = join(profile, '.browseros', 'harness-native.sqlite')
    const logPath = join(directory, 'chrome.log')
    const child = Bun.spawn(
      [
        resolve(executable),
        `--harness-native-host=${isolatedHost}`,
        `--user-data-dir=${profile}`,
        '--enable-logging=stderr',
        '--remote-debugging-port=0',
        '--disable-background-networking',
        '--no-first-run',
        '--headless',
        'about:blank',
      ],
      {
        cwd: dirname(resolve(executable)),
        env: {
          ...process.env,
          HARNESS_C6_NATIVE_STDERR_STRESS: '1',
        },
        stderr: Bun.file(logPath),
        stdout: 'ignore',
        windowsHide: true,
      },
    )
    // Windows 的官方构建使用 stderr 模式，将 Chromium 日志直接重定向到验收文件。
    const log = async () => {
      const file = Bun.file(logPath)
      return (await file.exists()) ? file.text() : ''
    }
    function readOwner() {
      using db = new Database(path, { readonly: true })
      return db.query('SELECT host_epoch FROM harness_host_ownership').get()
    }
    let shutdown: WebSocket | undefined
    try {
      const ready = await waitFor(async () => {
        if (child.exitCode !== null)
          throw new Error(`Chromium exited ${child.exitCode}`)
        const ready =
          /Harness Native Host ready; generation=\d+ pid=(\d+) hostEpoch=([0-9a-f-]+)/.exec(
            await log(),
          )
        return ready ?? undefined
      }, 25_000)
      const [, pid, hostEpoch] = ready
      assert(pid && hostEpoch)
      assert.deepEqual(readOwner(), { host_epoch: hostEpoch })
      process.kill(Number(pid), 0)
      await waitFor(
        async () =>
          (await Bun.file(join(profile, 'DevToolsActivePort')).exists()) ||
          undefined,
        5_000,
      )
      shutdown = await closeBrowser(profile)
      const deadline = setTimeout(() => child.kill(), 20_000)
      const exitCode = await child.exited.finally(() => clearTimeout(deadline))
      assert.equal(exitCode, 0)
      const logs = await log()
      assert.match(logs, /Harness Native Host exit code=0 eof=1/)
      const drained =
        /Harness Native Host pipes closed; stderr bytes=(\d+) stdout clean=1/.exec(
          logs,
        )
      // 与编译夹具的压力正文、分隔符和启动行逐字节核对。
      assert(drained)
      assert.equal(
        Number(drained[1]),
        128 * 1024 + Buffer.byteLength('\nHarness Native Host ready\n'),
      )
      assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' })
      assert.deepEqual(readOwner(), { host_epoch: null })
      const successor = await createSqliteStorage(
        sqliteOptions(path, 'chromium-successor'),
      )
      try {
        assert.deepEqual(readOwner(), { host_epoch: 'chromium-successor' })
      } finally {
        await successor.owner.close()
      }
      console.log(
        `Chromium Native IPC PASS (${host}): hostEpoch ${hostEpoch}, stderr drained, stdout clean, EOF exit 0, SQLite owner handed off`,
      )
    } catch (error) {
      console.error((await log()).split('\n').slice(-40).join('\n'))
      throw error
    } finally {
      shutdown?.close()
      if (child.exitCode === null) child.kill()
      await child.exited
    }
  })
}

for (const host of hosts) await verifyChromium(browser, host)
