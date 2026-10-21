import { afterEach, describe, expect, it } from 'bun:test'
import { A2AClientService, SendMessageRequest } from '../../src/a2a'
import {
  CancelTaskRequest,
  GetTaskRequest,
  TaskState,
} from '../../src/a2a/sdk/types'
import { startA2AExpert } from '../__helpers__/a2a-expert'

const servers: ReturnType<typeof startA2AExpert>['server'][] = []
function localService() {
  return new A2AClientService({
    network: { allowedPrivateHosts: ['127.0.0.1'] },
  })
}
function expert(options?: Parameters<typeof startA2AExpert>[0]) {
  const remote = startA2AExpert(options)
  servers.push(remote.server)
  return remote
}
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})
const message = () =>
  SendMessageRequest.fromJSON({
    message: {
      messageId: 'message-1',
      role: 'ROLE_USER',
      parts: [{ text: '请专家分析' }],
    },
  })

describe('embedded A2A client', () => {
  it('aborts an active remote stream without sending a Task cancellation', async () => {
    const remote = expert({ holdStream: true })
    const abort = new AbortController()
    const { client } = await localService().connect(
      { baseUrl: remote.baseUrl },
      { signal: abort.signal },
    )
    const events = client.sendMessageStream(message())
    expect((await events.next()).value?.payload?.$case).toBe('task')
    const pending = events.next()
    abort.abort()
    await expect(pending).rejects.toThrow()
    expect(
      remote.requests.some((request) => request.body.method === 'CancelTask'),
    ).toBe(false)
  })

  for (const binding of ['JSONRPC', 'HTTP+JSON'] as const) {
    it(`discovers, sends, streams, queries and cancels over ${binding}`, async () => {
      const remote = expert()
      const { card, client, protocol } = await localService().connect({
        baseUrl: remote.baseUrl,
        preferredTransports: [binding],
        headers: { 'X-Expert-Key': 'secret' },
        extensions: ['urn:expert:analysis'],
      })
      expect(card.name).toBe('Expert')
      expect(protocol).toEqual({ binding, version: '1.0' })
      expect(await client.sendMessage(message())).toMatchObject({
        id: 'task-1',
        contextId: 'context-1',
      })
      const events = []
      for await (const event of client.sendMessageStream(message()))
        events.push(event)
      expect(events.map((event) => event.payload?.$case)).toEqual([
        'task',
        'artifactUpdate',
        'statusUpdate',
      ])
      expect(events[1].payload?.value).toMatchObject({
        artifact: { parts: [{ content: { value: '专家结果' } }] },
      })
      const task = await client.getTask(
        GetTaskRequest.fromJSON({ id: 'task-1', historyLength: 0 }),
      )
      expect(task.status?.state).toBe(TaskState.TASK_STATE_WORKING)
      const canceled = await client.cancelTask(
        CancelTaskRequest.fromJSON({ id: task.id }),
      )
      expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED)
      expect(remote.requests[0].path).toBe('/.well-known/agent-card.json')
      for (const request of remote.requests) {
        expect(request.headers.get('A2A-Version')).toBe('1.0')
        expect(request.headers.get('X-Expert-Key')).toBe('secret')
        expect(request.headers.get('A2A-Extensions')).toBe(
          'urn:expert:analysis',
        )
      }
    })
  }

  it('uses the common HTTP protocol when the card prefers gRPC', async () => {
    const remote = expert({ bindings: ['GRPC', 'HTTP+JSON'] })
    const connection = await localService().connect({
      baseUrl: remote.baseUrl,
    })
    expect(connection.protocol.binding).toBe('HTTP+JSON')
    await expect(
      connection.client.sendMessage(message()),
    ).resolves.toMatchObject({ id: 'task-1' })
  })

  it('rejects unsupported bindings and protocol versions before sending', async () => {
    for (const options of [{ bindings: ['GRPC'] }, { version: '2.0' }]) {
      const remote = expert(options)
      await expect(
        localService().connect({ baseUrl: remote.baseUrl }),
      ).rejects.toThrow('No compatible')
      expect(remote.requests).toHaveLength(1)
    }
  })

  it('requires opt-in for v0.3 and translates messages, streams and tasks', async () => {
    const remote = expert({ legacy: true })
    const service = localService()
    await expect(service.connect({ baseUrl: remote.baseUrl })).rejects.toThrow()
    const { card, client, protocol } = await service.connect({
      baseUrl: remote.baseUrl,
      legacyCompat: true,
      extensions: ['urn:legacy'],
    })
    expect(protocol.version).toBe('0.3')
    expect(card.securitySchemes.token.scheme).toMatchObject({
      $case: 'httpAuthSecurityScheme',
      value: { scheme: 'bearer' },
    })
    expect(await client.sendMessage(message())).toMatchObject({ id: 'task-1' })
    const events = []
    for await (const event of client.sendMessageStream(message()))
      events.push(event.payload?.$case)
    expect(events).toEqual(['task', 'statusUpdate'])
    expect(
      await client.getTask(GetTaskRequest.fromJSON({ id: 'task-1' })),
    ).toMatchObject({ id: 'task-1' })
    expect(
      (await client.cancelTask(CancelTaskRequest.fromJSON({ id: 'task-1' })))
        .status?.state,
    ).toBe(TaskState.TASK_STATE_CANCELED)
    expect(
      remote.requests
        .find((request) => request.body.method === 'message/send')
        ?.headers.get('X-A2A-Extensions'),
    ).toBe('urn:legacy')
  })

  it('falls back to a single event when the expert does not support streaming', async () => {
    const remote = expert({ streaming: false })
    const { client } = await localService().connect({
      baseUrl: remote.baseUrl,
    })
    const events = []
    for await (const event of client.sendMessageStream(message()))
      events.push(event.payload?.$case)
    expect(events).toEqual(['task'])
    expect(remote.requests.at(-1)?.body.method).toBe('SendMessage')
  })

  it('supports authenticated discovery, token refresh and custom card URLs', async () => {
    const remote = expert({ requireAuth: true })
    let token = 'expired'
    const { client } = await localService().connect(
      {
        baseUrl: `${remote.baseUrl}/private/card.json`,
        cardPath: '',
      },
      {
        authentication: {
          headers: async () => ({ Authorization: `Bearer ${token}` }),
          shouldRetryWithHeaders: async (_, response) =>
            response.status === 401
              ? { Authorization: 'Bearer fresh' }
              : undefined,
          onSuccessfulRetry: async () => {
            token = 'fresh'
          },
        },
      },
    )
    expect(token).toBe('fresh')
    await expect(client.sendMessage(message())).resolves.toMatchObject({
      id: 'task-1',
    })
    expect(remote.requests[0].path).toBe('/private/card.json')
  })

  it('refuses card-selected origins unless explicitly permitted', async () => {
    const target = expert()
    const registry = expert({ endpointOrigin: target.baseUrl })
    const service = localService()
    await expect(
      service.connect({
        baseUrl: registry.baseUrl,
        headers: { Authorization: 'secret' },
      }),
    ).rejects.toThrow('allowedOrigins')
    expect(target.requests).toHaveLength(0)
    const { client } = await service.connect({
      baseUrl: registry.baseUrl,
      allowedOrigins: [target.baseUrl],
    })
    await expect(client.sendMessage(message())).resolves.toMatchObject({
      id: 'task-1',
    })
  })

  it('honors caller cancellation during discovery and rejects non-HTTP URLs', async () => {
    const remote = expert()
    const service = localService()
    await expect(
      service.connect(
        { baseUrl: remote.baseUrl },
        { signal: AbortSignal.abort() },
      ),
    ).rejects.toThrow()
    for (const baseUrl of [
      'file:///etc/passwd',
      'https://user:secret@example.com',
    ]) {
      await expect(service.connect({ baseUrl })).rejects.toThrow('HTTP(S)')
    }
  })
})
