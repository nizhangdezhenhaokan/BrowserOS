import { baseBundle } from '@browseros/harness-bundle/base'
import type {
  PluginInstance,
  StaticPlugin,
} from '@browseros/harness-cordis/loader/static-plugins'
import {
  type PluginRuntime,
  startPluginRuntime,
} from '@browseros/harness-cordis/plugin-manager/plugin-runtime'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { CoreBootstrap, CoreBootstrapOptions } from './core-bootstrap'
import { isDelegateRegistry } from './factories/delegate-agent'
import { CORE_SERVICE, createCorePlugin } from './plugins/core-plugin'

export interface PluginBootstrapExtensions {
  readonly catalog: readonly StaticPlugin[]
  /** Registry/工具贡献在 Core 构造前注册，Core 服务的消费者在构造后挂载。 */
  readonly beforeCore?: readonly PluginInstance[]
  readonly afterCore?: readonly PluginInstance[]
  readonly scopedServices?: readonly string[]
  readonly toolRegistry?: ToolRegistry
}

/** Cordis 构造同一 Core 工厂，返回与静态装配相同的 Host 契约。 */
export async function createPluginBootstrap(
  options: CoreBootstrapOptions,
  extensions?: PluginBootstrapExtensions,
): Promise<CoreBootstrap> {
  if (extensions?.scopedServices?.includes(CORE_SERVICE))
    throw new Error('Core 服务必须在 Host 内共享')
  if (
    extensions?.toolRegistry &&
    options.tools &&
    extensions.toolRegistry !== options.tools.executor.registry
  )
    throw new Error('插件与 Core 必须使用同一 ToolRegistry')
  let current: CoreBootstrap | undefined
  const registry = options.tools?.executor.registry
  const toolRegistry =
    extensions?.toolRegistry ??
    (options.delegateAgent && isDelegateRegistry(registry)
      ? registry
      : undefined)
  let plugins: PluginRuntime | undefined
  const core = createCorePlugin(options, {
    created(boot) {
      current = boot
    },
    async beforeStorageClose() {
      await plugins?.close()
    },
  })
  plugins = await startPluginRuntime({
    ...(options.core.hooks ? { hookRegistry: options.core.hooks } : {}),
    ...(toolRegistry ? { toolRegistry } : {}),
    ...(extensions?.scopedServices
      ? { scopedServices: extensions.scopedServices }
      : {}),
    catalog: [core, ...(extensions?.catalog ?? [])],
    plugins: [
      ...(extensions?.beforeCore ?? []),
      {
        // Base 只声明可信入口；每个 Host 给同一个必装插件绑定自己的作用域。
        ...baseBundle.core,
        ownerId: baseBundle.core.id,
        scopeId: options.hostEpoch,
      },
      ...(extensions?.afterCore ?? []),
    ],
  })
  if (!current) {
    await plugins.close()
    throw new Error('Cordis 装配缺少 Core')
  }
  return current
}
