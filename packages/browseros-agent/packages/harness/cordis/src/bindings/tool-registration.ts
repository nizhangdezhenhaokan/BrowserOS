import type {
  ToolImplementation,
  ToolRegistrationDefinition,
} from '@browseros/harness-core/tools/tool-registry'
import type { Context } from '@deepseek-ai/cordis'
import { getToolRegistry } from '../services/tool-registry-service'

export type PluginToolOwner = Readonly<
  Pick<ToolRegistrationDefinition, 'ownerId' | 'scopeId'>
>

/** 在插件 Fiber 的 effect 内取得注册，同时交还该次注册的精确撤销句柄。 */
export function registerPluginTool(
  ctx: Context,
  owner: PluginToolOwner,
  definition: Omit<ToolRegistrationDefinition, 'ownerId' | 'scopeId'>,
  implementation: ToolImplementation,
): void {
  ctx.fiber.effect(() => {
    const registration = getToolRegistry(ctx).register(
      { ...definition, ownerId: owner.ownerId, scopeId: owner.scopeId },
      implementation,
    )
    return registration.dispose
  }, 'harness.registerPluginTool')
}
