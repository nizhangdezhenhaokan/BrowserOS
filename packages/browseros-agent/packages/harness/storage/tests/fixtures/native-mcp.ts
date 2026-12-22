import assert from 'node:assert/strict'
import { unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { readNativeProductMcp } from '../../../../../apps/server/src/harness/native-product-mcp-config'
import { createMcpFixtureServer, remoteTool } from './outbound-mcp'

/** 复用项目测试 CA，仅本进程的指定抓取或隔离的子进程信任此回环证书。 */
export async function seedNativeMcp(
  path: string,
  principal: NativeProfileBinding,
) {
  const base = new URL(
    '../../../../../apps/server/tests/__fixtures__/a2a-tls/',
    import.meta.url,
  )
  const caPath = fileURLToPath(new URL('test-loopback-cert.pem', base))
  const ca = await Bun.file(caPath).text()
  const key = await Bun.file(new URL('test-key.pem', base)).text()
  const secret = `secret-mcp-inventory-${crypto.randomUUID()}`
  const remote = createMcpFixtureServer(
    secret,
    () => {
      throw new Error('目录禁止派发')
    },
    { cert: ca, key },
  )
  try {
    remote.enableWatch()
    const config = join(dirname(path), 'authorized-mcp.json')
    const route = {
      serverId: 'notes',
      serverRevision: 's1',
      name: '授权笔记',
      url: remote.endpoint,
      readOnlyTools: [remoteTool],
      credentialRef: 'HARNESS_NATIVE_MCP_KEY_FIXTURE',
      allowPrivateEndpoint: true,
      canDiscover: true,
    }
    const viewOnly = {
      ...route,
      serverId: 'catalog',
      name: '仅查看',
      url: new URL('/disabled', route.url).href,
      canDiscover: false,
    }
    const manifest = { ...principal, servers: [route, viewOnly] }
    const write = (value: unknown) => writeFile(config, JSON.stringify(value))
    await write(manifest)
    const environment = {
      HARNESS_NATIVE_MCP_CONFIG: config,
      HARNESS_NATIVE_MCP_KEY_FIXTURE: secret,
      NODE_EXTRA_CA_CERTS: caPath,
    }
    return {
      environment,
      remote,
      manifest,
      write,
      secret,
      revoke: () => unlink(config),
      async options() {
        const result = await readNativeProductMcp(
          environment,
          principal,
          (async (input, init) => {
            const tls = init && 'tls' in init ? init.tls : undefined
            return fetch(input, { ...init, tls: { ...tls, ca } })
          }) as typeof fetch,
        )
        assert(result)
        return result
      },
    }
  } catch (error) {
    await remote.stop()
    throw error
  }
}
export type NativeMcpFixture = Awaited<ReturnType<typeof seedNativeMcp>>
