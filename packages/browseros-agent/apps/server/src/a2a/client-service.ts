import { abortable, operationScope } from './abort'
import { boundedCardResponse, ValidatedAgentCardResolver } from './agent-card'
import {
  A2AClientError,
  A2AConfigurationError,
  normalizeA2AError,
} from './errors'
import {
  type A2ANetworkOptions,
  A2ANetworkPolicy,
  httpUrl,
} from './network-policy'
import {
  type AuthenticationHandler,
  type CallInterceptor,
  type Client,
  ClientFactory,
  createAuthenticatingFetchWithRetry,
  JsonRpcTransportFactory,
  RestTransportFactory,
} from './sdk/client'
import { LEGACY_HTTP_EXTENSION_HEADER } from './sdk/compat/v0_3'
import { A2A_VERSION_HEADER, HTTP_EXTENSION_HEADER } from './sdk/constants'
import type {
  AgentCard,
  CancelTaskRequest,
  GetTaskRequest,
  SendMessageRequest,
  StreamResponse,
} from './sdk/types'
import { TaskState } from './sdk/types'

export { A2AConfigurationError } from './errors'
export type A2AHttpProtocol = 'JSONRPC' | 'HTTP+JSON'
export interface RemoteExpertConfig {
  baseUrl: string
  /** Empty string means baseUrl is the complete card URL. */
  cardPath?: string
  preferredTransports?: A2AHttpProtocol[]
  legacyCompat?: boolean
  headers?: Record<string, string>
  extensions?: string[]
  /** Cross-origin permission, separate from the server private network allowlist. */
  allowedOrigins?: string[]
}
export interface A2AOperationOptions {
  signal?: AbortSignal
  timeoutMs?: number
}
export interface A2AConnectOptions extends A2AOperationOptions {
  authentication?: AuthenticationHandler
  interceptors?: CallInterceptor[]
}
export interface RemoteExpertConnection {
  card: AgentCard
  protocol: { binding: string; version: string }
  client: Client
}
export type A2ATarget = RemoteExpertConfig | RemoteExpertConnection
export interface A2AExecutionLog {
  requestId: string
  operation: string
  phase: 'started' | 'completed' | 'failed' | 'interrupted' | 'event'
  timestamp: number
  durationMs?: number
  code?: string
  eventType?: string
}
export interface A2AClientServiceOptions {
  fetchImpl?: typeof fetch
  network?: A2ANetworkOptions
  discoveryTimeoutMs?: number
  requestTimeoutMs?: number
  streamTimeoutMs?: number
  logger?: (record: A2AExecutionLog) => void
}

/** Business boundary shared by HTTP and harness; upstream SDK remains isolated. */
export class A2AClientService {
  private readonly network: A2ANetworkPolicy
  private readonly fetchImpl: typeof fetch
  constructor(private readonly options: A2AClientServiceOptions = {}) {
    this.network = new A2ANetworkPolicy(options.network)
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  discoverAgent(
    remote: RemoteExpertConfig,
    options: A2AConnectOptions = {},
  ): Promise<AgentCard> {
    return this.execute(
      'discoverAgent',
      options,
      this.options.discoveryTimeoutMs ?? 30_000,
      (signal) =>
        this.resolver(remote, options, signal).resolve(
          remote.baseUrl,
          remote.cardPath,
        ),
    )
  }

  createClient(
    remote: RemoteExpertConfig,
    options: A2AConnectOptions = {},
  ): Promise<RemoteExpertConnection> {
    return this.execute(
      'createClient',
      options,
      this.options.discoveryTimeoutMs ?? 30_000,
      async (signal) => {
        const resolver = this.resolver(remote, options, signal)
        const card = await resolver.resolve(remote.baseUrl, remote.cardPath)
        let supportedInterfaces = card.supportedInterfaces.filter(
          (iface) =>
            ['JSONRPC', 'HTTP+JSON'].includes(
              iface.protocolBinding.toUpperCase(),
            ) &&
            (iface.protocolVersion === '1.0' ||
              (remote.legacyCompat && iface.protocolVersion === '0.3')),
        )
        const v1 = supportedInterfaces.filter(
          (iface) => iface.protocolVersion === '1.0',
        )
        if (v1.length) supportedInterfaces = v1
        if (!supportedInterfaces.length)
          throw new A2AClientError(
            'A2A_NO_COMPATIBLE_PROTOCOL',
            'No compatible A2A HTTP binding/version',
            422,
          )
        // Do not capture the discovery deadline in a reusable transport.
        const remoteFetch = this.remoteFetch(remote, options)
        const legacyCompat = { enabled: remote.legacyCompat ?? false }
        const factory = new ClientFactory({
          transports: [
            new JsonRpcTransportFactory({
              fetchImpl: remoteFetch,
              legacyCompat,
            }),
            new RestTransportFactory({ fetchImpl: remoteFetch, legacyCompat }),
          ].map((transport) => ({
            protocolName: transport.protocolName,
            create: async (url, agentCard) => {
              this.destination(remote, url)
              await this.network.authorize(httpUrl(url), signal)
              return transport.create(url, agentCard)
            },
          })),
          preferredTransports: remote.preferredTransports,
          clientConfig: { interceptors: options.interceptors },
          cardResolver: { resolve: resolver.resolve.bind(resolver) },
        })
        const client = await factory.createFromAgentCard({
          ...card,
          supportedInterfaces,
        })
        return {
          card,
          client,
          protocol: {
            binding: client.transport.protocolName,
            version: client.protocolVersion,
          },
        }
      },
    )
  }

  /** Compatibility alias for existing callers. */
  connect(remote: RemoteExpertConfig, options?: A2AConnectOptions) {
    return this.createClient(remote, options)
  }

  sendMessage(
    target: A2ATarget,
    params: SendMessageRequest,
    options: A2AOperationOptions = {},
  ) {
    return this.execute(
      'sendMessage',
      options,
      this.options.requestTimeoutMs ?? 60_000,
      async (signal) => {
        const { client } = await this.connection(target, signal)
        return client.sendMessage(params, { signal })
      },
    )
  }

  getTask(
    target: A2ATarget,
    params: GetTaskRequest,
    options: A2AOperationOptions = {},
  ) {
    return this.execute(
      'getTask',
      options,
      this.options.requestTimeoutMs ?? 60_000,
      async (signal) => {
        const { client } = await this.connection(target, signal)
        return client.getTask(params, { signal })
      },
    )
  }

  cancelTask(
    target: A2ATarget,
    params: CancelTaskRequest,
    options: A2AOperationOptions = {},
  ) {
    return this.execute(
      'cancelTask',
      options,
      this.options.requestTimeoutMs ?? 60_000,
      async (signal) => {
        const { client } = await this.connection(target, signal)
        return client.cancelTask(params, { signal })
      },
    )
  }

  async *sendMessageStream(
    target: A2ATarget,
    params: SendMessageRequest,
    options: A2AOperationOptions = {},
  ): AsyncGenerator<StreamResponse> {
    const scope = operationScope(
      options.timeoutMs ?? this.options.streamTimeoutMs ?? 300_000,
      options.signal,
    )
    const record = {
      requestId: crypto.randomUUID(),
      operation: 'sendMessageStream',
      timestamp: Date.now(),
    }
    let completed = false
    let failed = false
    let iterator: AsyncGenerator<StreamResponse> | undefined
    let expectsTerminalState = false
    let receivedTask = false
    let canEnd = false
    this.log({ ...record, phase: 'started' })
    try {
      scope.signal.throwIfAborted()
      const connection = await abortable(
        this.connection(target, scope.signal),
        scope.signal,
      )
      const { client } = connection
      // Non-streaming experts produce one fallback event and may return a working Task.
      // Streaming experts must end with a Message or a terminal/interrupted Task state.
      expectsTerminalState = connection.card.capabilities?.streaming ?? false
      iterator = client.sendMessageStream(params, { signal: scope.signal })
      while (true) {
        const next = await abortable(iterator.next(), scope.signal)
        if (next.done) break
        const payload = next.value.payload
        if (payload?.$case === 'task' || payload?.$case === 'statusUpdate') {
          receivedTask = true
          const state = payload.value.status?.state
          canEnd =
            state != null &&
            [
              TaskState.TASK_STATE_COMPLETED,
              TaskState.TASK_STATE_FAILED,
              TaskState.TASK_STATE_CANCELED,
              TaskState.TASK_STATE_REJECTED,
              TaskState.TASK_STATE_INPUT_REQUIRED,
              TaskState.TASK_STATE_AUTH_REQUIRED,
            ].includes(state)
        } else if (payload?.$case === 'message' && !receivedTask) canEnd = true
        this.log({
          ...record,
          phase: 'event',
          eventType: next.value.payload?.$case,
        })
        yield next.value
      }
      if (expectsTerminalState && !canEnd)
        throw new A2AClientError(
          'A2A_STREAM_INTERRUPTED',
          'Remote A2A stream ended before a final task state',
        )
      completed = true
      this.log({
        ...record,
        phase: 'completed',
        durationMs: Date.now() - record.timestamp,
      })
    } catch (error) {
      failed = true
      const normalized = normalizeA2AError(error, scope.signal)
      this.log({
        ...record,
        phase: 'failed',
        code: normalized.code,
        durationMs: Date.now() - record.timestamp,
      })
      throw normalized
    } finally {
      scope.close()
      if (!completed && !failed)
        this.log({
          ...record,
          phase: 'interrupted',
          durationMs: Date.now() - record.timestamp,
        })
      void iterator?.return(undefined).catch(() => {})
    }
  }

  private connection(target: A2ATarget, signal: AbortSignal) {
    return 'client' in target
      ? Promise.resolve(target)
      : this.createClient(target, { signal })
  }

  private destination(remote: RemoteExpertConfig, input: RequestInfo | URL) {
    const base = httpUrl(remote.baseUrl)
    const url = httpUrl(input instanceof Request ? input.url : String(input))
    const origins = new Set([
      base.origin,
      ...(remote.allowedOrigins ?? []).map((origin) => httpUrl(origin).origin),
    ])
    if (!origins.has(url.origin))
      throw new A2AConfigurationError(
        'A2A destination origin requires explicit allowedOrigins',
        'A2A_ORIGIN_BLOCKED',
        403,
      )
    return url
  }

  private remoteFetch(
    remote: RemoteExpertConfig,
    options: A2AConnectOptions,
    discoverySignal?: AbortSignal,
  ): typeof fetch {
    httpUrl(remote.baseUrl)
    const checkedFetch = (async (input, init) => {
      const url = this.destination(remote, input)
      if (!init?.signal)
        throw new A2AConfigurationError(
          'A2A transport requires a cancellation signal',
        )
      return this.network.fetch(this.fetchImpl, url, init, init.signal)
    }) as typeof fetch
    const authenticated = options.authentication
      ? createAuthenticatingFetchWithRetry(checkedFetch, options.authentication)
      : checkedFetch
    return (async (input, init) => {
      this.destination(remote, input)
      const headers = new Headers(remote.headers)
      new Headers(init?.headers).forEach((value, key) => {
        headers.set(key, value)
      })
      if (remote.extensions?.length) {
        const key =
          headers.get(A2A_VERSION_HEADER) === '0.3'
            ? LEGACY_HTTP_EXTENSION_HEADER
            : HTTP_EXTENSION_HEADER
        if (!headers.has(key)) headers.set(key, remote.extensions.join(','))
      }
      const timeout = headers.get('Accept')?.includes('text/event-stream')
        ? (this.options.streamTimeoutMs ?? 300_000)
        : (this.options.requestTimeoutMs ?? 60_000)
      const scope =
        discoverySignal || init?.signal ? undefined : operationScope(timeout)
      const signals = [
        discoverySignal,
        options.signal,
        init?.signal,
        scope?.signal,
      ].filter((signal): signal is AbortSignal => signal != null)
      const signal = AbortSignal.any(signals)
      try {
        signal.throwIfAborted()
        const response = await abortable(
          authenticated(input, { ...init, headers, signal }),
          signal,
        )
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel()
          throw new A2AClientError(
            'A2A_AUTHENTICATION_FAILED',
            'Remote A2A authentication failed',
            401,
          )
        }
        if (scope && response.body)
          return deadlineResponse(response, scope, signal)
        scope?.close()
        return response
      } catch (error) {
        const normalized = normalizeA2AError(error, signal)
        scope?.close()
        throw normalized
      }
    }) as typeof fetch
  }

  private resolver(
    remote: RemoteExpertConfig,
    options: A2AConnectOptions,
    signal: AbortSignal,
  ) {
    const remoteFetch = this.remoteFetch(remote, options, signal)
    return new ValidatedAgentCardResolver({
      legacyCompat: { enabled: remote.legacyCompat ?? false },
      fetchImpl: (async (input, init) =>
        boundedCardResponse(await remoteFetch(input, init))) as typeof fetch,
    })
  }

  private async execute<T>(
    operation: string,
    options: A2AOperationOptions,
    defaultTimeout: number,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const scope = operationScope(
      options.timeoutMs ?? defaultTimeout,
      options.signal,
    )
    const record = {
      requestId: crypto.randomUUID(),
      operation,
      timestamp: Date.now(),
    }
    this.log({ ...record, phase: 'started' })
    try {
      scope.signal.throwIfAborted()
      const result = await abortable(work(scope.signal), scope.signal)
      this.log({
        ...record,
        phase: 'completed',
        durationMs: Date.now() - record.timestamp,
      })
      return result
    } catch (error) {
      const normalized = normalizeA2AError(error, scope.signal)
      this.log({
        ...record,
        phase: 'failed',
        code: normalized.code,
        durationMs: Date.now() - record.timestamp,
      })
      throw normalized
    } finally {
      scope.close()
    }
  }

  private log(record: A2AExecutionLog) {
    try {
      this.options.logger?.(record)
    } catch {}
  }
}

function deadlineResponse(
  response: Response,
  scope: ReturnType<typeof operationScope>,
  signal: AbortSignal,
) {
  const reader = response.body?.getReader()
  if (!reader) {
    scope.close()
    return response
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await abortable(reader.read(), signal)
        if (chunk.done) {
          scope.close()
          controller.close()
        } else controller.enqueue(chunk.value)
      } catch (error) {
        const normalized = normalizeA2AError(error, signal)
        scope.close()
        void reader.cancel().catch(() => {})
        controller.error(normalized)
      }
    },
    async cancel(reason) {
      scope.close()
      await reader.cancel(reason).catch(() => {})
    },
  })
  return new Response(body, {
    status: response.status,
    headers: response.headers,
  })
}
