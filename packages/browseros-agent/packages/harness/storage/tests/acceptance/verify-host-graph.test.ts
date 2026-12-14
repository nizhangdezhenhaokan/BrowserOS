import { expect, test } from 'bun:test'
import { verifyC6Graph } from './verify-host-graph'

const plugin = 'packages/harness/boot/src/plugin-bootstrap.ts'
const pluginCatalog = 'packages/harness/boot/src/catalog/plugin-catalog.ts'
const jobStdio = 'packages/harness/subprocess/src/backends/windows-job-stdio.ts'
const jobWrite =
  'packages/harness/subprocess/src/backends/windows-job-write-restricted.ts'
const windowsRead = 'packages/harness/fs/src/backends/windows-read.ts'
const noReparse = 'packages/harness/sandbox/src/backends/windows-no-reparse.ts'
const fiber = 'vendor/deepseek-harness/vendor/cordis/src/fiber.ts'
const corePlugin = 'packages/harness/boot/src/plugins/core-plugin.ts'
const base = 'packages/harness/bundle/src/base.ts'
const hook = 'packages/harness/cordis/src/bindings/hook-registration.ts'
const tool = 'packages/harness/storage/tests/fixtures/tool-plugin.ts'
const exe = 'harness-host.exe'

/** 用实际编译元数据的形状记录产出字节和 external 边。 */
function fixture(composition: 'static' | 'cordis' = 'static') {
  const inputs = {
    'packages/harness/boot/src/core-bootstrap.ts': { bytesInOutput: 20 },
    [pluginCatalog]: { bytesInOutput: 12 },
    'packages/harness/boot/src/lifecycle/static-host-lifecycle.ts': {
      bytesInOutput: 8,
    },
    'packages/harness/core/src/create-harness-core.ts': { bytesInOutput: 18 },
    'apps/server/src/harness/websocket.ts': { bytesInOutput: 30 },
    [jobStdio]: { bytesInOutput: 14 },
    [jobWrite]: { bytesInOutput: 16 },
    [windowsRead]: { bytesInOutput: 17 },
    [noReparse]: { bytesInOutput: 19 },
    [plugin]: { bytesInOutput: composition === 'cordis' ? 8 : 0 },
    [fiber]: { bytesInOutput: composition === 'cordis' ? 18 : 0 },
    [corePlugin]: { bytesInOutput: composition === 'cordis' ? 11 : 0 },
    [base]: { bytesInOutput: composition === 'cordis' ? 6 : 0 },
    [hook]: { bytesInOutput: composition === 'cordis' ? 7 : 0 },
    [tool]: { bytesInOutput: composition === 'cordis' ? 9 : 0 },
  }
  const entryPoint = `packages/harness/storage/tests/acceptance/${
    composition === 'static' ? 'host.ts' : 'host-cordis.ts'
  }`
  const source: Parameters<typeof verifyC6Graph>[0]['inputs'] =
    Object.fromEntries(
      Object.keys(inputs).map((path) => [
        path,
        { imports: [{ path: 'bun:sqlite', external: true }] },
      ]),
    )
  return {
    inputs: source,
    outputs: { [exe]: { entryPoint, inputs, imports: [] } },
  }
}

test('静态产物按实际写入的字节判断依赖，允许被裁剪的模块和 Bun 内置模块', () => {
  expect(verifyC6Graph(fixture(), exe, 'static')).toEqual({
    modules: 9,
    cordisModules: 0,
  })
})

test('两种产物都包含插件目录和 Windows 进程及文件后端', () => {
  for (const composition of ['static', 'cordis'] as const) {
    for (const path of [
      pluginCatalog,
      jobStdio,
      jobWrite,
      windowsRead,
      noReparse,
    ] as const) {
      const graph = fixture(composition)
      graph.outputs[exe].inputs[path] = { bytesInOutput: 0 }
      expect(() => verifyC6Graph(graph, exe, composition)).toThrow(path)
    }
  }
})

test('静态产物拒绝链接进 exe 的 Cordis，即使仍声明为静态入口', () => {
  const graph = fixture()
  graph.outputs[exe].inputs[fiber] = { bytesInOutput: 18 }
  expect(() => verifyC6Graph(graph, exe, 'static')).toThrow('包含 Cordis')
})

test('两种 exe 需匹配编译入口，Cordis 路径要求框架实际进入产物', () => {
  expect(() => verifyC6Graph(fixture(), exe, 'cordis')).toThrow('入口不符')
  const graph = fixture('cordis')
  expect(verifyC6Graph(graph, exe, 'cordis')).toMatchObject({
    cordisModules: 1,
  })
  graph.outputs[exe].inputs[fiber] = { bytesInOutput: 0 }
  expect(() => verifyC6Graph(graph, exe, 'cordis')).toThrow(
    '缺少 vendored Cordis',
  )
})

test('编译输出 imports 为空时，也拒绝输入图中的未打包运行依赖', () => {
  const graph = fixture()
  graph.inputs['apps/server/src/harness/websocket.ts'] = {
    imports: [{ path: 'unbundled-package', external: true }],
  }
  expect(() => verifyC6Graph(graph, exe, 'static')).toThrow('未打包的运行依赖')
})

test('Cordis 产物要求 Base、Core 薄插件和真实贡献桥均写入 exe', () => {
  for (const path of [base, corePlugin, tool, hook] as const) {
    const graph = fixture('cordis')
    graph.outputs[exe].inputs[path] = { bytesInOutput: 0 }
    expect(() => verifyC6Graph(graph, exe, 'cordis')).toThrow(path)
  }
})

test('输入图的相对 external 目标须已进入同一产物', () => {
  const graph = fixture('cordis')
  graph.inputs[plugin] = {
    imports: [{ path: './core-bootstrap.ts', external: true }],
  }
  expect(verifyC6Graph(graph, exe, 'cordis').cordisModules).toBe(1)
  graph.inputs[plugin] = {
    imports: [{ path: './missing.ts', external: true }],
  }
  expect(() => verifyC6Graph(graph, exe, 'cordis')).toThrow('未打包的运行依赖')
})
