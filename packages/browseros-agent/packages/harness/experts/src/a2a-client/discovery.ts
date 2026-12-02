import { catalogDescription, freezeData } from '@browseros/harness-context/data'
import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import { AgentCardError, readCardBytes, V1Schema } from './agent-card'
import {
  type A2ANetworkPolicy,
  fetchPinnedA2A,
  httpUrl,
} from './network-policy'

export interface ExpertAccess {
  readonly principal: ExecutionPrincipal
  readonly authorization: Pick<
    ExecutionAuthorization,
    'scopeId' | 'policyRevision'
  >
}

export interface ExpertConfig {
  readonly expertId: string
  readonly configRevision: string
  readonly cardUrl: string
  readonly endpoints: readonly string[]
  readonly authentication: 'none' | 'bearer'
}

interface DiscoveryCredential {
  readonly isCurrent: () => boolean
  readonly resolve: (signal: AbortSignal) => Promise<{
    readonly key: string
    readonly isCurrent: () => boolean
  } | null>
}

export interface ExpertDiscoveryOptions {
  readonly network: Pick<A2ANetworkPolicy, 'authorize'>
  readonly fetch: typeof fetch
  readonly isAllowed: (access: ExpertAccess, config: ExpertConfig) => boolean
  readonly credential?: (
    access: ExpertAccess,
    config: ExpertConfig,
  ) => DiscoveryCredential | undefined
  readonly allowLoopbackHttp?: boolean
}

function endpoint(value: string, allowLoopbackHttp?: boolean) {
  const url = httpUrl(value)
  if (
    url.search ||
    (url.protocol !== 'https:' &&
      !(allowLoopbackHttp && url.hostname === '127.0.0.1'))
  )
    throw new AgentCardError('专家地址需要批准的 HTTPS 端点')
  return url
}

/** 只投影已验证、受限的可见字段。路由字段仍是内部候选。 */
function projectCard(
  bytes: Uint8Array,
  allowed: ReadonlySet<string>,
  allowLoopbackHttp?: boolean,
) {
  const parsed = V1Schema.safeParse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  )
  if (!parsed.success) throw new AgentCardError('Agent Card 无效')
  const card = parsed.data
  if (
    card.skills.length > 8 ||
    card.supportedInterfaces.length > 16 ||
    card.version.length > 128 ||
    card.capabilities.extensions?.some(({ required }) => required)
  )
    throw new AgentCardError('Agent Card 超出受支持的范围')
  const declared = card.supportedInterfaces.find(
    (item) =>
      item.protocolVersion === '1.0' &&
      ['JSONRPC', 'HTTP+JSON'].includes(item.protocolBinding.toUpperCase()) &&
      allowed.has(new URL(item.url).href),
  )
  if (!declared || (declared.tenant?.length ?? 0) > 128)
    throw new AgentCardError('Agent Card 没有已批准的协议接口')
  const route = endpoint(declared.url, allowLoopbackHttp)
  const protocol = {
    binding: declared.protocolBinding.toUpperCase(),
    version: declared.protocolVersion,
  }
  const ids = new Set<string>()
  const skills = card.skills.map((item) => {
    if (ids.has(item.id) || item.id.length > 64 || item.tags.length > 8)
      throw new AgentCardError('Agent Card 技能身份或容量无效')
    ids.add(item.id)
    return {
      id: item.id,
      name: catalogDescription(item.name, 80),
      description: catalogDescription(item.description, 160),
      tags: item.tags.map((tag) => catalogDescription(tag, 32)),
    }
  })
  return {
    route,
    protocol,
    tenant: declared.tenant,
    // Card 与接口的有效变化更新本地专家版本，版本判断不采用对端自报版本。
    fingerprint: JSON.stringify(
      [
        card.name,
        card.description,
        card.version,
        card.capabilities,
        card.defaultInputModes,
        card.defaultOutputModes,
        card.skills,
        declared,
        route.href,
        protocol,
        card.securitySchemes,
      ],
      (_key, value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          return value
        const record = value as Record<string, unknown>
        return Object.fromEntries(
          Object.keys(record)
            .sort()
            .map((key) => [key, record[key]]),
        )
      },
    ),
    summary: freezeData({
      name: catalogDescription(card.name, 80),
      description: catalogDescription(card.description, 160),
      skills,
      streaming: card.capabilities.streaming ?? false,
      protocol,
    }),
  }
}

/** 先完成 DNS 校验，再读取凭据，最后在同一同步边界核对并发包。 */
export async function discoverExpert(
  options: ExpertDiscoveryOptions,
  access: ExpertAccess,
  config: ExpertConfig,
  signal: AbortSignal,
) {
  const cardUrl = endpoint(config.cardUrl, options.allowLoopbackHttp)
  const allowed = new Set(
    config.endpoints.map(
      (url) => endpoint(url, options.allowLoopbackHttp).href,
    ),
  )
  const credential =
    config.authentication === 'bearer'
      ? options.credential?.(access, config)
      : undefined
  if (config.authentication === 'bearer' && !credential)
    throw new AgentCardError('缺少专家发现凭据授权')
  const assertCurrent = () => {
    signal.throwIfAborted()
    if (
      options.isAllowed(access, config) !== true ||
      credential?.isCurrent() === false
    )
      throw new AgentCardError('专家发现授权已失效')
  }
  assertCurrent()
  const destination = await options.network.authorize(cardUrl, signal)
  assertCurrent()
  const material = await credential?.resolve(signal)
  assertCurrent()
  if (credential && !material?.isCurrent())
    throw new AgentCardError('专家发现凭据已失效')
  const headers = new Headers({
    accept: 'application/json',
    'A2A-Version': '1.0',
  })
  if (material) headers.set('authorization', `Bearer ${material.key}`)
  const response = await fetchPinnedA2A(
    options.fetch,
    cardUrl,
    destination,
    {
      method: 'GET',
      credentials: 'omit',
      headers,
    },
    signal,
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new AgentCardError('专家发现 HTTP 交换失败')
  }
  const bytes = await readCardBytes(response, 256 * 1024, signal)
  assertCurrent()
  const card = projectCard(bytes, allowed, options.allowLoopbackHttp)
  await options.network.authorize(card.route, signal)
  assertCurrent()
  return {
    fingerprint: card.fingerprint,
    summary: card.summary,
    assertCurrent,
    taskRoute:
      card.protocol.binding === 'JSONRPC'
        ? Object.freeze({
            configRevision: config.configRevision,
            authentication: config.authentication,
            endpoint: card.route.href,
            ...(card.tenant ? { tenant: card.tenant } : {}),
          })
        : undefined,
  }
}
