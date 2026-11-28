import type { HookRegistry } from '@browseros/harness-core/hooks/hook-types'
import type { Context } from '@deepseek-ai/cordis'

export const HOOK_REGISTRY_SERVICE = 'harnessHookRegistry'

/** 与 Core/Executor 借用同一实例，依赖可见性由 Cordis 检查。 */
export function provideHookRegistry(ctx: Context, registry: HookRegistry) {
  ctx.provide(HOOK_REGISTRY_SERVICE, registry)
}

export function getHookRegistry(ctx: Context): HookRegistry {
  const registry = (
    ctx as Context & { readonly harnessHookRegistry?: HookRegistry }
  ).harnessHookRegistry
  if (!registry) throw new Error('当前插件缺少 HookRegistry 服务')
  return registry
}
