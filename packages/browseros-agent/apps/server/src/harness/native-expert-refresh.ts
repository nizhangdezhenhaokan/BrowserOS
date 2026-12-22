import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import { authorizeAgentDiscoveryRefresh } from '@browseros/harness-core/access/caller-access'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import {
  type AgentDiscoveryChanged,
  type AgentDiscoveryReceipt,
  AgentDiscoveryRefreshParamsSchema,
  type AgentDiscoveryState,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindDirectoryAccess, type DirectoryHost } from './native-agent-list'

/** 只授予请求本代可信配置的下一批发现。实际发布与凭据仍由原 Host 持有。 */
export const refreshAuthorization = Object.freeze({
  scopeId: 'native-expert-refresh',
  policyRevision: 'native-product-v1',
})

type Observation = {
  data: AgentDiscoveryState
  unsubscribe?: () => void
} | null

export interface NativeExpertRefresh {
  observeBatch(
    access: ExpertAccess,
    changed: (hint: AgentDiscoveryChanged) => void,
  ): Observation | Promise<Observation>
  refresh(
    access: { read: ExpertAccess; write: ExpertAccess },
    afterDiscoveryId: string,
  ): RuntimeResult<AgentDiscoveryReceipt>
}

export const refreshDenied = {
  ok: false,
  error: {
    message: '专家重新发现不可用',
    data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
  },
} as const

/** 两项控制只安装在签名连接。观察沿用查询授权，显式操作额外核验写许可。 */
export function createNativeExpertRefresh(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  discovery: NativeExpertRefresh,
): Required<Pick<HarnessAppPeer, 'watchDiscovery' | 'refreshAgents'>> {
  const authorize = bindDirectoryAccess(host, principal)
  return {
    async watchDiscovery(caller, params, changed, options) {
      const access = await authorize(caller, params, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      const value = await discovery.observeBatch(access.value, changed)
      if (options.signal?.aborted) {
        value?.unsubscribe?.()
        options.signal.throwIfAborted()
      }
      return value ? { ok: true, value } : refreshDenied
    },
    async refreshAgents(caller, params, options) {
      const target = AgentDiscoveryRefreshParamsSchema.parse(params)
      const read = await authorize(caller, {}, options)
      if (!read.ok) return read
      const access = await authorizeAgentDiscoveryRefresh(
        host.core.callerAccess,
        caller,
        target,
        options,
      )
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return discovery.refresh(
        { read: read.value, write: access.value },
        target.afterDiscoveryId,
      )
    },
  }
}
