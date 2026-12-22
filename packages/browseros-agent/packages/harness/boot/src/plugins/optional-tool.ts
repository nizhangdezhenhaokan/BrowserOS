import { registerPluginTool } from '@browseros/harness-cordis/bindings/tool-registration'
import { defineStaticPlugin } from '@browseros/harness-cordis/loader/static-plugins'
import { startPluginRuntime } from '@browseros/harness-cordis/plugin-manager/plugin-runtime'
import { TOOL_REGISTRY_SERVICE } from '@browseros/harness-cordis/services/tool-registry-service'
import type { OptionalMount } from '../catalog/plugin-lifecycle'

/** 可选实例独占 Fiber。沿用既有注册与撤销，不在运行中重新构造 Core。 */
export const mountOptionalTool: OptionalMount = async ({
  id,
  registry,
  hooks,
  definition,
  implementation,
}) => {
  const { ownerId, scopeId, ...descriptor } = definition
  const entry = defineStaticPlugin({
    id,
    inject: [TOOL_REGISTRY_SERVICE],
    schema: {
      parse(config: unknown) {
        if (config !== null) throw new Error('静态入口不接受外部参数')
      },
    },
    apply(ctx, _config, owner) {
      registerPluginTool(ctx, owner, descriptor, implementation)
    },
  })
  const runtime = await startPluginRuntime({
    catalog: [entry],
    plugins: [{ id, ownerId, scopeId, config: null }],
    toolRegistry: registry,
    ...(hooks && { hookRegistry: hooks }),
  })
  return runtime.close
}
