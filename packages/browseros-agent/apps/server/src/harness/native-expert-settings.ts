import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import {
  authorizeAgentDiscoveryRefresh,
  authorizeAgentExpertEnabled,
  authorizeAgentExpertSettings,
} from '@browseros/harness-core/access/caller-access'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import {
  type AgentExpertEnabledParams,
  AgentExpertEnabledParamsSchema,
  type AgentExpertEnabledReceipt,
  type AgentExpertSettings,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { bindDirectoryAccess, type DirectoryHost } from './native-agent-list'

export const settingsReadAuthorization = Object.freeze({
  scopeId: 'native-expert-settings-read',
  policyRevision: 'native-product-v1',
})
export const settingsWriteAuthorization = Object.freeze({
  scopeId: 'native-expert-settings-write',
  policyRevision: 'native-product-v1',
})

export interface SettingsAccess {
  directory: ExpertAccess
  settings: ExpertAccess
}
export interface NativeExpertSettings {
  read(access: SettingsAccess): Promise<
    RuntimeResult<{
      data: AgentExpertSettings
      canDeliver: () => boolean
    }>
  >
  set(
    access: SettingsAccess & { write: ExpertAccess; refresh?: ExpertAccess },
    target: AgentExpertEnabledParams,
  ): Promise<RuntimeResult<AgentExpertEnabledReceipt>>
}

/** 只安装在本代签名控制面。启用还要取得发起发现的独立许可。 */
export function createNativeExpertSettings(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  settings: NativeExpertSettings,
): Required<Pick<HarnessAppPeer, 'readExpertSettings' | 'setExpertEnabled'>> {
  const directory = bindDirectoryAccess(host, principal)
  const policy = host.core.callerAccess
  const authorize = async (
    ...args: Parameters<typeof directory>
  ): Promise<RuntimeResult<SettingsAccess>> => {
    const list = await directory(...args)
    if (!list.ok) return list
    const read = await authorizeAgentExpertSettings(policy, ...args)
    if (!read.ok) return read
    return { ok: true, value: { directory: list.value, settings: read.value } }
  }
  return {
    async readExpertSettings(caller, params, options) {
      const access = await authorize(caller, params, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      const result = await settings.read(access.value)
      if (!result.ok) return result
      const { data, canDeliver } = result.value
      return {
        ok: true,
        value: {
          data,
          canDeliver: () => !options.signal?.aborted && canDeliver(),
        },
      }
    },
    async setExpertEnabled(caller, params, options) {
      const target = AgentExpertEnabledParamsSchema.parse(params)
      const access = await authorize(caller, {}, options)
      if (!access.ok) return access
      const write = await authorizeAgentExpertEnabled(
        policy,
        caller,
        target,
        options,
      )
      if (!write.ok) return write
      const refresh = target.enabled
        ? await authorizeAgentDiscoveryRefresh(
            policy,
            caller,
            { afterDiscoveryId: target.afterDiscoveryId },
            options,
          )
        : undefined
      if (refresh && !refresh.ok) return refresh
      options.signal?.throwIfAborted()
      return settings.set(
        {
          ...access.value,
          write: write.value,
          ...(refresh && { refresh: refresh.value }),
        },
        target,
      )
    },
  }
}
