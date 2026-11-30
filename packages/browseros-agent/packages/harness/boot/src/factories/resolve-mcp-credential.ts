import {
  MCP_CREDENTIAL_PURPOSE,
  type McpCredentialAudience,
} from '@browseros/harness-credentials/api'
import type { createCredentialResolver } from '@browseros/harness-credentials/service'

/** 连接归属于原 MCP 授予。临时凭据只在实际 HTTP 交换时解析。 */
export function captureMcpCredential(
  hostEpoch: string,
  credentials: Pick<
    ReturnType<typeof createCredentialResolver>,
    'captureMcpGrant' | 'resolveMcp'
  >,
  audience: Omit<McpCredentialAudience, 'purpose'>,
) {
  const isGranted = credentials.captureMcpGrant({
    ...audience,
    purpose: MCP_CREDENTIAL_PURPOSE,
  })
  if (!isGranted) return
  return {
    isGranted,
    authorize: (signal: AbortSignal) =>
      credentials.resolveMcp(
        { hostEpoch, ...audience, signal },
        audience.server,
        signal,
      ),
  }
}
