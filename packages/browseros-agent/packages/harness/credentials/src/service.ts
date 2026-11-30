import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import {
  type CredentialAudience,
  type CredentialRef,
  type CredentialResolution,
  type CredentialSource,
  credentialRef,
  MCP_CREDENTIAL_PURPOSE,
  type McpCredentialAudience,
} from './api'

interface Grant {
  readonly reference: CredentialRef
  readonly revision: string
}

type Audience = CredentialAudience | McpCredentialAudience
type Target =
  | Pick<CredentialAudience, 'model' | 'purpose'>
  | Pick<McpCredentialAudience, 'server' | 'purpose'>
type Context = Pick<
  TurnExecutionContext,
  'hostEpoch' | 'principal' | 'signal'
> & {
  readonly authorization: CredentialAudience['authorization']
}

function audienceKey(audience: Audience) {
  const { principal, authorization, purpose } = audience
  const target =
    'server' in audience
      ? ['mcp', audience.server.serverId, audience.server.serverRevision]
      : [
          'model',
          audience.model.providerId,
          audience.model.providerRevision,
          audience.model.modelId,
        ]
  if ('server' in audience && purpose !== MCP_CREDENTIAL_PURPOSE)
    throw new Error('MCP 凭据用途无效')
  const parts = [
    principal.profileId,
    principal.subjectId,
    authorization.scopeId,
    authorization.policyRevision,
    ...target,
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
  async function resolveAudience(
    context: Context,
    target: Target,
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
      const key = audienceKey({ principal, authorization, ...target })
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
  }
  return Object.freeze({
    grant(audience: Audience, reference: CredentialRef) {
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
    resolve(
      context: Context,
      model: CredentialAudience['model'],
      purpose: string,
      signal: AbortSignal,
    ) {
      return resolveAudience(context, { model, purpose }, signal)
    },
    resolveMcp(
      context: Context,
      server: McpCredentialAudience['server'],
      signal: AbortSignal,
    ) {
      return resolveAudience(
        context,
        { server, purpose: MCP_CREDENTIAL_PURPOSE },
        signal,
      )
    },
    /** 可见目录只借用原 MCP 授予的有效性，不保留秘密或请求信号。 */
    captureMcpGrant(audience: McpCredentialAudience) {
      const key = audienceKey(audience)
      const grant = grants.get(key)
      return grant ? () => grants.get(key) === grant : undefined
    },
  })
}
