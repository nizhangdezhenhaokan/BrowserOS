import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
export class A2ANetworkError extends Error {
  constructor(
    message: string,
    readonly code = 'A2A_CONFIGURATION_ERROR',
    readonly status: 400 | 403 | 502 = 400,
  ) {
    super(message)
  }
}

export interface A2ANetworkOptions {
  /** Trusted server configuration, never taken from remote request JSON. Exact hosts/IPs or CIDRs. */
  allowedPrivateHosts?: string[]
  lookup?: (hostname: string) => Promise<{ address: string; family: number }[]>
}

export function httpUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new A2ANetworkError(
      'A2A requires an absolute HTTP(S) URL',
      'A2A_INVALID_URL',
    )
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new A2ANetworkError(
      'A2A requires HTTP(S) URLs without embedded credentials or fragments',
      'A2A_INVALID_URL',
    )
  }
  return url
}

const restricted = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
])
  addCidr(restricted, cidr)
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

function addCidr(list: BlockList, cidr: string) {
  const [address, prefixText] = cidr.split('/')
  const family = address ? isIP(address) : 0
  const prefix = Number(prefixText)
  if (
    !address ||
    !family ||
    !/^\d+$/.test(prefixText ?? '') ||
    prefix < 0 ||
    prefix > (family === 4 ? 32 : 128)
  ) {
    throw new A2ANetworkError('Invalid CIDR in A2A private network allowlist')
  }
  list.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6')
}

function hostnameOf(url: URL) {
  return url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '')
}

/** 提取旧 A2A 的全量 DNS 校验。新 Host 等待原 DNS，旧入口可提前结束等待。 */
export class A2ANetworkPolicy {
  private readonly hosts = new Set<string>()
  private readonly addresses = new BlockList()
  private readonly resolve: NonNullable<A2ANetworkOptions['lookup']>

  constructor(options: A2ANetworkOptions = {}) {
    this.resolve =
      options.lookup ??
      ((hostname) => lookup(hostname, { all: true, verbatim: true }))
    for (const entry of options.allowedPrivateHosts ?? []) {
      if (entry.includes('/')) addCidr(this.addresses, entry)
      else {
        const host = entry
          .toLowerCase()
          .replace(/^\[|\]$/g, '')
          .replace(/\.$/, '')
        if (
          !host ||
          /[\s@*?#]/.test(host) ||
          (!isIP(host) && !/^[a-z0-9.-]+$/.test(host))
        ) {
          throw new A2ANetworkError(
            'Private network allowlist entries must be exact hosts, IPs or CIDRs',
          )
        }
        if (isIP(host))
          this.addresses.addAddress(host, isIP(host) === 4 ? 'ipv4' : 'ipv6')
        else this.hosts.add(host)
      }
    }
  }

  async authorize(url: URL, signal: AbortSignal) {
    signal.throwIfAborted()
    const hostname = hostnameOf(url)
    const literalFamily = isIP(hostname)
    const addresses = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await this.resolve(hostname)
    signal.throwIfAborted()
    const [first] = addresses
    if (!first)
      throw new A2ANetworkError(
        'No addresses found for the A2A host',
        'A2A_DNS_ERROR',
        502,
      )
    const localName =
      /(^localhost$|\.localhost$|\.local$|\.internal$|\.lan$)/.test(hostname)
    for (const result of addresses) {
      const family = isIP(result.address)
      if (!family || family !== result.family)
        throw new A2ANetworkError(
          'Invalid A2A DNS result',
          'A2A_DNS_ERROR',
          502,
        )
      const kind = family === 4 ? 'ipv4' : 'ipv6'
      // BlockList also matches IPv4-mapped IPv6 against IPv4 entries.
      const privateAddress =
        restricted.check(result.address, kind) ||
        (family === 6 && !globalV6.check(result.address, 'ipv6'))
      if (
        (localName || privateAddress) &&
        !this.hosts.has(hostname) &&
        !this.addresses.check(result.address, kind)
      ) {
        throw new A2ANetworkError(
          'A2A private destination is not on the server allowlist',
          'A2A_PRIVATE_NETWORK_BLOCKED',
          403,
        )
      }
    }
    return { hostname, ...first }
  }
}

/** 仅使用已核验的 IP。调用者在同一发包段检查本次授权。 */
export function fetchPinnedA2A(
  fetchImpl: typeof fetch,
  url: URL,
  destination: Awaited<ReturnType<A2ANetworkPolicy['authorize']>>,
  init: RequestInit,
  signal: AbortSignal,
  onDispatched?: () => void,
) {
  signal.throwIfAborted()
  const pinned = new URL(url)
  pinned.hostname =
    destination.family === 6 ? `[${destination.address}]` : destination.address
  const headers = new Headers(init.headers)
  headers.set('Host', url.host)
  try {
    return fetchImpl(pinned, {
      ...init,
      headers,
      signal,
      redirect: 'error',
      proxy: '',
      tls: { serverName: destination.hostname, rejectUnauthorized: true },
    })
  } finally {
    onDispatched?.()
  }
}
