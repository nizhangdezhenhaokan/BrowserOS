import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadBuildConfig } from '@browseros/build-server-tools'
import { browserosServerBuildProduct } from './descriptor'

const runtimeKey = 'BROWSEROS_A2A_PRIVATE_HOSTS'
const defaultKey = 'BROWSEROS_A2A_DEFAULT_PRIVATE_HOSTS'
const envKeys = [...browserosServerBuildProduct.env.inlineEnvKeys, runtimeKey]
const factoryPath = resolve(
  import.meta.dir,
  '../../../apps/server/src/a2a/server-service.ts',
)

describe('packaged A2A network policy', () => {
  let directory: string
  let originalEnv: Record<string, string | undefined>
  let expert: {
    server: Bun.Server<undefined>
    baseUrl: string
    requests: string[]
  }

  beforeEach(async () => {
    originalEnv = {}
    for (const key of envKeys) {
      originalEnv[key] = process.env[key]
      delete process.env[key]
    }
    directory = await mkdtemp(join(tmpdir(), 'a2a-packaged-policy-'))
    const requests: string[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        requests.push(request.url)
        return Response.json({
          name: 'Expert',
          description: 'Packaged client discovery test',
          version: '1.0.0',
          capabilities: {},
          defaultInputModes: ['text/plain'],
          defaultOutputModes: ['text/plain'],
          skills: [],
          supportedInterfaces: [
            {
              protocolBinding: 'JSONRPC',
              protocolVersion: '1.0',
              url: `${new URL(request.url).origin}/rpc`,
            },
          ],
        })
      },
    })
    expert = { server, baseUrl: server.url.origin, requests }
    await mkdir(join(directory, 'apps/server'), { recursive: true })
    await writeFile(
      join(directory, 'apps/server/package.json'),
      JSON.stringify({ version: '0.0.0-test' }),
    )
  })

  afterEach(async () => {
    expert?.server.stop(true)
    for (const key of envKeys) {
      const value = originalEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })

  async function bundle(defaultHosts?: string) {
    if (defaultHosts !== undefined) {
      await writeFile(
        join(directory, '.env.production'),
        `${defaultKey}=${defaultHosts}\n`,
      )
    }
    const config = loadBuildConfig(directory, browserosServerBuildProduct)
    expect(config.envVars[runtimeKey]).toBeUndefined()
    if (defaultHosts === undefined)
      expect(config.envVars[defaultKey]).toBeUndefined()
    else expect(config.envVars[defaultKey]).toBe(defaultHosts)
    const entrypoint = join(directory, 'entry.ts')
    await writeFile(
      entrypoint,
      [
        `import { createServerA2AService } from ${JSON.stringify(factoryPath)}`,
        'try {',
        '  const card = await createServerA2AService().discoverAgent({ baseUrl: process.argv[2] })',
        '  console.log("A2A_CHECK=" + card.name)',
        '} catch (error) {',
        '  console.log("A2A_CHECK=" + error.code)',
        '}',
      ].join('\n'),
    )
    const result = await Bun.build({
      entrypoints: [entrypoint],
      outdir: join(directory, 'bundle'),
      target: 'bun',
      minify: true,
      define: Object.fromEntries(
        Object.entries(config.envVars).map(([key, value]) => [
          `process.env.${key}`,
          JSON.stringify(value),
        ]),
      ),
    })
    expect(result.success).toBe(true)
    return result.outputs[0].path
  }

  async function check(path: string, runtimeHosts?: string, compiled = false) {
    const env = { ...process.env }
    delete env[defaultKey]
    delete env[runtimeKey]
    if (runtimeHosts !== undefined) env[runtimeKey] = runtimeHosts
    const child = Bun.spawn(
      compiled
        ? [path, expert.baseUrl]
        : [process.execPath, '--no-env-file', path, expert.baseUrl],
      { cwd: directory, env, stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
    return stdout.match(/A2A_CHECK=(.*)/)?.[1]?.trim()
  }

  it('embeds the production allowlist in a standalone executable and preserves runtime overrides', async () => {
    const path = await bundle('127.0.0.1,localhost')
    const executable = join(
      directory,
      process.platform === 'win32' ? 'a2a-check.exe' : 'a2a-check',
    )
    const compile = Bun.spawn(
      [process.execPath, 'build', path, '--compile', '--outfile', executable],
      { cwd: directory, stdout: 'pipe', stderr: 'pipe' },
    )
    const [stderr, code] = await Promise.all([
      new Response(compile.stderr).text(),
      compile.exited,
    ])
    if (code !== 0) throw new Error(`A2A test compile failed: ${stderr}`)
    // Neither the env file nor the source tree is needed at runtime.
    await rm(join(directory, '.env.production'))
    expect(await check(executable, undefined, true)).toBe('Expert')
    const count = expert.requests.length
    for (const override of ['', '127.0.0.2']) {
      expect(await check(executable, override, true)).toBe(
        'A2A_PRIVATE_NETWORK_BLOCKED',
      )
    }
    expect(expert.requests).toHaveLength(count)
  }, 60_000)

  it('denies private hosts without production configuration and accepts an explicit runtime grant', async () => {
    await writeFile(
      join(directory, '.env.development'),
      `${defaultKey}=127.0.0.1\n`,
    )
    const path = await bundle()
    expect(await check(path)).toBe('A2A_PRIVATE_NETWORK_BLOCKED')
    expect(expert.requests).toHaveLength(0)
    expect(await check(path, '127.0.0.1')).toBe('Expert')
  }, 30_000)
})
