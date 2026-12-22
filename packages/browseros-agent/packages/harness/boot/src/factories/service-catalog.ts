import {
  authorizeServiceCatalog,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import {
  type PluginMethod,
  PluginsSnapshotResultSchema,
} from '@browseros/harness-protocol/app/plugins'
import type { ServiceCatalogChanged } from '@browseros/harness-protocol/app/service-catalog'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { McpDirectory } from './mcp-directory'
import type { PluginDirectory } from './plugin-directory'
import { bindPluginSnapshot } from './plugin-snapshot'
import type { SkillDirectory } from './skill-directory'

export interface ServiceSources {
  /** 已配置但不可验证时为 null，明确拒绝原方法，避免客户端误判为旧 Host。 */
  readonly plugins?: PluginDirectory | null
  readonly skills?: SkillDirectory
  readonly mcp?: McpDirectory
}

type Read<
  M extends
    | PluginMethod
    | 'plugins/snapshot'
    | 'skill/list'
    | 'skill/read'
    | 'mcp/list'
    | 'mcp/discover',
> = (
  caller: CallerContext,
  params: HarnessRequestParams<M>,
  options: RuntimeReadOptions,
) => Promise<
  RuntimeResult<{ data: HarnessRequestResult<M>; canDeliver(): boolean }>
>
interface Controls {
  pluginSnapshot?: Read<'plugins/snapshot'>
  contributions?: Read<'ui/contributions/read'>
  presentation?: Read<'ui/presentation/set'>
  pluginSettings?: Read<'plugins/settings/read'>
  pluginSet?: Read<'plugins/enabled/set'>
  pluginReceipt?: Read<'plugins/mutation/read'>
  listMcp?: Read<'mcp/list'>
  discoverMcp?: Read<'mcp/discover'>
  listSkills?: Read<'skill/list'>
  readSkill?: Read<'skill/read'>
  watch: (
    caller: CallerContext,
    params: HarnessRequestParams<'service/catalog/watch'>,
    notify: (change: ServiceCatalogChanged) => void,
    fail: () => void,
    options: RuntimeReadOptions,
  ) => Promise<RuntimeResult<{ close(): Promise<void> }>>
}
async function deniedPlugin(): Promise<RuntimeResult<never>> {
  return {
    ok: false,
    error: {
      message: '插件策略不可用',
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
    },
  }
}

function stale(): RuntimeResult<never> {
  return {
    ok: false,
    error: {
      message: '服务目录或原版本已失效',
      data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
    },
  }
}
function deliver<T extends { canDeliver(): boolean }>(
  value: T | undefined,
): RuntimeResult<T> {
  return value?.canDeliver() ? { ok: true, value } : stale()
}

/** 统一管理服务观察。读取、正文、发现等操作分别核权，提示本身不包含任何目录数据。 */
export function bindServiceCatalog(
  access: CallerAccessResolver,
  sources: ServiceSources | undefined,
) {
  const { skills, mcp } = sources ?? {}
  const plugins = sources?.plugins ?? undefined
  const snapshot = plugins && bindPluginSnapshot(plugins.catalog, access)
  const owners = [skills, mcp, plugins].filter((owner) => owner !== undefined)
  if (owners.some((owner) => owner.hostEpoch !== access.hostEpoch))
    throw new Error('服务目录所属 Host 不一致')
  const controls: Controls = {
    ...(sources?.plugins === null && {
      pluginSnapshot: deniedPlugin,
      contributions: deniedPlugin,
      presentation: deniedPlugin,
      pluginSettings: deniedPlugin,
      pluginSet: deniedPlugin,
      pluginReceipt: deniedPlugin,
    }),
    ...(plugins &&
      snapshot && {
        async pluginSnapshot(caller, params, options) {
          if (caller.type !== 'connection') return stale()
          const result = await snapshot(caller, params, options)
          if (!result.ok) return result
          const data = PluginsSnapshotResultSchema.parse(result.value)
          return deliver({
            data,
            canDeliver: () => plugins.canDeliverSnapshot(data),
          })
        },
        async contributions(caller, params, options) {
          if (caller.type !== 'connection') return stale()
          const grant = await authorizeServiceCatalog(
            access,
            caller,
            { method: 'ui/contributions/read', params },
            options,
          )
          if (!grant.ok) return grant
          return deliver(plugins.contributions(grant.value))
        },
        async presentation(caller, params, options) {
          if (caller.type !== 'connection') return stale()
          const grant = await authorizeServiceCatalog(
            access,
            caller,
            { method: 'ui/presentation/set', params },
            options,
          )
          if (!grant.ok) return grant
          return plugins.set(grant.value, params, options.signal)
        },
        async pluginSettings(caller, params, options) {
          if (caller.type !== 'connection') return stale()
          const grant = await authorizeServiceCatalog(
            access,
            caller,
            { method: 'plugins/settings/read', params },
            options,
          )
          if (!grant.ok) return grant
          return deliver(plugins.list(grant.value, params.browserTools))
        },
        async pluginSet(caller, params, options) {
          if (caller.type !== 'connection') return stale()
          const grant = await authorizeServiceCatalog(
            access,
            caller,
            { method: 'plugins/enabled/set', params },
            options,
          )
          if (!grant.ok) return grant
          return plugins.set(grant.value, params, options.signal)
        },
        async pluginReceipt(caller, params, options) {
          if (caller.type !== 'connection') return stale()
          const grant = await authorizeServiceCatalog(
            access,
            caller,
            { method: 'plugins/mutation/read', params },
            options,
          )
          if (!grant.ok) return grant
          return plugins.receipt(grant.value, params)
        },
      }),
    ...(mcp && {
      async listMcp(caller, params, options) {
        if (caller.type !== 'connection') return stale()
        const scope = await authorizeServiceCatalog(
          access,
          caller,
          { method: 'mcp/list', params },
          options,
        )
        if (!scope.ok) return scope
        return deliver(mcp.list(scope.value))
      },
      async discoverMcp(caller, params, options) {
        if (caller.type !== 'connection') return stale()
        const scope = await authorizeServiceCatalog(
          access,
          caller,
          { method: 'mcp/discover', params },
          options,
        )
        if (!scope.ok) return scope
        return deliver(mcp.discover(scope.value, params))
      },
    }),
    ...(skills && {
      async listSkills(caller, params, options) {
        if (caller.type !== 'connection') return stale()
        const scope = await authorizeServiceCatalog(
          access,
          caller,
          { method: 'skill/list', params },
          options,
        )
        if (!scope.ok) return scope
        return deliver(await skills.list(scope.value, params, options.signal))
      },
      async readSkill(caller, params, options) {
        if (caller.type !== 'connection') return stale()
        const scope = await authorizeServiceCatalog(
          access,
          caller,
          { method: 'skill/read', params },
          options,
        )
        if (!scope.ok) return scope
        return deliver(await skills.read(scope.value, params, options.signal))
      },
    }),
    async watch(caller, params, notify, _fail, options) {
      if (caller.type !== 'connection') return stale()
      const scope = await authorizeServiceCatalog(
        access,
        caller,
        { method: 'service/catalog/watch', params },
        options,
      )
      if (!scope.ok) return scope
      const listeners = owners
        .filter((owner) => owner.enabled())
        .map((owner) =>
          owner.watch(() => {
            if (!options.signal?.aborted)
              notify({
                status: owners.some((source) => source.enabled())
                  ? 'changed'
                  : 'unavailable',
              })
          }),
        )
      if (!listeners.length) return stale()
      return {
        ok: true,
        value: {
          async close() {
            for (const remove of listeners.splice(0)) remove()
          },
        },
      }
    },
  }
  return {
    // 没有可观察实例时也保留受管策略的明确拒绝，避免被当成旧版 Host。
    controls: owners.length || sources?.plugins === null ? controls : null,
    async start() {
      await Promise.all([skills?.start(), mcp?.start()])
    },
    stop() {
      for (const owner of owners) owner.stop()
    },
    async drain() {
      await Promise.all(owners.map((o) => o.drain()))
    },
  }
}
