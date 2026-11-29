import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { registerPluginHook } from '../../../cordis/src/bindings/hook-registration'
import { defineStaticPlugin } from '../../../cordis/src/loader/static-plugins'
import { HOOK_REGISTRY_SERVICE } from '../../../cordis/src/services/hook-registry-service'
import { toolPlugin } from '../fixtures/tool-plugin'
import { runC6Host } from './host-fixture'

// 编译入口固定验收插件清单，真实 Fiber 负责注册与撤销。
await runC6Host('cordis', (options, fixture, observer) => {
  const tool = toolPlugin(fixture)
  const { ownerId, scopeId, ...definition } = observer.definition
  const turnObserver = defineStaticPlugin({
    id: ownerId,
    inject: [HOOK_REGISTRY_SERVICE],
    schema: { parse: () => null },
    apply(ctx, _config, owner) {
      registerPluginHook(ctx, owner, definition, observer.handler)
    },
  })
  return createHostLifecycle({
    ...options,
    composition: 'cordis',
    plugins: {
      ...tool,
      catalog: [...tool.catalog, turnObserver],
      beforeCore: [
        ...tool.beforeCore,
        { id: turnObserver.id, ownerId, scopeId, config: null },
      ],
    },
  })
})
