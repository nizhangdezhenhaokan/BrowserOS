import type { McpDirectoryOptions } from '@browseros/harness-boot/factories/mcp-directory'
import { credentialRef } from '@browseros/harness-credentials/api'
import { createLaunchEnvCredentialSource } from '@browseros/harness-credentials/launch-env'
import {
  A2ANetworkPolicy,
  fetchPinnedA2A,
} from '@browseros/harness-experts/a2a-client/network-policy'
import {
  MAX_TURN_MCP_TOOLS,
  MCP_SERVICE_LIMIT,
  McpIdentitySchema,
  McpLabelSchema,
} from '@browseros/harness-protocol/app/mcp'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
} from '@browseros/harness-protocol/native/profile-binding'
import { z } from 'zod'
import { nativeHttpsEndpoint } from './native-product-endpoint'
import { readProfileManifest } from './native-product-manifest'

const server = McpIdentitySchema.extend({
  name: McpLabelSchema,
  url: nativeHttpsEndpoint,
  allowPrivateEndpoint: z.boolean().default(false),
  canDiscover: z.boolean().default(false),
  credentialRef: z
    .string()
    .max(120)
    .regex(/^HARNESS_NATIVE_MCP_KEY_[A-Z0-9_]+$/u)
    .transform(credentialRef),
  readOnlyTools: z
    .array(
      z
        .string()
        .min(1)
        .max(120)
        .regex(/^[A-Za-z0-9_.-]+$/u),
    )
    .min(1)
    .max(MAX_TURN_MCP_TOOLS),
}).refine((s) => new Set(s.readOnlyTools).size === s.readOnlyTools.length)
const manifest = NativeProfileBindingSchema.extend({
  servers: z.array(server).min(1).max(MCP_SERVICE_LIMIT),
}).refine(
  ({ servers }) =>
    new Set(servers.map((s) => s.serverId)).size === servers.length &&
    new Set(servers.map((s) => s.url)).size === servers.length,
)

/** 可信 Profile 的出站服务。建立目录时不发网络请求；只允许原端点、原凭据用途和已核验的 IP。 */
export async function readNativeProductMcp(
  environment: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
  fetchImpl: typeof fetch = fetch,
): Promise<McpDirectoryOptions | undefined> {
  try {
    const source = await readProfileManifest(
      environment.HARNESS_NATIVE_MCP_CONFIG,
      principal,
      (input) => manifest.parse(input),
    )
    if (!source) return
    const { servers } = source.config
    const credentialSource = createLaunchEnvCredentialSource(
      servers.map((s) => s.credentialRef),
      environment,
    )
    const destinations = new Map<string, A2ANetworkPolicy>()
    for (const entry of servers) {
      const material = await credentialSource(
        entry.credentialRef,
        new AbortController().signal,
      )
      if (
        !material ||
        material.key.length > 4096 ||
        !/^[A-Za-z0-9._~+/-]+=*$/u.test(material.key)
      )
        throw new Error('MCP 凭据无效')
      const { hostname } = new URL(entry.url)
      destinations.set(
        entry.url,
        new A2ANetworkPolicy({
          allowedPrivateHosts: entry.allowPrivateEndpoint ? [hostname] : [],
        }),
      )
    }
    return {
      principal,
      servers,
      credentialSource,
      valid: source.valid,
      onRevoke: source.onRevoke,
      async fetch(url, init) {
        const network = destinations.get(url.href)
        const signal = init.signal
        if (!network || !signal || !source.valid())
          throw new Error('MCP 目标未获授权')
        const address = await network.authorize(url, signal)
        if (!source.valid()) throw new Error('MCP 授权已变化')
        return fetchPinnedA2A(fetchImpl, url, address, init, signal)
      },
    }
  } catch {
    throw new Error('原生 MCP 配置不可用')
  }
}
