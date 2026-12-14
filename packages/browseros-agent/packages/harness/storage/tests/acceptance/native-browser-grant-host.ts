import assert from 'node:assert/strict'
import { Writable } from 'node:stream'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { parseNativeLaunchConfig } from '../../../../../apps/server/src/harness/native-launch-config'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { readNativeProductBrowserOptions } from '../../../../../apps/server/src/harness/native-product-browser-config'
import { createStaticHostLifecycle } from '../../../boot/src/lifecycle/static-host-lifecycle'

// 仅验收产物暂缓第一条成功回执，保留正式 Host 的授予、协议与退出。
const launch = parseNativeLaunchConfig(process.argv.slice(2))
const browser = await readNativeProductBrowserOptions(process.env)
assert(browser)
let held = false
const output = new Writable({
  write(chunk, _encoding, done) {
    async function deliver() {
      const frame = JSON.parse(chunk.toString('utf8'))
      if (
        !held &&
        typeof frame.id === 'string' &&
        frame.id.startsWith('browser:grant:') &&
        frame.result
      ) {
        held = true
        await Bun.write(`${launch.database}.grant-held`, frame.result.grantId)
        const deadline = AbortSignal.timeout(7000)
        while (!(await Bun.file(`${launch.database}.grant-release`).exists())) {
          deadline.throwIfAborted()
          await Bun.sleep(10)
        }
      }
      process.stdout.write(chunk, done)
    }
    void deliver().catch(done)
  },
})
await runNativeHost({
  identity: launch.identity,
  ...createNativeProductOptions(launch, browser),
  createHost: createStaticHostLifecycle,
  output,
  writeTimeoutMs: 8000,
})
