import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { registerPluginHook } from '../../../cordis/src/bindings/hook-registration'
import { defineStaticPlugin } from '../../../cordis/src/loader/static-plugins'
import { HOOK_REGISTRY_SERVICE } from '../../../cordis/src/services/hook-registry-service'
import { toolPlugin } from '../fixtures/tool-plugin'
import { runCompiledGoal } from './compiled-goal'
import { runCompiledInteraction } from './compiled-interaction'
import { runCompiledNativeIpc } from './compiled-native-ipc'
import { runCompiledPlan } from './compiled-plan'
import { runC6Host } from './host-fixture'

// 同一 Cordis exe 也可在独立数据库中执行可信编排探针。
if (process.argv[2] === '--goal') {
  await runCompiledGoal((options) =>
    createHostLifecycle({ ...options, composition: 'cordis' }),
  )
} else if (process.argv[2] === '--plan') {
  await runCompiledPlan((options) =>
    createHostLifecycle({ ...options, composition: 'cordis' }),
  )
} else if (process.argv[2] === '--interaction') {
  await runCompiledInteraction((options) =>
    createHostLifecycle({ ...options, composition: 'cordis' }),
  )
} else if (process.argv[2] === '--native-stdio') {
  await runCompiledNativeIpc((options) =>
    createHostLifecycle({ ...options, composition: 'cordis' }),
  )
} else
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
