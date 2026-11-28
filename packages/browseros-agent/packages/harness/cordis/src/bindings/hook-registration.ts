import type {
  HookDefinition,
  HookMap,
  HookName,
} from '@browseros/harness-core/hooks/hook-types'
import type { Context } from '@deepseek-ai/cordis'
import { getHookRegistry } from '../services/hook-registry-service'
import type { PluginToolOwner } from './tool-registration'

/** 使用受信实例 owner/scope，精确撤销原注册；运行时在 Fiber 释放前先排空。 */
export function registerPluginHook<K extends HookName>(
  ctx: Context,
  owner: PluginToolOwner,
  definition: Omit<HookDefinition<K>, 'ownerId' | 'scopeId'>,
  handler: HookMap[K],
): void {
  ctx.fiber.effect(
    () =>
      getHookRegistry(ctx).register({ ...definition, ...owner }, handler)
        .dispose,
    'harness.registerPluginHook',
  )
}
