import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import {
  authorizeAgentExpertRegistrations,
  authorizeAgentExpertSettings,
  authorizeAgentExpertUnregistration,
} from '@browseros/harness-core/access/caller-access'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import {
  type AgentExpertRegistrations,
  type AgentExpertUnregistrationParams,
  AgentExpertUnregistrationParamsSchema,
  type AgentExpertUnregistrationReceipt,
  type AgentExpertUnregistrationResult,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import {
  bindDirectoryAccess,
  type DirectoryHost,
  type GuardedExpertRead,
  guardExpertRead,
} from './native-agent-list'
import type { SettingsAccess } from './native-expert-settings'

export const registrationListAuthorization = Object.freeze({
  scopeId: 'native-expert-registration-list',
  policyRevision: 'native-product-v1',
})
export const unregistrationReadAuthorization = Object.freeze({
  scopeId: 'native-expert-unregistration-read',
  policyRevision: 'native-product-v1',
})
export const unregistrationWriteAuthorization = Object.freeze({
  scopeId: 'native-expert-unregistration-write',
  policyRevision: 'native-product-v1',
})

export type RegistrationAccess = SettingsAccess & {
  registrations: ExpertAccess
}
type ReadAccess = RegistrationAccess & { receipt: ExpertAccess }
export interface NativeExpertUnregistration {
  list(access: RegistrationAccess): GuardedExpertRead<AgentExpertRegistrations>
  read(
    access: ReadAccess,
    target: AgentExpertUnregistrationParams,
  ): GuardedExpertRead<AgentExpertUnregistrationResult>
  unregister(
    access: ReadAccess & { write: ExpertAccess },
    target: AgentExpertUnregistrationParams,
  ): Promise<RuntimeResult<AgentExpertUnregistrationReceipt>>
}

/** 操作原注册前，必须同时看得见目录、启停版本和此代注册。 */
export function bindRegistrationAccess(
  host: DirectoryHost,
  principal: NativeProfileBinding,
) {
  const directory = bindDirectoryAccess(host, principal)
  const policy = host.core.callerAccess
  return async (
    ...args: Parameters<typeof directory>
  ): Promise<RuntimeResult<RegistrationAccess>> => {
    const list = await directory(...args)
    if (!list.ok) return list
    const settings = await authorizeAgentExpertSettings(policy, ...args)
    if (!settings.ok) return settings
    const registrations = await authorizeAgentExpertRegistrations(
      policy,
      ...args,
    )
    if (!registrations.ok) return registrations
    return {
      ok: true,
      value: {
        directory: list.value,
        settings: settings.value,
        registrations: registrations.value,
      },
    }
  }
}

/** 原注册可见、回执可读、允许移除分别核权。移除不借用启停写权限，也不触发远端发现。 */
export function createNativeExpertUnregistration(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  product: NativeExpertUnregistration,
): NonNullable<NonNullable<HarnessAppPeer['expertRegistration']>['removal']> {
  const policy = host.core.callerAccess
  const authorize = bindRegistrationAccess(host, principal)
  const authorizeRead = async (
    caller: Parameters<typeof authorize>[0],
    target: AgentExpertUnregistrationParams,
    options: Parameters<typeof authorize>[2],
  ): Promise<RuntimeResult<ReadAccess>> => {
    const access = await authorize(caller, {}, options)
    if (!access.ok) return access
    const read = await authorizeAgentExpertUnregistration(
      policy,
      caller,
      'agent/expert/unregistration/read',
      target,
      options,
    )
    if (!read.ok) return read
    return { ok: true, value: { ...access.value, receipt: read.value } }
  }
  return {
    async list(caller, params, options) {
      const access = await authorize(caller, params, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return guardExpertRead(product.list(access.value), options.signal)
    },
    async read(caller, params, options) {
      const target = AgentExpertUnregistrationParamsSchema.parse(params)
      const access = await authorizeRead(caller, target, options)
      if (!access.ok) return access
      options.signal?.throwIfAborted()
      return guardExpertRead(product.read(access.value, target), options.signal)
    },
    async unregister(caller, params, options) {
      const target = AgentExpertUnregistrationParamsSchema.parse(params)
      const read = await authorizeRead(caller, target, options)
      if (!read.ok) return read
      const write = await authorizeAgentExpertUnregistration(
        policy,
        caller,
        'agent/expert/unregister',
        target,
        options,
      )
      if (!write.ok) return write
      options.signal?.throwIfAborted()
      return product.unregister({ ...read.value, write: write.value }, target)
    },
  }
}
