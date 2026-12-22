import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import {
  authorizeAgentDiscoveryRefresh,
  authorizeAgentExpertConfigCandidates,
  authorizeAgentExpertConfigChange,
} from '@browseros/harness-core/access/caller-access'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import {
  type AgentExpertConfigCandidates,
  type AgentExpertConfigChangeParams,
  AgentExpertConfigChangeParamsSchema,
  type AgentExpertConfigChangeReceipt,
  type AgentExpertConfigChangeResult,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import {
  type DirectoryHost,
  type GuardedExpertRead,
  guardExpertRead,
} from './native-agent-list'
import {
  bindRegistrationAccess,
  type RegistrationAccess,
} from './native-expert-unregistration'

export const configCandidatesAuthorization = Object.freeze({
  scopeId: 'native-expert-config-candidates',
  policyRevision: 'native-product-v1',
})
export const configChangeReadAuthorization = Object.freeze({
  scopeId: 'native-expert-config-change-read',
  policyRevision: 'native-product-v1',
})
export const configChangeWriteAuthorization = Object.freeze({
  scopeId: 'native-expert-config-change-write',
  policyRevision: 'native-product-v1',
})

type ListAccess = RegistrationAccess & { candidates: ExpertAccess }
type ReadAccess = ListAccess & { receipt: ExpertAccess }
export interface NativeExpertConfigChange {
  candidates(access: ListAccess): GuardedExpertRead<AgentExpertConfigCandidates>
  read(
    access: ReadAccess,
    target: AgentExpertConfigChangeParams,
  ): GuardedExpertRead<AgentExpertConfigChangeResult>
  change(
    access: ReadAccess & { write: ExpertAccess; refresh: ExpertAccess },
    target: AgentExpertConfigChangeParams,
  ): Promise<RuntimeResult<AgentExpertConfigChangeReceipt>>
}

/** 换版和远端发现分别授权。核对旧请求时不要求持有写入权，也不触发网络请求。 */
export function createNativeExpertConfigChange(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  product: NativeExpertConfigChange,
): NonNullable<NonNullable<HarnessAppPeer['expertRegistration']>['config']> {
  const registration = bindRegistrationAccess(host, principal)
  const policy = host.core.callerAccess
  const authorize = async (
    ...args: Parameters<typeof registration>
  ): Promise<RuntimeResult<ListAccess>> => {
    const access = await registration(...args)
    if (!access.ok) return access
    const candidates = await authorizeAgentExpertConfigCandidates(
      policy,
      ...args,
    )
    if (!candidates.ok) return candidates
    return {
      ok: true,
      value: { ...access.value, candidates: candidates.value },
    }
  }
  const authorizeRead = async (
    caller: Parameters<typeof registration>[0],
    target: AgentExpertConfigChangeParams,
    options: Parameters<typeof registration>[2],
  ): Promise<RuntimeResult<ReadAccess>> => {
    const access = await authorize(caller, {}, options)
    if (!access.ok) return access
    const read = await authorizeAgentExpertConfigChange(
      policy,
      caller,
      'agent/expert/config/change/read',
      target,
      options,
    )
    if (!read.ok) return read
    return { ok: true, value: { ...access.value, receipt: read.value } }
  }
  return {
    async candidates(caller, params, options) {
      const access = await authorize(caller, params, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return guardExpertRead(product.candidates(access.value), options.signal)
    },
    async read(caller, params, options) {
      const target = AgentExpertConfigChangeParamsSchema.parse(params)
      const access = await authorizeRead(caller, target, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return guardExpertRead(product.read(access.value, target), options.signal)
    },
    async change(caller, params, options) {
      const target = AgentExpertConfigChangeParamsSchema.parse(params)
      const read = await authorizeRead(caller, target, options)
      if (!read.ok) return read
      const write = await authorizeAgentExpertConfigChange(
        policy,
        caller,
        'agent/expert/config/change',
        target,
        options,
      )
      if (!write.ok) return write
      const refresh = await authorizeAgentDiscoveryRefresh(
        policy,
        caller,
        { afterDiscoveryId: target.afterDiscoveryId },
        options,
      )
      if (!refresh.ok) return refresh
      options.signal?.throwIfAborted()
      return product.change(
        { ...read.value, write: write.value, refresh: refresh.value },
        target,
      )
    },
  }
}
