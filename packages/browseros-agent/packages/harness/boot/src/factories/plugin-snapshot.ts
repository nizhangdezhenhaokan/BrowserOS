import {
  authorizePluginSnapshot,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { PluginsSnapshotQuery } from '@browseros/harness-core-api/runtime-facade'
import type { PluginCatalog } from '../catalog/plugin-catalog'

/** 两种装配借用同一按次 Caller 授权查询。 */
export function bindPluginSnapshot(
  catalog: PluginCatalog,
  access: CallerAccessResolver,
): PluginsSnapshotQuery {
  if (catalog.hostEpoch !== access.hostEpoch)
    throw new Error('插件目录与 CallerAccess 所属 Host 不一致')
  return async (caller, params, options) => {
    const allowed = await authorizePluginSnapshot(
      access,
      caller,
      params,
      options,
    )
    if (!allowed.ok) return allowed
    options?.signal?.throwIfAborted()
    const value = catalog.read(allowed.value)
    options?.signal?.throwIfAborted()
    return { ok: true, value }
  }
}
