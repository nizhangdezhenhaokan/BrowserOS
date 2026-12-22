import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import { authorizeAgentExpertSkills } from '@browseros/harness-core/access/caller-access'
import { AgentExpertSkillsParamsSchema } from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindDirectoryAccess, type DirectoryHost } from './native-agent-list'

/** 目录与目标版本均获准且属于同一策略时才能读取。不可见和已换版统一处理。 */
export function createNativeExpertSkills(
  host: DirectoryHost,
  principal: NativeProfileBinding,
): NonNullable<HarnessAppPeer['readExpertSkills']> {
  const authorize = bindDirectoryAccess(host, principal)
  return async (caller, params, options) => {
    const target = AgentExpertSkillsParamsSchema.parse(params)
    const directory = await authorize(caller, {}, options)
    if (!directory.ok) return directory
    const read = await authorizeAgentExpertSkills(
      host.core.callerAccess,
      caller,
      target,
      options,
    )
    if (!read.ok) return read
    const { authorization } = directory.value
    options.signal?.throwIfAborted()
    const result =
      read.value.authorization.scopeId === authorization.scopeId &&
      read.value.authorization.policyRevision ===
        authorization.policyRevision &&
      host.experts?.readSkills(read.value, target)
    if (!result)
      return {
        ok: false,
        error: {
          message: '原专家已不可用，请刷新目录',
          data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
        },
      }
    return {
      ok: true,
      value: {
        data: result.data,
        canDeliver: () => !options.signal?.aborted && result.canDeliver(),
      },
    }
  }
}
