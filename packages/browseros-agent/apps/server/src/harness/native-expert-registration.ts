import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import {
  authorizeAgentDiscoveryRefresh,
  authorizeAgentExpertCandidates,
  authorizeAgentExpertRegistration,
} from '@browseros/harness-core/access/caller-access'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import {
  type AgentExpertCandidates,
  type AgentExpertRegistrationParams,
  AgentExpertRegistrationParamsSchema,
  type AgentExpertRegistrationReceipt,
  type AgentExpertRegistrationResult,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import {
  bindDirectoryAccess,
  type DirectoryHost,
  type GuardedExpertRead,
  guardExpertRead,
} from './native-agent-list'
import {
  createNativeExpertConfigChange,
  type NativeExpertConfigChange,
} from './native-expert-config-change'
import {
  createNativeExpertUnregistration,
  type NativeExpertUnregistration,
} from './native-expert-unregistration'

const authorization = (scopeId: string) =>
  Object.freeze({ scopeId, policyRevision: 'native-product-v1' })
export const candidateAuthorization = authorization('native-expert-candidates')
export const registrationReadAuthorization = authorization(
  'native-expert-registration-read',
)
export const registrationWriteAuthorization = authorization(
  'native-expert-registration-write',
)

type CandidateAccess = { directory: ExpertAccess; candidates: ExpertAccess }
type ReadAccess = CandidateAccess & { receipt: ExpertAccess }
export interface NativeExpertRegistration {
  readonly config?: NativeExpertConfigChange
  readonly removal?: NativeExpertUnregistration
  candidates(access: CandidateAccess): GuardedExpertRead<AgentExpertCandidates>
  read(
    access: ReadAccess,
    target: AgentExpertRegistrationParams,
  ): GuardedExpertRead<AgentExpertRegistrationResult>
  register(
    access: ReadAccess & { write: ExpertAccess; refresh: ExpertAccess },
    target: AgentExpertRegistrationParams,
  ): Promise<RuntimeResult<AgentExpertRegistrationReceipt>>
}

/** 读候选、核对回执、发起注册分别授权。注册还必须持有远端发现许可。 */
export function createNativeExpertRegistration(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  product: NativeExpertRegistration,
): NonNullable<HarnessAppPeer['expertRegistration']> {
  const directory = bindDirectoryAccess(host, principal)
  const policy = host.core.callerAccess
  const authorize = async (
    ...args: Parameters<typeof directory>
  ): Promise<RuntimeResult<CandidateAccess>> => {
    const list = await directory(...args)
    if (!list.ok) return list
    const candidates = await authorizeAgentExpertCandidates(policy, ...args)
    if (!candidates.ok) return candidates
    return {
      ok: true,
      value: { directory: list.value, candidates: candidates.value },
    }
  }
  const authorizeRead = async (
    caller: Parameters<typeof directory>[0],
    target: AgentExpertRegistrationParams,
    options: Parameters<typeof directory>[2],
  ): Promise<RuntimeResult<ReadAccess>> => {
    const access = await authorize(caller, {}, options)
    if (!access.ok) return access
    const read = await authorizeAgentExpertRegistration(
      policy,
      caller,
      'agent/expert/registration/read',
      target,
      options,
    )
    if (!read.ok) return read
    return { ok: true, value: { ...access.value, receipt: read.value } }
  }
  return {
    ...(product.config && {
      config: createNativeExpertConfigChange(host, principal, product.config),
    }),
    ...(product.removal && {
      removal: createNativeExpertUnregistration(
        host,
        principal,
        product.removal,
      ),
    }),
    async candidates(caller, params, options) {
      const access = await authorize(caller, params, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return guardExpertRead(product.candidates(access.value), options.signal)
    },
    async read(caller, params, options) {
      const target = AgentExpertRegistrationParamsSchema.parse(params)
      const access = await authorizeRead(caller, target, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return guardExpertRead(product.read(access.value, target), options.signal)
    },
    async register(caller, params, options) {
      const target = AgentExpertRegistrationParamsSchema.parse(params)
      const read = await authorizeRead(caller, target, options)
      if (!read.ok) return read
      const write = await authorizeAgentExpertRegistration(
        policy,
        caller,
        'agent/expert/register',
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
      return product.register(
        { ...read.value, write: write.value, refresh: refresh.value },
        target,
      )
    },
  }
}
