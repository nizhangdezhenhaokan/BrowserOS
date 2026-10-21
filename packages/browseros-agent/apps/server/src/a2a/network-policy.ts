import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { abortable } from './abort'
import { A2AClientError, A2AConfigurationError } from './errors'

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
    throw new A2AConfigurationError(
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
    throw new A2AConfigurationError(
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
  const family = isIP(address)
  const prefix = Number(prefixText)
  if (
    !family ||
    !/^\d+$/.test(prefixText ?? '') ||
    prefix < 0 ||
    prefix > (family === 4 ? 32 : 128)
  ) {
    throw new A2AConfigurationError(
      'Invalid CIDR in A2A private network allowlist',
    )
  }
  list.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6')
}

function hostnameOf(url: URL) {
  return url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '')
}

/** Bun fetch is pinned to an approved IP, while HTTP Host and TLS SNI retain the original hostname. */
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
          throw new A2AConfigurationError(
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
      : await abortable(this.resolve(hostname), signal)
    if (!addresses.length)
      throw new A2AClientError(
        'A2A_DNS_ERROR',
        'No addresses found for the A2A host',
      )
    const localName =
      /(^localhost$|\.localhost$|\.local$|\.internal$|\.lan$)/.test(hostname)
    for (const result of addresses) {
      const family = isIP(result.address)
      if (!family || family !== result.family)
        throw new A2AClientError('A2A_DNS_ERROR', 'Invalid A2A DNS result')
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
        throw new A2AClientError(
          'A2A_PRIVATE_NETWORK_BLOCKED',
          'A2A private destination is not on the server allowlist',
          403,
        )
      }
    }
    return { hostname, ...addresses[0] }
  }

  async fetch(
    fetchImpl: typeof fetch,
    input: RequestInfo | URL,
    init: RequestInit,
    signal: AbortSignal,
  ) {
    const url = httpUrl(input instanceof Request ? input.url : String(input))
    const destination = await this.authorize(url, signal)
    const pinned = new URL(url)
    pinned.hostname =
      destination.family === 6
        ? `[${destination.address}]`
        : destination.address
    const headers = new Headers(init.headers)
    headers.set('Host', url.host)
    return fetchImpl(pinned, {
      ...init,
      headers,
      signal,
      redirect: 'error',
      proxy: '',
      tls: { serverName: destination.hostname, rejectUnauthorized: true },
    })
  }
}
