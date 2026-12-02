import { registerPluginTool } from '@browseros/harness-cordis/bindings/tool-registration'
import { getToolRegistry } from '@browseros/harness-cordis/services/tool-registry-service'
import type { Context } from '@deepseek-ai/cordis'
import type { RegisterDelegateAgent } from '../factories/delegate-agent'

/** 工具注册由 Core 所在的 Cordis Fiber 撤销。 */
export function registerCordisDelegateAgent(
  ctx: Context,
): RegisterDelegateAgent {
  return ({ ownerId, scopeId, ...definition }, implementation) => {
    const registry = getToolRegistry(ctx)
    registerPluginTool(ctx, { ownerId, scopeId }, definition, implementation)
    const descriptor = registry.find(scopeId, definition.toolName)
    if (!descriptor) throw new Error('Cordis 未取得委派工具注册')
    return { descriptor, dispose() {} }
  }
}
