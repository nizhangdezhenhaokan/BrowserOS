import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { parseNativeLaunchConfig } from '../../../../../apps/server/src/harness/native-launch-config'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { createStaticHostLifecycle } from '../../../boot/src/lifecycle/static-host-lifecycle'
import { directoryIdentity } from '../fixtures/native-workspace-identity'

// 仅编译到验收临时目录。真实目录选择器由独立的 --workspace 路径覆盖。
try {
  const config = parseNativeLaunchConfig(process.argv.slice(2))
  const product = createNativeProductOptions(config)
  const { hostEpoch } = product.bootstrap
  assert(hostEpoch)
  const root = resolve(dirname(config.database), '../../../workspace')
  const dispatchGate = resolve(root, '../workspace-dispatch.gate')
  const holdDispatch = await Bun.file(dispatchGate).exists()
  assert(await Bun.file(resolve(root, 'stage12.txt')).exists())
  const grant = await product.workspace.install({
    hostEpoch,
    profileBinding: config.identity.profileBinding,
    root,
    revision: 1,
    directoryIdentity: directoryIdentity(root),
  })
  assert(grant, '无法安装本轮验收的 NTFS 授予')
  const { bootstrap } = product
  const authorizeDispatch = bootstrap.core.authorizeDispatch
  let dispatchChecks = 0
  await runNativeHost({
    identity: config.identity,
    ...product,
    bootstrap: holdDispatch
      ? {
          ...bootstrap,
          core: {
            ...bootstrap.core,
            async authorizeDispatch(request) {
              // Core 已持久化 running，第二次授权前等待验收页读取原快照。
              if (++dispatchChecks === 2) {
                const timeout = AbortSignal.timeout(9_000)
                while (await Bun.file(dispatchGate).exists()) {
                  timeout.throwIfAborted()
                  await Bun.sleep(20)
                }
              }
              return authorizeDispatch(request)
            },
          },
        }
      : bootstrap,
    createHost: createStaticHostLifecycle,
  })
} catch (error) {
  console.error(error instanceof Error ? error.message : '验收 Host 启动失败')
  process.exitCode = 1
}
