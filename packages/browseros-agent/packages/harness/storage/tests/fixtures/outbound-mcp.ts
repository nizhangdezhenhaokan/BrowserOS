/** 双装配共用真实 HTTP 对端、凭据和原 Native Loop 接线。 */
import { Database } from 'bun:sqlite'
import type { TurnMcpBinding } from '@browseros/harness-core-api/configuration'
import type { ModelService } from '@browseros/harness-core-api/ports/model'
import {
  type CredentialSource,
  credentialRef,
  MCP_CREDENTIAL_PURPOSE,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import {
  createOutboundMcpTools,
  MCP_RESOURCE_NAMESPACE,
} from '../../../boot/src/factories/mcp-tools'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import { scope } from './core-sqlite-harness'
import { loopFixture } from './native-loop'

export const remoteTool = 'read.note'
export const mcpTool = 'mcp__notes__read_note_6a5150816f4c'

export function readMcpBinding(
  path: string,
  turnId: string,
): readonly TurnMcpBinding[] {
  using db = new Database(path, { readonly: true })
  const row = db
    .query<{ binding: string | null }, [string]>(`
    SELECT json_extract(admission_json, '$.configuration.driver.mcp') AS binding
    FROM harness_admissions WHERE json_extract(admission_json, '$.receipt.turnId') = ?
  `)
    .get(turnId)
  if (!row) throw new Error('独立连接未读到 Turn 接纳')
  return row.binding ? JSON.parse(row.binding) : []
}

export function readMcpCalls(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<
      { snapshot_json: string; dispatch_claimed: number; turn_id: string },
      [string]
    >(`
    SELECT snapshot_json, dispatch_claimed, turn_id FROM harness_tool_invocations
    WHERE json_extract(snapshot_json, '$.intent.descriptor.reference.toolName') = ?1
      OR json_extract(snapshot_json, '$.tool.toolName') = ?1
  `)
    .all(mcpTool)
    .map(({ snapshot_json, dispatch_claimed, turn_id }) => ({
      snapshot: JSON.parse(snapshot_json),
      claimed: dispatch_claimed,
      turnId: turn_id,
    }))
}

export function createMcpFixtureServer(
  key: string,
  onCall: (name: string, args: unknown) => unknown,
  tls?: { cert: string; key: string },
) {
  let bad:
    | 'duplicate'
    | 'cursor'
    | 'schema'
    | 'denied'
    | 'redirect'
    | 'expired'
    | undefined
  let generation = 0
  let calls = 0
  let deleted = 0
  let errorReply = false
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>()
  let pages = 0
  let offRoute = 0
  let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined
  let watch = false
  let closedStreams = 0
  const sessions = new Map<string, number>()
  const enc = new TextEncoder()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    ...(tls && { tls }),
    async fetch(req): Promise<Response> {
      if (new URL(req.url).pathname !== '/mcp') offRoute++
      if (
        new URL(req.url).pathname !== '/mcp' ||
        req.headers.get('authorization') !== `Bearer ${key}`
      )
        return new Response(null, { status: 401 })
      const session = req.headers.get('mcp-session-id') ?? ''
      const revision = sessions.get(session)
      if (req.method === 'DELETE') {
        if (!sessions.delete(session))
          return new Response(null, { status: 404 })
        deleted++
        return new Response(null, { status: 204 })
      }
      if (req.method === 'GET') return watchResponse(session)
      return post(req, revision)
    },
  })

  async function list(
    revision: number,
    cursor: string | undefined,
    result: (payload: unknown) => Response,
  ) {
    pages++
    if (gate) await gate.promise
    if (bad === 'denied' || bad === 'expired')
      return new Response(null, { status: bad === 'denied' ? 401 : 404 })
    if (bad === 'redirect')
      return Response.redirect(new URL('/private', server.url), 307)
    const tool = {
      name: remoteTool,
      description: `Note revision ${revision}`,
      inputSchema: {
        type: 'object',
        properties: { note: { type: 'string' } },
        required: ['note'],
        additionalProperties: false,
      },
    }
    const hidden = {
      ...tool,
      name: 'hidden',
      annotations: { readOnlyHint: true },
    }
    if (bad === 'duplicate') return result({ tools: [tool, tool] })
    if (bad === 'schema')
      return result({
        tools: [{ ...tool, inputSchema: { type: 'object', $ref: 'remote' } }],
      })
    if (bad === 'cursor') return result({ tools: [], nextCursor: 'repeat' })
    return cursor
      ? result({ tools: [hidden] })
      : result({ tools: [tool], nextCursor: 'next' })
  }
  async function post(req: Request, revision: number | undefined) {
    const { id, method, params } = (await req.json()) as {
      id?: number
      method: string
      params?: { cursor?: string; name?: string; arguments?: unknown }
    }
    const result = (payload: unknown, headers?: Record<string, string>) =>
      Response.json(
        { jsonrpc: '2.0', id, result: payload },
        headers ? { headers } : undefined,
      )
    if (method === 'initialize') {
      const id = crypto.randomUUID()
      sessions.set(id, ++generation)
      return result(
        {
          protocolVersion: '2025-11-25',
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'mcp-fixture', version: '1' },
        },
        { 'mcp-session-id': id },
      )
    }
    if (!revision) return new Response(null, { status: 404 })
    if (
      method === 'notifications/initialized' ||
      method === 'notifications/cancelled'
    )
      return new Response(null, { status: 202 })
    if (method === 'tools/list') {
      return list(revision, params?.cursor, result)
    }
    if (method === 'tools/call') {
      calls++
      const observed = await onCall(params?.name ?? '', params?.arguments)
      if (observed === 'unknown') {
        // 对端已接受调用，随后断开，客户端没有收到 JSON-RPC 结果。
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(enc.encode('{"jsonrpc":"2.0",'))
              controller.close()
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        )
      }
      const payload = errorReply
        ? {
            isError: true,
            content: [{ type: 'text', text: 'private remote failure' }],
          }
        : { content: [{ type: 'text', text: `note from ${revision}` }] }
      const frame = JSON.stringify({ jsonrpc: '2.0', id, result: payload })
      return new Response(`data: ${frame}\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    return new Response(null, { status: 405 })
  }

  function watchResponse(session: string) {
    if (!watch) return new Response(null, { status: 405 })
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          streams.set(session, controller)
          controller.enqueue(enc.encode(': waiting\n\n'))
        },
        cancel() {
          streams.delete(session)
          closedStreams++
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  }

  return {
    endpoint: new URL('/mcp', server.url).href,
    calls: () => calls,
    deleted: () => deleted,
    bad: (value: typeof bad) => {
      bad = value
    },
    errorReply: () => {
      errorReply = true
    },
    enableWatch: () => {
      watch = true
    },
    sendChanged() {
      const current = [...streams.values()].at(-1)
      current?.enqueue(
        enc.encode(
          'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
        ),
      )
      return !!current
    },
    watching: () => streams.size > 0,
    streams: () => streams.size,
    disconnect() {
      for (const [key, controller] of streams) {
        controller.close()
        streams.delete(key)
        closedStreams++
      }
    },
    hold() {
      gate = Promise.withResolvers<void>()
    },
    release() {
      gate?.resolve()
      gate = undefined
    },
    pages: () => pages,
    offRoute: () => offRoute,
    initialized: () => generation,
    closedStreams: () => closedStreams,
    stop: () => {
      gate?.resolve()
      return server.stop(true)
    },
  }
}

export function mcpLoopFixture(
  path: string,
  model: ModelService,
  hostEpoch: string,
  composition: 'static' | 'cordis',
  endpoint: string,
  key: string,
  controls: {
    readonly readCredential?: CredentialSource
    readonly policyAllowed?: () => boolean
    /** 独立 Host 在同一 Turn 并用专家与 MCP 工具。 */
    readonly bindTurnSetup?: NonNullable<Parameters<typeof loopFixture>[9]>
  } = {},
) {
  const scopes = createScopeRegistry(hostEpoch)
  const owner = scope(hostEpoch, 'write')
  let outboundMcp: ReturnType<typeof createOutboundMcpTools>
  const fixture = loopFixture(
    path,
    model,
    true,
    undefined,
    hostEpoch,
    composition === 'static' ? 'static' : 'plugin',
    undefined,
    undefined,
    scopes,
    (base, descriptor) => {
      const resolve = outboundMcp.bindTurnSetup(async (request, signal) => {
        const setup = await base(request, signal)
        return {
          ...setup,
          assembly: {
            ...setup.assembly,
            limits: { ...setup.assembly.limits, maxTools: 2 },
          },
        }
      })
      return controls.bindTurnSetup?.(resolve, descriptor) ?? resolve
    },
  )
  const credentials = createCredentialResolver(
    hostEpoch,
    controls.readCredential ?? (async () => ({ key, revision: 'material-1' })),
  )
  outboundMcp = createOutboundMcpTools({
    hostEpoch,
    scopes,
    registry: fixture.tool.registry,
    credentials,
    allowLoopbackHttp: true,
    fetch: (url, init) => fetch(url, init),
  })
  const audience = {
    principal: owner.principal,
    authorization: owner.authorization,
    server: { serverId: 'notes', serverRevision: 'server-1' },
    purpose: MCP_CREDENTIAL_PURPOSE,
  } as const
  const grant = credentials.grant(audience, credentialRef('TEST_MCP_KEY'))
  const remote = outboundMcp.addServer({
    ...audience,
    url: endpoint,
    readOnlyTools: [remoteTool],
  })
  const tools = fixture.options.tools
  if (!tools) throw new Error('MCP 夹具缺少原执行器')
  const readMcpPolicy = createReadCurrentToolPolicy({
    hostEpoch,
    now: Date.now,
    scopes,
    async readOwnerPolicy(_live, { binding, intent }) {
      if (controls.policyAllowed?.() === false) return null
      return {
        binding,
        policyRevision: intent.context.authorization.policyRevision,
        active: true,
        expiresAt: null,
        limits: { readOnly: true, effects: ['read'], capabilities: [] },
        approval: null,
        resourceGrants: intent.context.resources.references
          .filter(({ namespace }) => namespace === MCP_RESOURCE_NAMESPACE)
          .map((resource) => ({
            resource,
            resourceScopeId: binding.resourceScopeId,
            active: true,
            expiresAt: null,
          })),
      }
    },
  })
  return {
    fixture,
    outboundMcp,
    remote,
    grant,
    credentials,
    audience,
    bootstrap: {
      ...fixture.options,
      outboundMcp,
      tools: {
        ...tools,
        readCurrent: ((request) =>
          request.intent.descriptor.namespace === MCP_RESOURCE_NAMESPACE
            ? readMcpPolicy(request)
            : tools.readCurrent(request)) satisfies typeof tools.readCurrent,
      },
    },
  }
}
