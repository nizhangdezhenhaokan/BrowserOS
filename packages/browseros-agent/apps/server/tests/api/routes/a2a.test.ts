import { afterEach, describe, expect, it } from 'bun:test'
import { A2AClientService } from '../../../src/a2a'
import { createA2ARoutes } from '../../../src/api/routes/a2a'
import { startA2AExpert } from '../../__helpers__/a2a-expert'

const servers: ReturnType<typeof startA2AExpert>['server'][] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})
function setup(streamError = false) {
  const expert = startA2AExpert({ streamError })
  servers.push(expert.server)
  const remote = { baseUrl: expert.baseUrl }
  const app = createA2ARoutes(
    new A2AClientService({ network: { allowedPrivateHosts: ['127.0.0.1'] } }),
  )
  const request = (path: string, params?: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ remote, ...(params ? { params } : {}) }),
    })
  return { expert, request, app }
}
const params = { message: { parts: [{ text: '咨询远端专家' }] } }

describe('A2A browser API', () => {
  it('normalizes malformed request JSON and never accepts private network grants from a caller', async () => {
    const { app } = setup()
    for (const body of [
      '{bad-json',
      JSON.stringify({
        remote: {
          baseUrl: 'http://127.0.0.1',
          allowedPrivateHosts: ['127.0.0.1'],
        },
      }),
    ]) {
      const response = await app.request('/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        error: { code: 'A2A_INVALID_REQUEST' },
      })
    }
  })

  it('returns a policy error before opening SSE when the server does not allow the private host', async () => {
    const expert = startA2AExpert()
    servers.push(expert.server)
    const response = await createA2ARoutes(new A2AClientService()).request(
      '/messages/stream',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          remote: { baseUrl: expert.baseUrl, allowedOrigins: [expert.baseUrl] },
          params,
        }),
      },
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({
      error: { code: 'A2A_PRIVATE_NETWORK_BLOCKED' },
    })
    expect(expert.requests).toHaveLength(0)
  })

  it('relays a remote premature EOF as an SSE error instead of done', async () => {
    const expert = startA2AExpert({ prematureEnd: true })
    servers.push(expert.server)
    const app = createA2ARoutes(
      new A2AClientService({ network: { allowedPrivateHosts: ['127.0.0.1'] } }),
    )
    const response = await app.request('/messages/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ remote: { baseUrl: expert.baseUrl }, params }),
    })
    const wire = await response.text()
    expect(wire).toContain('A2A_STREAM_INTERRUPTED')
    expect(wire).not.toContain('event: done')
  })

  it('aborts the remote SSE fetch when the browser stops consuming the response', async () => {
    const expert = startA2AExpert({ holdStream: true })
    servers.push(expert.server)
    const aborted = Promise.withResolvers<void>()
    const fetchImpl = (async (input, init) => {
      if (String(input).endsWith('/rpc')) {
        init?.signal?.addEventListener('abort', () => aborted.resolve(), {
          once: true,
        })
      }
      return fetch(input, init)
    }) as typeof fetch
    const app = createA2ARoutes(
      new A2AClientService({
        fetchImpl,
        network: { allowedPrivateHosts: ['127.0.0.1'] },
      }),
    )
    const response = await app.request('/messages/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ remote: { baseUrl: expert.baseUrl }, params }),
    })
    if (!response.body) throw new Error('Expected an SSE response body')
    const reader = response.body.getReader()
    expect((await reader.read()).done).toBe(false)
    await reader.cancel()
    await aborted.promise
    expect(
      expert.requests.some((request) => request.body.method === 'CancelTask'),
    ).toBe(false)
  })

  it('exposes discovery, message and remote task operations as ProtoJSON', async () => {
    const { request, expert } = setup()
    const discovery = await request('/discover')
    expect(discovery.status).toBe(200)
    expect(await discovery.json()).toMatchObject({
      card: { name: 'Expert' },
      protocol: { binding: 'JSONRPC', version: '1.0' },
    })
    const sent = await request('/messages/send', params)
    expect(sent.status).toBe(200)
    expect(await sent.json()).toMatchObject({
      result: { id: 'task-1', status: { state: 'TASK_STATE_WORKING' } },
    })
    const message = expert.requests.find(
      (request) => request.body.method === 'SendMessage',
    )?.body.params?.message
    expect(message?.role).toBe('ROLE_USER')
    expect(message?.messageId).toMatch(/^[\da-f-]{36}$/)
    expect((await request('/tasks/get', { id: 'task-1' })).status).toBe(200)
    const canceled = await request('/tasks/cancel', { id: 'task-1' })
    expect(await canceled.json()).toMatchObject({
      task: { status: { state: 'TASK_STATE_CANCELED' } },
    })
    expect((await request('/tasks/get', { id: 'missing' })).status).toBe(404)
  })

  it('relays SSE events and ends with done', async () => {
    const { request } = setup()
    const response = await request('/messages/stream', params)
    expect(response.headers.get('Content-Type')).toContain('text/event-stream')
    const wire = await response.text()
    expect(wire).toContain('event: task')
    expect(wire).toContain('event: artifactUpdate')
    expect(wire).toContain('专家结果')
    expect(wire).toContain('event: statusUpdate')
    expect(wire).toContain('event: done')
    expect(wire).not.toContain('$case')
  })

  it('reports remote stream errors without a false done event', async () => {
    const { request } = setup(true)
    const wire = await (await request('/messages/stream', params)).text()
    expect(wire).toContain('event: error')
    expect(wire).toContain('TASK_NOT_FOUND')
    expect(wire).not.toContain('event: done')
  })

  it('rejects empty or ambiguous message parts before contacting the expert', async () => {
    const { request, expert } = setup()
    for (const parts of [[], [{}], [{ text: 'x', data: {} }]]) {
      expect(
        (await request('/messages/send', { message: { parts } })).status,
      ).toBe(400)
    }
    expect(expert.requests).toHaveLength(0)
  })
})
