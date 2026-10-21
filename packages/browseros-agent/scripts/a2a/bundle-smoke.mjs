// Copied alongside the bundles; this file must not import anything from the workspace.
import assert from 'node:assert/strict'
import * as sdk from './client.mjs'
import { A2AClientService } from './service.mjs'

const task = (state = 'TASK_STATE_WORKING') => ({
  id: 'task-1',
  contextId: 'context-1',
  status: { state },
})
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith('.json')) return Response.json(card)
    const rpc = url.pathname === '/rpc'
    const body = request.method === 'POST' ? await request.json() : {}
    const wrap = (value) =>
      rpc ? { jsonrpc: '2.0', id: body.id, result: value } : value
    if (
      body.method === 'SendStreamingMessage' ||
      url.pathname.endsWith('/message:stream')
    ) {
      const encoder = new TextEncoder()
      const events = [
        { task: task() },
        {
          statusUpdate: {
            taskId: 'task-1',
            contextId: 'context-1',
            status: { state: 'TASK_STATE_COMPLETED' },
          },
        },
      ]
      const wire = events
        .map((event) => `data: ${JSON.stringify(wrap(event))}\r\n\r\n`)
        .join('')
      const bytes = encoder.encode(wire)
      return new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 5)
              controller.enqueue(bytes.slice(i, i + 5))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    const canceled =
      body.method === 'CancelTask' || url.pathname.endsWith(':cancel')
    const value = task(canceled ? 'TASK_STATE_CANCELED' : 'TASK_STATE_WORKING')
    const sent =
      body.method === 'SendMessage' || url.pathname.endsWith('/message:send')
    return Response.json(wrap(sent ? { task: value } : value))
  },
})
const card = {
  name: 'Isolated expert',
  description: 'Bundle smoke test',
  version: '1.0.0',
  capabilities: { streaming: true },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [],
  supportedInterfaces: ['JSONRPC', 'HTTP+JSON'].map((binding) => ({
    protocolBinding: binding,
    protocolVersion: '1.0',
    url: `${server.url.origin}/${binding === 'JSONRPC' ? 'rpc' : 'rest'}`,
  })),
}
try {
  // Real signing and verification forces jose's WebCrypto code to execute.
  const keys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const signed = await sdk.generateAgentCardSignature(keys.privateKey, {
    alg: 'ES256',
    kid: 'smoke-key',
    typ: 'JOSE',
  })(sdk.AgentCard.fromJSON(card))
  await sdk.verifyAgentCardSignature(async () => keys.publicKey)(signed)
  let tamperRejected = false
  const originalDebug = console.debug
  try {
    console.debug = () => {} // Suppress upstream diagnostics for the expected negative case only.
    await sdk.verifyAgentCardSignature(async () => keys.publicKey)({
      ...signed,
      name: 'tampered',
    })
  } catch {
    tamperRejected = true
  } finally {
    console.debug = originalDebug
  }
  assert.equal(tamperRejected, true)
  const request = sdk.SendMessageRequest.fromJSON({
    message: {
      messageId: crypto.randomUUID(),
      role: 'ROLE_USER',
      parts: [{ text: 'bundle test' }],
    },
  })
  for (const binding of ['JSONRPC', 'HTTP+JSON']) {
    const factory = new sdk.ClientFactory({
      transports: [
        new sdk.JsonRpcTransportFactory(),
        new sdk.RestTransportFactory(),
      ],
      preferredTransports: [binding],
      cardResolver: new sdk.DefaultAgentCardResolver(),
    })
    const client = await factory.createFromUrl(server.url.origin)
    assert.equal(client.transport.protocolName, binding)
    assert.equal((await client.sendMessage(request)).id, 'task-1')
    const events = []
    for await (const event of client.sendMessageStream(request))
      events.push(event.payload?.$case)
    assert.deepEqual(events, ['task', 'statusUpdate'])
    assert.equal(
      (await client.getTask(sdk.GetTaskRequest.fromJSON({ id: 'task-1' }))).id,
      'task-1',
    )
    assert.equal(
      (
        await client.cancelTask(
          sdk.CancelTaskRequest.fromJSON({ id: 'task-1' }),
        )
      ).status.state,
      sdk.TaskState.TASK_STATE_CANCELED,
    )
  }
  const service = new A2AClientService({
    network: { allowedPrivateHosts: ['127.0.0.1'] },
  })
  const remote = { baseUrl: server.url.origin }
  assert.equal((await service.discoverAgent(remote)).name, card.name)
  const connection = await service.createClient(remote)
  assert.equal((await service.sendMessage(connection, request)).id, 'task-1')
  let count = 0
  for await (const event of service.sendMessageStream(connection, request)) {
    assert.ok(event.payload)
    count++
  }
  assert.equal(count, 2)
  assert.equal(
    (
      await service.getTask(
        connection,
        sdk.GetTaskRequest.fromJSON({ id: 'task-1' }),
      )
    ).id,
    'task-1',
  )
  assert.equal(
    (
      await service.cancelTask(
        connection,
        sdk.CancelTaskRequest.fromJSON({ id: 'task-1' }),
      )
    ).status.state,
    sdk.TaskState.TASK_STATE_CANCELED,
  )
  console.log(
    'PASS: isolated bundles loaded; jose signing/verification, discovery, JSONRPC, HTTP+JSON, messages, SSE, GetTask, CancelTask and service methods executed without node_modules',
  )
} finally {
  server.stop(true)
}
