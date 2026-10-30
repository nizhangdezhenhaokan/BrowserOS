interface ExpertRequestBody {
  id?: string | number
  method?: string
  params?: {
    id?: string
    message?: { role?: string; messageId?: string }
  }
}

export function startA2AExpert(
  options: {
    bindings?: string[]
    version?: string
    legacy?: boolean
    streaming?: boolean
    streamError?: boolean
    endpointOrigin?: string
    requireAuth?: boolean
    holdStream?: boolean
    prematureEnd?: boolean
    cardPayload?: unknown
    interfaceVersions?: string[]
    responseDelayMs?: number
    taskState?: string
    name?: string
    skills?: { id: string; name: string; description: string; tags: string[] }[]
    messageOnly?: boolean
    artifacts?: Record<string, unknown>[]
    taskStates?: string[]
  } = {},
) {
  const requests: {
    path: string
    headers: Headers
    body: ExpertRequestBody
  }[] = []
  const task = (state = options.taskState ?? 'TASK_STATE_WORKING') => ({
    id: 'task-1',
    contextId: 'context-1',
    status: { state },
    artifacts: options.artifacts ?? [],
    history: [],
  })
  const legacyTask = (state = 'working') => ({
    kind: 'task',
    id: 'task-1',
    contextId: 'context-1',
    status: { state },
    artifacts: options.artifacts ?? [],
  })
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: One fixture dispatches both HTTP bindings and wire versions.
    async fetch(request) {
      const path = new URL(request.url).pathname
      const body: ExpertRequestBody =
        request.method === 'POST' ? await request.json() : {}
      requests.push({ path, headers: request.headers, body })
      if (
        options.requireAuth &&
        request.headers.get('Authorization') !== 'Bearer fresh'
      ) {
        return new Response('Unauthorized', { status: 401 })
      }
      if (path.endsWith('.json')) {
        if (Object.hasOwn(options, 'cardPayload'))
          return Response.json(options.cardPayload)
        const base = options.endpointOrigin ?? server.url.origin
        const common = {
          name: options.name ?? 'Expert',
          version: '1.0.0',
          description: 'Test expert',
          capabilities: { streaming: options.streaming ?? true },
          defaultInputModes: ['text/plain'],
          defaultOutputModes: ['text/plain'],
          skills: options.skills ?? [],
        }
        return Response.json(
          options.legacy
            ? {
                ...common,
                protocolVersion: '0.3',
                url: `${base}/rpc`,
                preferredTransport: 'JSONRPC',
                securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
              }
            : {
                ...common,
                supportedInterfaces: (
                  options.bindings ?? ['JSONRPC', 'HTTP+JSON']
                ).map((binding, index) => ({
                  protocolBinding: binding,
                  protocolVersion:
                    options.interfaceVersions?.[index] ??
                    options.version ??
                    '1.0',
                  url: `${base}/${binding === 'HTTP+JSON' ? 'rest' : 'rpc'}`,
                })),
              },
        )
      }
      const rpc = path === '/rpc'
      if (options.responseDelayMs) await Bun.sleep(options.responseDelayMs)
      const method = rpc ? String(body.method) : path
      const envelope = (result: unknown) =>
        rpc ? { jsonrpc: '2.0', id: body.id, result } : result
      if (
        method === 'SendStreamingMessage' ||
        method === 'message/stream' ||
        path.endsWith('/message:stream')
      ) {
        const events = options.legacy
          ? [
              legacyTask(),
              {
                kind: 'status-update',
                taskId: 'task-1',
                contextId: 'context-1',
                status: { state: 'completed' },
                final: true,
              },
            ]
          : [
              { task: task() },
              {
                artifactUpdate: {
                  taskId: 'task-1',
                  contextId: 'context-1',
                  artifact: {
                    artifactId: 'answer',
                    parts: [{ text: '专家结果' }],
                  },
                  lastChunk: true,
                },
              },
              {
                statusUpdate: {
                  taskId: 'task-1',
                  contextId: 'context-1',
                  status: { state: 'TASK_STATE_COMPLETED' },
                },
              },
            ]
        const emittedEvents =
          options.holdStream || options.prematureEnd
            ? events.slice(0, 1)
            : events
        let wire = `: heartbeat\r\n\r\n${emittedEvents.map((event) => `data: ${JSON.stringify(envelope(event))}\r\n\r\n`).join('')}`
        if (options.streamError) {
          wire += rpc
            ? `data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32001, message: 'Task not found' } })}\n\n`
            : `event: error\ndata: ${JSON.stringify({ error: { code: 404, message: 'Task not found' } })}\n\n`
        }
        const bytes = new TextEncoder().encode(wire)
        return new Response(
          new ReadableStream({
            start(controller) {
              // Exercise SSE parsing across field and UTF-8 boundaries.
              for (let offset = 0; offset < bytes.length; offset += 7)
                controller.enqueue(bytes.slice(offset, offset + 7))
              if (!options.holdStream) controller.close()
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      const params = rpc ? body.params : body
      if (params?.id === 'missing') {
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          error: { code: -32001, message: 'Task not found' },
        })
      }
      const cancel =
        method === 'CancelTask' ||
        method === 'tasks/cancel' ||
        path.endsWith(':cancel')
      const queryCount = requests.filter(
        (entry) =>
          entry.body.method === 'GetTask' ||
          entry.body.method === 'tasks/get' ||
          entry.path.startsWith('/rest/tasks/'),
      ).length
      const nextState =
        options.taskStates?.[
          Math.min(queryCount, options.taskStates.length - 1)
        ]
      const result = options.legacy
        ? legacyTask(
            cancel
              ? 'canceled'
              : (nextState?.replace('TASK_STATE_', '').toLowerCase() ??
                  'working'),
          )
        : task(
            cancel
              ? 'TASK_STATE_CANCELED'
              : (nextState ?? options.taskState ?? 'TASK_STATE_WORKING'),
          )
      const send =
        method === 'SendMessage' ||
        method === 'message/send' ||
        path.endsWith('/message:send')
      if (send && options.messageOnly)
        return Response.json(
          envelope({
            message: {
              messageId: 'reply-1',
              contextId: 'message-context',
              role: 'ROLE_AGENT',
              parts: [{ text: 'Expert reply' }],
            },
          }),
        )
      return Response.json(
        envelope(send && !options.legacy ? { task: result } : result),
      )
    },
  })
  return { server, requests, baseUrl: server.url.origin }
}
