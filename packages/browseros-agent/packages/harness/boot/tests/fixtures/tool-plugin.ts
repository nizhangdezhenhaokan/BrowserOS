import { registerPluginTool } from '@browseros/harness-cordis/bindings/tool-registration'
import { defineStaticPlugin } from '@browseros/harness-cordis/loader/static-plugins'
import { TOOL_REGISTRY_SERVICE } from '@browseros/harness-cordis/services/tool-registry-service'
import type { loopFixture } from '../../../storage/tests/fixtures/native-loop'

/** 同一 Fake Tool 在 Cordis 路径由真实 Fiber 登记并撤销。 */
export function toolPlugin(fixture: ReturnType<typeof loopFixture>) {
  const { registry, definition, implementation } = fixture.tool
  const { ownerId, scopeId, ...metadata } = definition
  const plugin = defineStaticPlugin({
    id: 'fixture-tool',
    inject: [TOOL_REGISTRY_SERVICE],
    schema: { parse: () => null },
    apply(ctx, _config, owner) {
      registerPluginTool(ctx, owner, metadata, implementation)
    },
  })
  return {
    catalog: [plugin],
    toolRegistry: registry,
    beforeCore: [{ id: plugin.id, ownerId, scopeId, config: null }],
  }
}
