import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { A2ANetworkPolicy, httpUrl } from '../../src/a2a/network-policy'

const signal = () => AbortSignal.timeout(1000)

describe('A2A destination policy', () => {
  it('verifies the original TLS hostname after IP pinning on a real HTTPS connection', async () => {
    const directory = join(import.meta.dir, '../__fixtures__/a2a-tls')
    const certificate = await Bun.file(join(directory, 'test-cert.pem')).text()
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls: {
        cert: certificate,
        key: await Bun.file(join(directory, 'test-key.pem')).text(),
      },
      fetch: (request) => Response.json({ host: request.headers.get('Host') }),
    })
    try {
      const policy = new A2ANetworkPolicy({
        allowedPrivateHosts: ['expert.test', 'wrong.test'],
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      })
      const trustedFetch = (async (input, init) =>
        fetch(input, {
          ...init,
          tls: { ...init?.tls, ca: certificate },
        })) as typeof fetch
      const response = await policy.fetch(
        trustedFetch,
        `https://expert.test:${server.port}/`,
        {},
        signal(),
      )
      expect(await response.json()).toEqual({
        host: `expert.test:${server.port}`,
      })
      await expect(
        policy.fetch(
          trustedFetch,
          `https://wrong.test:${server.port}/`,
          {},
          signal(),
        ),
      ).rejects.toThrow()
    } finally {
      server.stop(true)
    }
  })

  it('rejects private, reserved, encoded and IPv4-mapped destinations by default', async () => {
    const policy = new A2ANetworkPolicy()
    for (const host of [
      '127.0.0.1',
      '2130706433',
      '0x7f000001',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '[::1]',
      '[fc00::1]',
      '[fe80::1]',
      '[::ffff:127.0.0.1]',
      '[64:ff9b::a00:1]',
    ]) {
      await expect(
        policy.authorize(httpUrl(`http://${host}/`), signal()),
      ).rejects.toMatchObject({ code: 'A2A_PRIVATE_NETWORK_BLOCKED' })
    }
  })

  it('accepts public IPv4 and IPv6 destinations without opening a socket', async () => {
    const policy = new A2ANetworkPolicy()
    expect(
      (await policy.authorize(httpUrl('https://8.8.8.8'), signal())).address,
    ).toBe('8.8.8.8')
    expect(
      (
        await policy.authorize(
          httpUrl('https://[2606:4700:4700::1111]'),
          signal(),
        )
      ).family,
    ).toBe(6)
  })

  it('requires every DNS answer to pass, including mixed public/private results', async () => {
    const policy = new A2ANetworkPolicy({
      lookup: async () => [
        { address: '8.8.8.8', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ],
    })
    await expect(
      policy.authorize(httpUrl('https://expert.example'), signal()),
    ).rejects.toMatchObject({ code: 'A2A_PRIVATE_NETWORK_BLOCKED' })
  })

  it('accepts exact trusted hostnames/IPs and CIDRs without treating suffixes as grants', async () => {
    const policy = new A2ANetworkPolicy({
      allowedPrivateHosts: [
        'expert.internal',
        '127.0.0.1',
        '10.20.0.0/16',
        'fd12::/32',
      ],
      lookup: async () => [{ address: '192.168.1.9', family: 4 }],
    })
    for (const url of [
      'http://expert.internal',
      'http://127.0.0.1',
      'http://10.20.1.2',
      'http://[fd12::1]',
    ]) {
      await expect(
        policy.authorize(httpUrl(url), signal()),
      ).resolves.toBeDefined()
    }
    for (const url of [
      'http://expert.internal.evil.example',
      'http://10.21.1.2',
      'http://[fd13::1]',
    ]) {
      await expect(
        policy.authorize(httpUrl(url), signal()),
      ).rejects.toMatchObject({ code: 'A2A_PRIVATE_NETWORK_BLOCKED' })
    }
  })

  it('pins the checked IP and preserves HTTP Host and TLS server name', async () => {
    let queries = 0
    let called = false
    const policy = new A2ANetworkPolicy({
      lookup: async () => {
        queries++
        return [{ address: queries === 1 ? '8.8.8.8' : '127.0.0.1', family: 4 }]
      },
    })
    const fetchImpl = (async (input, init) => {
      called = true
      expect(String(input)).toBe('https://8.8.8.8/api')
      expect(new Headers(init?.headers).get('Host')).toBe('expert.example')
      expect(init?.tls).toMatchObject({
        serverName: 'expert.example',
        rejectUnauthorized: true,
      })
      expect(init?.redirect).toBe('error')
      expect(init?.proxy).toBe('')
      return Response.json({})
    }) as typeof fetch
    await policy.fetch(fetchImpl, 'https://expert.example/api', {}, signal())
    expect(called).toBe(true)
    expect(queries).toBe(1)
    await expect(
      policy.fetch(fetchImpl, 'https://expert.example/api', {}, signal()),
    ).rejects.toMatchObject({ code: 'A2A_PRIVATE_NETWORK_BLOCKED' })
  })

  it('validates URLs and trusted allowlist entries', () => {
    for (const url of [
      'file:///tmp/card',
      'https://user:password@example.com',
      'https://example.com/#fragment',
    ]) {
      expect(() => httpUrl(url)).toThrow()
    }
    for (const entry of [
      '*',
      '*.internal',
      '10.0.0.0/99',
      'https://expert.internal',
      '',
    ]) {
      expect(
        () => new A2ANetworkPolicy({ allowedPrivateHosts: [entry] }),
      ).toThrow()
    }
  })
})
