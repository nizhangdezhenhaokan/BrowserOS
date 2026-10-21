import { afterEach, describe, expect, it } from 'bun:test'
import {
  A2AClientService,
  type A2AExecutionLog,
  CancelTaskRequest,
  GetTaskRequest,
  SendMessageRequest,
} from '../../src/a2a'
import { boundedCardResponse } from '../../src/a2a/agent-card'
import { startA2AExpert } from '../__helpers__/a2a-expert'

const servers: ReturnType<typeof startA2AExpert>['server'][] = []
function expert(options?: Parameters<typeof startA2AExpert>[0]) {
  const remote = startA2AExpert(options)
  servers.push(remote.server)
  return { baseUrl: remote.baseUrl }
}
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})
const message = () =>
  SendMessageRequest.fromJSON({
    message: {
      role: 'ROLE_USER',
      messageId: 'message-1',
      parts: [{ text: 'private-content' }],
    },
  })
const localNetwork = { allowedPrivateHosts: ['127.0.0.1'] }

describe('A2A service boundary', () => {
  it('rejects malformed JSON and oversized discovery responses before parsing', async () => {
    for (const response of [
      new Response('{invalid'),
      new Response('x'.repeat(1_048_577)),
    ]) {
      await expect(boundedCardResponse(response)).rejects.toMatchObject({
        code: 'A2A_INVALID_CARD',
      })
    }
  })

  it('reports remote EOF before a final Task state, while retaining non-streaming fallback', async () => {
    const service = new A2AClientService({ network: localNetwork })
    const stream = service.sendMessageStream(
      expert({ prematureEnd: true }),
      message(),
    )
    expect((await stream.next()).value?.payload?.$case).toBe('task')
    await expect(stream.next()).rejects.toMatchObject({
      code: 'A2A_STREAM_INTERRUPTED',
    })
    const fallback = []
    for await (const event of service.sendMessageStream(
      expert({ streaming: false }),
      message(),
    ))
      fallback.push(event)
    expect(fallback).toHaveLength(1)
  })

  it('provides all six operations and can reuse connections past discovery completion', async () => {
    const remote = expert()
    const records: A2AExecutionLog[] = []
    const service = new A2AClientService({
      network: localNetwork,
      logger: (record) => records.push(record),
    })
    expect((await service.discoverAgent(remote)).name).toBe('Expert')
    const connection = await service.createClient(remote)
    expect((await service.sendMessage(connection, message())).id).toBe('task-1')
    expect(
      (
        await service.getTask(
          connection,
          GetTaskRequest.fromJSON({ id: 'task-1' }),
        )
      ).id,
    ).toBe('task-1')
    expect(
      (
        await service.cancelTask(
          connection,
          CancelTaskRequest.fromJSON({ id: 'task-1' }),
        )
      ).status?.state,
    ).toBe(5)
    const events = []
    for await (const event of service.sendMessageStream(connection, message()))
      events.push(event.payload?.$case)
    expect(events).toEqual(['task', 'artifactUpdate', 'statusUpdate'])
    for (const operation of [
      'discoverAgent',
      'createClient',
      'sendMessage',
      'sendMessageStream',
      'getTask',
      'cancelTask',
    ]) {
      expect(
        records.some(
          (record) =>
            record.operation === operation && record.phase === 'completed',
        ),
      ).toBe(true)
    }
  })

  it('prefers v1 globally even if a different v0.3 binding comes first', async () => {
    const remote = expert({ interfaceVersions: ['0.3', '1.0'] })
    const service = new A2AClientService({ network: localNetwork })
    expect(
      (await service.createClient({ ...remote, legacyCompat: true })).protocol,
    ).toEqual({ binding: 'HTTP+JSON', version: '1.0' })
  })

  it('allows discovery of a valid non-HTTP card while client creation rejects it', async () => {
    const remote = expert({ bindings: ['GRPC'] })
    const service = new A2AClientService({ network: localNetwork })
    expect((await service.discoverAgent(remote)).name).toBe('Expert')
    await expect(service.createClient(remote)).rejects.toMatchObject({
      code: 'A2A_NO_COMPATIBLE_PROTOCOL',
    })
  })

  it('rejects malformed cards before lossy SDK coercion', async () => {
    const service = new A2AClientService({ network: localNetwork })
    for (const cardPayload of [
      null,
      [],
      { name: 'Expert' },
      {
        name: 'Expert',
        description: '',
        version: '1',
        skills: [],
        defaultInputModes: [],
        defaultOutputModes: [],
        capabilities: { streaming: 'false' },
        supportedInterfaces: [
          {
            url: 'https://example.com',
            protocolVersion: '1.0',
            protocolBinding: 'JSONRPC',
          },
        ],
      },
    ]) {
      await expect(
        service.discoverAgent(expert({ cardPayload })),
      ).rejects.toMatchObject({ code: 'A2A_INVALID_CARD' })
    }
  })

  it('blocks internal URLs regardless of caller-controlled cross-origin permission', async () => {
    const remote = expert()
    const service = new A2AClientService()
    await expect(
      service.discoverAgent({ ...remote, allowedOrigins: [remote.baseUrl] }),
    ).rejects.toMatchObject({
      code: 'A2A_PRIVATE_NETWORK_BLOCKED',
      status: 403,
    })
  })

  it('times out slow task operations and authentication handlers', async () => {
    const remote = expert({ responseDelayMs: 100 })
    const service = new A2AClientService({ network: localNetwork })
    await expect(
      service.sendMessage(remote, message(), { timeoutMs: 20 }),
    ).rejects.toMatchObject({ code: 'A2A_TIMEOUT', status: 504 })
    await expect(
      service.createClient(remote, {
        timeoutMs: 20,
        authentication: {
          headers: async () => new Promise(() => {}),
          shouldRetryWithHeaders: async () => undefined,
        },
      }),
    ).rejects.toMatchObject({ code: 'A2A_TIMEOUT' })
  })

  it('distinguishes stream timeouts and aborts, including silent streams', async () => {
    const remote = expert({ holdStream: true })
    const service = new A2AClientService({ network: localNetwork })
    const stream = service.sendMessageStream(remote, message(), {
      timeoutMs: 30,
    })
    expect((await stream.next()).value?.payload?.$case).toBe('task')
    await expect(stream.next()).rejects.toMatchObject({ code: 'A2A_TIMEOUT' })
    const abort = new AbortController()
    const canceled = service.sendMessageStream(remote, message(), {
      signal: abort.signal,
    })
    await canceled.next()
    const pending = canceled.next()
    abort.abort()
    await expect(pending).rejects.toMatchObject({
      code: 'A2A_ABORTED',
      status: 499,
    })
  })

  it('logs interrupted streams and never logs message content, credentials or remote errors', async () => {
    const remote = {
      ...expert(),
      headers: { Authorization: 'Bearer private-secret' },
    }
    const records: A2AExecutionLog[] = []
    const service = new A2AClientService({
      network: localNetwork,
      logger: (record) => records.push(record),
    })
    for await (const _event of service.sendMessageStream(remote, message()))
      break
    expect(records.some((record) => record.phase === 'interrupted')).toBe(true)
    const failure = await service
      .getTask(remote, GetTaskRequest.fromJSON({ id: 'missing' }))
      .catch((error) => error)
    expect(failure).toMatchObject({ code: 'TASK_NOT_FOUND', status: 404 })
    const json = JSON.stringify({ records, error: failure.toJSON() })
    expect(json).not.toContain('private-secret')
    expect(json).not.toContain('private-content')
    expect(
      records.every(
        (record) => record.requestId && record.operation && record.timestamp,
      ),
    ).toBe(true)
  })
})
