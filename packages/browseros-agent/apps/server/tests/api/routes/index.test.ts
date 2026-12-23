/**
 * @license
 * Copyright 2025 BrowserOS
 */

import { describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import { A2AClientService } from '../../../src/a2a'
import type { Env } from '../../../src/api/types'
import { startA2AExpert } from '../../__helpers__/a2a-expert'

const { createApiRoutes } = await import('../../../src/api/routes')

function createTestConfig() {
  return {
    port: 32123,
    version: '0.0.0-test',
    browser: {
      isCdpConnected: () => false,
    },
    browserSession: {},
    executionDir: '/tmp/browseros-test',
    resourcesDir: '/tmp/browseros-resources',
    aiSdkDevtoolsEnabled: false,
  } as never
}

function createTestApp(
  agentRoutes = new Hono<Env>(),
  onShutdown: () => void = () => {},
) {
  return createApiRoutes({
    a2aService: new A2AClientService({
      network: { allowedPrivateHosts: ['127.0.0.1'] },
    }),
    agentRoutes,
    config: createTestConfig(),
    onShutdown,
    tokenManager: null,
  })
}

const localServer = {
  server: {
    requestIP: () => ({ address: '127.0.0.1' }),
  },
} as never

describe('createApiRoutes', () => {
  it('mounts the local office document extractor behind its app boundary', async () => {
    const app = createTestApp()
    const body = new FormData()
    expect(
      (
        await app.request('/attachment-picker/extract', {
          method: 'POST',
          body,
        })
      ).status,
    ).toBe(403)
    const response = await app.request(
      '/attachment-picker/extract',
      {
        method: 'POST',
        headers: {
          Host: 'localhost',
          Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
        },
        body,
      },
      localServer,
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: '请选择文档。',
    })
  })

  it('protects every A2A registry operation at the trusted local app boundary', async () => {
    const app = createTestApp()
    const id = crypto.randomUUID()
    for (const [path, method] of [
      ['/a2a/agents', 'GET'],
      ['/a2a/agents', 'POST'],
      [`/a2a/agents/${id}`, 'GET'],
      [`/a2a/agents/${id}`, 'PUT'],
      [`/a2a/agents/${id}`, 'DELETE'],
      [`/a2a/agents/${id}/refresh`, 'POST'],
    ])
      expect((await app.request(path, { method })).status).toBe(403)
  })

  it('mounts A2A discovery behind the trusted local app boundary', async () => {
    const expert = startA2AExpert()
    try {
      const app = createTestApp()
      const body = JSON.stringify({ remote: { baseUrl: expert.baseUrl } })
      const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      }
      expect((await app.request('/a2a/discover', init)).status).toBe(403)
      const trusted = {
        ...init,
        headers: {
          ...init.headers,
          Host: 'localhost',
          Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
        },
      }
      const blocked = await app.request('/a2a/discover', trusted, {
        server: { requestIP: () => ({ address: '192.168.1.20' }) },
      } as never)
      expect(blocked.status).toBe(403)
      expect(expert.requests).toHaveLength(0)
      const allowed = await app.request('/a2a/discover', trusted, localServer)
      expect(allowed.status).toBe(200)
      expect(await allowed.json()).toMatchObject({ card: { name: 'Expert' } })
    } finally {
      expert.server.stop(true)
    }
  })

  it('mounts the canonical system health route', async () => {
    const response = await createTestApp().request('/system/health')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      status: 'ok',
      cdpConnected: false,
    })
  })

  it('keeps the health compatibility route', async () => {
    const response = await createTestApp().request('/health')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      status: 'ok',
      cdpConnected: false,
    })
  })

  it('mounts the canonical system shutdown route', async () => {
    const onShutdown = mock(() => {})
    const response = await createTestApp(undefined, onShutdown).request(
      '/system/shutdown',
      {
        method: 'POST',
      },
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })

    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('keeps the shutdown compatibility route', async () => {
    const onShutdown = mock(() => {})
    const response = await createTestApp(undefined, onShutdown).request(
      '/shutdown',
      {
        method: 'POST',
      },
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })

    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('preserves the OAuth unavailable fallback', async () => {
    const response = await createTestApp().request('/oauth/openai/status')

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: 'OAuth not available',
    })
  })

  it('removes local agent detection and config mutation routes', async () => {
    const app = createTestApp()
    expect((await app.request('/mcp-manager/agents')).status).toBe(404)
    for (const agent of ['claude-code', 'codex', 'vscode']) {
      for (const action of ['install', 'uninstall']) {
        const response = await app.request(
          `/mcp-manager/agents/${agent}/${action}`,
          {
            method: 'POST',
            headers: {
              Host: 'localhost',
              Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ mcpUrl: 'http://127.0.0.1:9200/mcp' }),
          },
          localServer,
        )
        expect(response.status).toBe(404)
      }
    }
  })

  it('serves the tool catalogue for the settings UI', async () => {
    const response = await createTestApp().request('/mcp-manager/tools')

    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      tools: { name: string; description: string }[]
    }
    const names = body.tools.map((tool) => tool.name)
    expect(names).toContain('navigate')
    expect(names).toContain('run')
    for (const tool of body.tools) {
      expect(typeof tool.name).toBe('string')
      expect(typeof tool.description).toBe('string')
    }
  })

  it('keeps injected agent routes behind app-origin auth', async () => {
    const agentRoutes = new Hono<Env>().post('/guard-check', (c) =>
      c.json({ ok: true }),
    )
    const app = createTestApp(agentRoutes)

    const blocked = await app.request('/agents/guard-check', {
      method: 'POST',
    })
    expect(blocked.status).toBe(403)

    const allowed = await app.request(
      '/agents/guard-check',
      {
        method: 'POST',
        headers: {
          Host: 'localhost',
          Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
        },
      },
      localServer,
    )
    expect(allowed.status).toBe(200)
    await expect(allowed.json()).resolves.toEqual({ ok: true })
  })

  it('requires a trusted local app request before ACP chat dispatch', async () => {
    const body = JSON.stringify({
      target: {
        type: 'claude',
        agentId: '00000000-0000-4000-8000-000000000001',
      },
      conversationId: '00000000-0000-4000-8000-000000000002',
      message: 'run a command',
    })
    const app = createTestApp()

    const originless = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    expect(originless.status).toBe(403)

    const remote = await app.request(
      '/chat',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
        },
        body,
      },
      {
        server: { requestIP: () => ({ address: '192.168.1.20' }) },
      } as never,
    )
    expect(remote.status).toBe(403)
  })

  it('requires a trusted local app request before probing host agents', async () => {
    const response = await createTestApp().request('/acpx/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'claude' }),
    })

    expect(response.status).toBe(403)
  })

  // These rows hold provider API keys in the clear. The blanket
  // requireTrustedOrigin only rejects a request that carries a disallowed
  // Origin, so a request with none passes it and the prefix guard is the only
  // thing standing between another local process and the credentials.
  it('keeps provider credentials behind app-origin auth', async () => {
    const app = createTestApp()

    expect((await app.request('/providers')).status).toBe(403)
    expect(
      (
        await app.request('/providers', {}, {
          server: { requestIP: () => ({ address: '192.168.1.20' }) },
        } as never)
      ).status,
    ).toBe(403)
  })

  // /test-provider reuses a saved provider credential server-side and
  // /refine-prompt drives an outbound LLM call, so both must sit behind the same
  // app-origin auth as /providers, not just the blanket Origin check that a
  // request carrying no Origin slips past.
  it('keeps provider test and refine-prompt behind app-origin auth', async () => {
    const app = createTestApp()
    const body = JSON.stringify({ provider: 'openai-compatible', model: 'x' })

    for (const path of ['/test-provider', '/refine-prompt']) {
      const originless = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
      expect(originless.status).toBe(403)

      const remote = await app.request(
        path,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
          },
          body,
        },
        {
          server: { requestIP: () => ({ address: '192.168.1.20' }) },
        } as never,
      )
      expect(remote.status).toBe(403)
    }
  })

  it('keeps scheduled job runs behind app-origin auth', async () => {
    const app = createTestApp()

    expect((await app.request('/scheduled-job-runs')).status).toBe(403)
    expect(
      (
        await app.request('/scheduled-job-runs/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runs: [] }),
        })
      ).status,
    ).toBe(403)
  })

  it('keeps scheduled jobs behind app-origin auth', async () => {
    const app = createTestApp()

    expect((await app.request('/scheduled-jobs')).status).toBe(403)
    expect(
      (
        await app.request('/scheduled-jobs/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobs: [] }),
        })
      ).status,
    ).toBe(403)
  })
})
