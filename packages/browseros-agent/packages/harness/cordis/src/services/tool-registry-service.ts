import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { Context } from '@deepseek-ai/cordis'

/** Boot 与插件的 inject 声明共用此服务名。 */
export const TOOL_REGISTRY_SERVICE = 'harnessToolRegistry'

type ToolContext = Context & { readonly [TOOL_REGISTRY_SERVICE]?: ToolRegistry }

export function provideToolRegistry(
  ctx: Context,
  registry: ToolRegistry,
): void {
  ctx.provide(TOOL_REGISTRY_SERVICE, registry)
}

export function getToolRegistry(ctx: Context): ToolRegistry {
  // 使用 Cordis 的属性访问，由当前 Fiber 核对依赖声明和可见范围。
  const registry = (ctx as ToolContext)[TOOL_REGISTRY_SERVICE]
  if (!registry) throw new Error('当前插件缺少 ToolRegistry 服务')
  return registry
}
