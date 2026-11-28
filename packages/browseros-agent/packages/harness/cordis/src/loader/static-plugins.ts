import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { PluginToolOwner } from '../bindings/tool-registration'

/** Boot 提供可信的实例归属，插件业务配置另行解析。 */
export interface PluginInstance extends PluginToolOwner {
  readonly id: string
  readonly config: unknown
}

export interface StaticPlugin {
  readonly id: string
  readonly prepare: (
    config: unknown,
    owner: PluginToolOwner,
  ) => Plugin.Object<void>
}

/** 将 Schema 的输出类型与插件入参绑定，静态表允许不同插件使用不同配置。 */
export function defineStaticPlugin<T>(definition: {
  readonly id: string
  readonly schema: { parse(raw: unknown): T }
  readonly inject?: readonly string[]
  readonly apply: (
    ctx: Context,
    config: T,
    owner: PluginToolOwner,
  ) => void | Promise<void>
}): StaticPlugin {
  const { id, schema, apply } = definition
  const inject = [...(definition.inject ?? [])]
  return Object.freeze({
    id,
    prepare(raw: unknown, owner: PluginToolOwner) {
      const config = schema.parse(raw)
      return {
        name: id,
        inject: [...inject],
        apply(ctx: Context) {
          return apply(ctx, config, owner)
        },
      }
    },
  })
}

/** 在第一个插件启动前完成整批入口、实例归属和业务配置校验。 */
export function prepareStaticPlugins(
  catalog: readonly StaticPlugin[],
  instances: readonly PluginInstance[],
) {
  const entries = new Map<string, StaticPlugin>()
  for (const entry of catalog) {
    if (!entry.id.trim() || entries.has(entry.id))
      throw new Error(`静态插件 ID 为空或重复: ${entry.id}`)
    entries.set(entry.id, entry)
  }
  const owners = new Set<string>()
  return instances.map(({ id, ownerId, scopeId, config }) => {
    const entry = entries.get(id)
    if (!entry) throw new Error(`静态插件表中没有入口: ${id}`)
    if (!ownerId.trim() || !scopeId.trim() || owners.has(ownerId))
      throw new Error(`插件实例归属无效或 owner 重复: ${ownerId}`)
    owners.add(ownerId)
    const owner = Object.freeze({ ownerId, scopeId })
    return { ownerId, scopeId, id, plugin: entry.prepare(config, owner) }
  })
}
