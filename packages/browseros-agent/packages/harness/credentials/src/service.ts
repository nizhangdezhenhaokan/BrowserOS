import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import {
  type CredentialAudience,
  type CredentialRef,
  type CredentialResolution,
  type CredentialSource,
  credentialRef,
} from './api'

interface Grant {
  readonly reference: CredentialRef
  readonly revision: string
}

function audienceKey({
  principal,
  authorization,
  model,
  purpose,
}: CredentialAudience) {
  const parts = [
    principal.profileId,
    principal.subjectId,
    authorization.scopeId,
    authorization.policyRevision,
    model.providerId,
    model.providerRevision,
    model.modelId,
    purpose,
  ]
  if (parts.some((part) => typeof part !== 'string' || !part.trim()))
    throw new Error('凭据授权范围无效')
  return JSON.stringify(parts)
}

/** 每个 Host 持有一份授权表，授权句柄只能撤销其登记。 */
export function createCredentialResolver(
  hostEpoch: string,
  source: CredentialSource,
) {
  const grants = new Map<string, Grant>()
  return Object.freeze({
    grant(audience: CredentialAudience, reference: CredentialRef) {
      const key = audienceKey(audience)
      if (grants.has(key)) throw new Error('凭据授权范围已登记')
      const grant = {
        reference: credentialRef(reference),
        revision: crypto.randomUUID(),
      }
      grants.set(key, grant)
      return Object.freeze({
        revoke() {
          if (grants.get(key) === grant) grants.delete(key)
        },
      })
    },
    async resolve(
      context: Pick<
        TurnExecutionContext,
        'hostEpoch' | 'principal' | 'authorization' | 'signal'
      >,
      model: CredentialAudience['model'],
      purpose: string,
      signal: AbortSignal,
    ): Promise<CredentialResolution | null> {
      if (
        context.hostEpoch !== hostEpoch ||
        signal.aborted ||
        context.signal.aborted
      )
        return null
      try {
        const { principal, authorization } = context
        const key = audienceKey({ principal, authorization, model, purpose })
        const grant = grants.get(key)
        if (!grant) return null
        const active = AbortSignal.any([signal, context.signal])
        const isCurrent = () => !active.aborted && grants.get(key) === grant
        const material = await source(grant.reference, active)
        if (!isCurrent() || !material) return null
        const { key: secret, revision } = material
        if (
          typeof secret !== 'string' ||
          !secret ||
          typeof revision !== 'string' ||
          !revision
        )
          return null
        return Object.freeze({
          key: secret,
          revision: JSON.stringify([grant.revision, revision]),
          isCurrent,
        })
      } catch {
        // 来源错误可能含待解析的值，只按凭据不可用处理。
        return null
      }
    },
  })
}
