import { createStaticHostLifecycle } from '@browseros/harness-boot/lifecycle/static-host-lifecycle'
import { runNativeHost } from './native-host'
import { parseNativeLaunchConfig } from './native-launch-config'
import { createNativeProductOptions } from './native-product-bootstrap'
import { readNativeProductBrowserOptions } from './native-product-browser-config'

try {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Native Host requires Windows x64')
  const config = parseNativeLaunchConfig(process.argv.slice(2))
  // 可选模型路由在 Boot 获取 SQLite 写入资格前完成启动检查。
  const browser = await readNativeProductBrowserOptions(process.env)
  await runNativeHost({
    identity: config.identity,
    ...createNativeProductOptions(config, browser),
    createHost: createStaticHostLifecycle,
  })
} catch (error) {
  // stdout 专用于私有 IPC，启动或收尾错误发往 stderr。
  console.error(error instanceof Error ? error.message : 'Native Host failed')
  process.exitCode = 1
}
