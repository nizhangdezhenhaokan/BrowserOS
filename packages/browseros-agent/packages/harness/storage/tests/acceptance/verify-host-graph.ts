import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import { basename, posix } from 'node:path'
import type { C6Composition } from './host-fixture'

type Dependency = { path: string; external?: boolean; original?: string }
interface C6Metafile {
  inputs: Record<string, { imports: Dependency[] }>
  outputs: Record<
    string,
    {
      entryPoint?: string
      inputs: Record<string, { bytesInOutput: number }>
      imports: Dependency[]
    }
  >
}

const required = [
  'packages/harness/boot/src/core-bootstrap.ts',
  'packages/harness/core/src/create-harness-core.ts',
  'apps/server/src/harness/websocket.ts',
]
const staticLifecycle =
  'packages/harness/boot/src/lifecycle/static-host-lifecycle.ts'
const productEntry = 'apps/server/src/harness/native-product-entry.ts'
const requiredProduct = [
  staticLifecycle,
  'apps/server/src/harness/native-launch-config.ts',
  'apps/server/src/harness/native-product-browser-config.ts',
  'apps/server/src/harness/native-product-expert-config.ts',
  'apps/server/src/harness/native-product-experts.ts',
  'apps/server/src/harness/native-expert-refresh.ts',
  'apps/server/src/harness/native-agent-list.ts',
  'packages/harness/app-server/src/subscriptions/agent-list-subscription.ts',
  'packages/harness/boot/src/factories/expert-catalog.ts',
  'packages/harness/boot/src/factories/resolve-expert-credential.ts',
  'packages/harness/experts/src/registry/catalog.ts',
  'packages/harness/experts/src/a2a-client/discovery.ts',
  'packages/harness/experts/src/a2a-client/network-policy.ts',
  'apps/server/src/harness/native-product-bootstrap.ts',
  'apps/server/src/harness/native-host.ts',
  'apps/server/src/harness/native-stdio.ts',
  'apps/server/src/harness/native-client-ticket.ts',
  'apps/server/src/harness/native-control-plane.ts',
  'apps/server/src/harness/native-workspace-task.ts',
  'packages/harness/core/src/drivers/tool-task-driver.ts',
  'packages/harness/fs/src/backends/windows-read.ts',
  'packages/harness/models/assets/deepseek-v41-flash-1017/chat_template.jinja',
  'packages/harness/models/assets/deepseek-v41-flash-1017/tokenizer.json',
  'packages/harness/models/src/adapters/deepseek/input-token-estimate.ts',
  'packages/harness/storage/src/create-sqlite-storage.ts',
  'vendor/tokenizers-wasm/tokenizers_wasm_bg.wasm',
]
// Cordis 产物需要同时包含可信 Base 与验收实际消费的插件桥接代码。
const requiredCordis = [
  'packages/harness/boot/src/plugin-bootstrap.ts',
  'packages/harness/boot/src/plugins/core-plugin.ts',
  'packages/harness/bundle/src/base.ts',
  'packages/harness/cordis/src/bindings/hook-registration.ts',
  'packages/harness/storage/tests/fixtures/tool-plugin.ts',
]
const cordisRuntime = 'vendor/deepseek-harness/vendor/cordis/src/'
const cordisPaths = [
  cordisRuntime,
  'vendor/deepseek-harness/vendor/cosmokit/',
  'packages/harness/cordis/',
  'packages/harness/boot/src/plugins/',
  'packages/harness/boot/src/lifecycle/host-lifecycle.ts',
  ...requiredCordis,
]

const normalize = (path: string) =>
  path.replaceAll('\\', '/').replace(/^\.\//, '')
const isExternal = ({ path, external }: Dependency) =>
  external && !isBuiltin(path) && path !== 'bun' && !path.startsWith('bun:')

/** 核对 exe 的真实产出字节和构建时标出的外部运行依赖。 */
function verifyGraph(
  meta: C6Metafile,
  artifact: string,
  composition: C6Composition | 'native-product',
) {
  const output = Object.entries(meta.outputs).find(
    ([path]) => basename(normalize(path)) === basename(normalize(artifact)),
  )?.[1]
  const product = composition === 'native-product'
  const label = product ? 'Native Host' : 'C6'
  const entry = product
    ? productEntry
    : `packages/harness/storage/tests/acceptance/${composition === 'static' ? 'host.ts' : 'host-cordis.ts'}`
  assert(
    output?.entryPoint && normalize(output.entryPoint) === entry,
    `${label} ${composition} 的产物与编译入口不符`,
  )

  const emitted = Object.entries(output.inputs).filter(
    ([, module]) => module.bytesInOutput > 0,
  )
  const paths = new Set(emitted.map(([path]) => normalize(path)))
  const expected = product
    ? requiredProduct
    : [
        'packages/harness/boot/src/catalog/plugin-catalog.ts',
        'packages/harness/subprocess/src/backends/windows-job-stdio.ts',
        'packages/harness/subprocess/src/backends/windows-job-write-restricted.ts',
        'packages/harness/fs/src/backends/windows-read.ts',
        'packages/harness/sandbox/src/backends/windows-no-reparse.ts',
        ...(composition === 'static' ? [staticLifecycle] : requiredCordis),
      ]
  for (const path of [...required, ...expected]) {
    assert(paths.has(path), `${label} 产物缺少模块 ${path}`)
  }

  const legacy = [...paths].find(
    (path) =>
      path.startsWith('apps/server/src/') &&
      !path.startsWith('apps/server/src/harness/'),
  )
  assert(!legacy, `${label} 产物包含旧 Server 代码 ${legacy}`)
  if (product) {
    const fixture = [...paths].find((path) => /(?:^|\/)tests\//.test(path))
    assert(!fixture, `Native Host 产物包含验收夹具 ${fixture}`)
  }
  const cordis = [...paths].filter((path) =>
    path.startsWith(cordisRuntime),
  ).length
  if (composition !== 'cordis') {
    const forbidden = [...paths].find(
      (path) =>
        cordisPaths.some((prefix) => path.startsWith(prefix)) ||
        /(?:^|\/)@deepseek-ai\/(?:cordis|cosmokit)(?:[/@]|$)/.test(path),
    )
    assert(!forbidden, `${label} 静态产物包含 Cordis 模块 ${forbidden}`)
  } else {
    assert(cordis > 0, 'C6 Cordis 产物缺少 vendored Cordis 运行时代码')
  }

  for (const dependency of output.imports) {
    assert(
      !isExternal(dependency),
      `${label} 存在未打包的运行依赖 ${dependency.path}`,
    )
  }

  // Bun 1.4.2 的 exe 输出 imports 可为空，输入还会把被裁剪的相对边记作 external。
  // 只有相对目标已经写入同一 exe 时，允许这一类输入标记。
  for (const [path] of emitted) {
    const source = meta.inputs[path]
    assert(source, `${label} 构建元数据缺少来源 ${path}`)
    for (const dependency of source.imports) {
      if (!isExternal(dependency)) continue
      const reference = dependency.path.replaceAll('\\', '/')
      // Bun 同时记录上游 .js 类型边及其实际解析的 TS 输入，枚举会内联为零输出字节。
      const bundled = source.imports.find(
        (edge) =>
          !edge.external &&
          edge.original === dependency.path &&
          Object.hasOwn(output.inputs, edge.path),
      )
      assert(
        (reference.startsWith('./') || reference.startsWith('../')) &&
          (bundled ||
            paths.has(posix.join(posix.dirname(normalize(path)), reference))),
        `${label} 存在未打包的运行依赖 ${dependency.path}`,
      )
    }
  }
  return { modules: paths.size, cordisModules: cordis }
}

export function verifyC6Graph(
  meta: C6Metafile,
  artifact: string,
  composition: C6Composition,
) {
  return verifyGraph(meta, artifact, composition)
}

export function verifyNativeProductGraph(meta: C6Metafile, artifact: string) {
  return verifyGraph(meta, artifact, 'native-product')
}
