import { contextDigest } from '@browseros/harness-context/data'
import type { AdmissionPlanResolver } from '@browseros/harness-core/access/admission-resolver'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import {
  activeToolDispatch,
  type ToolExecutorDependencies,
  toolBoundaryRejection,
} from '@browseros/harness-core/tools/tool-executor'
import type {
  ToolRegistration,
  ToolRegistry,
} from '@browseros/harness-core/tools/tool-registry'
import { prepareToolSchema } from '@browseros/harness-core/tools/tool-schema'
import type { TurnMcpBinding } from '@browseros/harness-core-api/configuration'
import {
  MAX_TURN_MCP_TOOLS,
  MCP_REVISION,
  MCP_SERVER_ID,
} from '@browseros/harness-core-api/configuration-data'
import type { ExecutionContext } from '@browseros/harness-core-api/execution-context'
import { modelRecord } from '@browseros/harness-core-api/ports/model-data'
import type {
  ToolDescriptor,
  ToolInvocationIntent,
  ToolRegistrationReference,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  createMcpConnection,
  type McpFetch,
} from '@browseros/harness-mcp/clients/connection'
import { discoverMcpTools } from '@browseros/harness-mcp/tool-adapter/catalog'
import { createMcpTool } from '@browseros/harness-mcp/tool-adapter/execute'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { captureMcpCredential } from './resolve-mcp-credential'

type Setup = NativeLoopDriverDependencies['resolveTurnSetup']
type Audience = Parameters<typeof captureMcpCredential>[2]
type Connection = ReturnType<typeof createMcpConnection>

export const MCP_RESOURCE_NAMESPACE = 'mcp-tool'

interface ServerConfiguration extends Audience {
  readonly url: string
  /** 宿主审查后的原始工具名。远端 annotations 不改变效果。 */
  readonly readOnlyTools: readonly string[]
  /** 仅已发布代意外退出时通知。候选失败、计划换版和 owner 释放由调用方结算。 */
  readonly onInvalidated?: () => void
}

interface Generation {
  readonly connectionId: string
  readonly catalogRevision: string
  readonly scopeId: string
  readonly connection: Connection
  readonly credentials: NonNullable<ReturnType<typeof captureMcpCredential>>
  readonly registrations: ToolRegistration[]
  active: boolean
}

interface Server {
  readonly audience: Audience
  readonly endpoint: URL
  readonly allow: ReadonlySet<string>
  readonly onInvalidated?: () => void
  current?: Generation
  candidate?: Generation
  active: boolean
}

interface Entry {
  readonly server: Server
  readonly generation: Generation
  readonly descriptor: ToolDescriptor
}

function resource(reference: ToolRegistrationReference) {
  return {
    namespace: MCP_RESOURCE_NAMESPACE,
    resourceId: reference.registrationId,
  }
}

function sameOwner(
  owner: Audience,
  { principal, authorization }: Pick<Audience, 'principal' | 'authorization'>,
) {
  return (
    owner.principal.profileId === principal.profileId &&
    owner.principal.subjectId === principal.subjectId &&
    owner.authorization.scopeId === authorization.scopeId &&
    owner.authorization.policyRevision === authorization.policyRevision
  )
}

function bound(
  context: Pick<ExecutionContext, 'resources'>,
  reference: ToolRegistrationReference,
) {
  return context.resources.references.some(
    ({ namespace, resourceId }) =>
      namespace === MCP_RESOURCE_NAMESPACE &&
      resourceId === reference.registrationId,
  )
}

/** 静态与 Cordis 借用同一 owner、注册表和 Core 派发账本。 */
export function createOutboundMcpTools(options: {
  readonly hostEpoch: string
  readonly registry: ToolRegistry
  readonly scopes: Pick<ScopeRegistry, 'resolve'>
  readonly credentials: Parameters<typeof captureMcpCredential>[1]
  /** 必须是宿主批准的出站网络能力，负责实际目的地址策略。 */
  readonly fetch: McpFetch
  readonly allowLoopbackHttp?: boolean
}) {
  const { hostEpoch, registry, scopes, credentials } = options
  const dial = options.fetch
  const servers = new Map<string, Server>()
  const configuredRevisions = new Map<string, string>()
  const entries = new Map<string, Entry>()
  const pending = new Set<Promise<unknown>>()
  const generations = new Set<Generation>()
  let closeFailure: Error | undefined
  let open = true

  function track<T>(task: Promise<T>) {
    pending.add(task)
    void task.then(
      () => pending.delete(task),
      () => pending.delete(task),
    )
    return task
  }

  function retire(server: Server, generation: Generation) {
    if (!generation.active) return
    generation.active = false
    if (server.current === generation) delete server.current
    // candidate 保留到 refresh 退出，防止新发现越过原关闭顺序。
    for (const registration of generation.registrations) {
      entries.delete(registration.descriptor.reference.registrationId)
      registration.dispose()
    }
    // 已撤下但尚未退出的连接仍占 Host 容量。
    track(
      generation.connection.stop().then(
        () => {
          generations.delete(generation)
        },
        () => {
          closeFailure ??= new Error('MCP 连接关闭未确认')
        },
      ),
    )
  }

  function invalidate(server: Server, generation: Generation) {
    const published = server.current === generation
    retire(server, generation)
    if (published && server.active) server.onInvalidated?.()
  }

  /** 读取同一 owner 的当前注册。过期引用、已撤下凭据和连接一律不能作为可用目录。 */
  function inspect(server: Server) {
    const generation = server.current
    if (!open || !server.active || !generation) return null
    if (
      !generation.active ||
      !generation.credentials.isGranted() ||
      generation.registrations.some(({ descriptor }) => {
        const { reference } = descriptor
        return (
          entries.get(reference.registrationId)?.generation !== generation ||
          !registry.resolve(generation.scopeId, reference)
        )
      })
    ) {
      invalidate(server, generation)
      return null
    }
    return {
      catalogRevision: generation.catalogRevision,
      tools: generation.registrations.map(
        ({ descriptor }) => descriptor.reference.toolName,
      ),
    }
  }

  function remove(server: Server) {
    server.active = false
    if (server.current) retire(server, server.current)
    if (server.candidate) retire(server, server.candidate)
  }

  function lookup(
    reference: ToolRegistrationReference,
    context: Pick<
      ExecutionContext,
      'hostEpoch' | 'principal' | 'authorization' | 'resources'
    >,
  ) {
    const entry = entries.get(reference.registrationId)
    if (
      context.hostEpoch !== hostEpoch ||
      !entry ||
      entry.server.current !== entry.generation ||
      !entry.generation.active ||
      !entry.generation.credentials.isGranted() ||
      !sameOwner(entry.server.audience, context) ||
      !bound(context, reference) ||
      entry.descriptor.reference.revision !== reference.revision ||
      entry.descriptor.reference.toolName !== reference.toolName
    )
      return
    return entry
  }

  function captureDispatch(intent: ToolInvocationIntent) {
    const proof = activeToolDispatch(intent)
    if (!proof || intent.origin.source !== 'model') return
    const {
      context,
      descriptor: { reference },
      origin,
    } = intent
    const entry = lookup(reference, context)
    if (
      !entry ||
      intent.effects.length !== 1 ||
      intent.effects[0] !== 'read' ||
      intent.resources.length !== 1 ||
      intent.resources[0]?.namespace !== MCP_RESOURCE_NAMESPACE ||
      intent.resources[0]?.resourceId !== reference.registrationId
    )
      return
    const target = {
      hostEpoch,
      principal: context.principal,
      execution: origin.turn,
      resourceScopeId: context.resources.scopeId,
    }
    const owner = scopes.resolve(target)
    if (!owner) return
    const current = () =>
      !proof.signal.aborted &&
      scopes.resolve(target) === owner &&
      activeToolDispatch(intent) === proof &&
      lookup(reference, context) === entry
    return {
      isCurrent: current,
      revalidate: async (signal: AbortSignal) =>
        !signal.aborted && current() && (await proof.revalidate()) && current(),
      onSent: proof.markEntered,
    }
  }

  function publish(server: Server, generation: Generation) {
    const names = new Set(
      generation.registrations.map(
        ({ descriptor }) => descriptor.reference.toolName,
      ),
    )
    for (const other of servers.values()) {
      const current = other.current
      if (
        other === server ||
        !current?.credentials.isGranted() ||
        !sameOwner(other.audience, server.audience)
      )
        continue
      for (const { descriptor } of current.registrations) {
        if (names.has(descriptor.reference.toolName))
          throw new Error('MCP 公布名称冲突')
        names.add(descriptor.reference.toolName)
      }
    }
    if (names.size > MAX_TURN_MCP_TOOLS)
      throw new Error('MCP Turn 工具目录超出容量')
    if (server.current) retire(server, server.current)
    server.current = generation
    for (const { descriptor } of generation.registrations)
      entries.set(descriptor.reference.registrationId, {
        server,
        generation,
        descriptor,
      })
  }

  function refresh(server: Server, signal: AbortSignal) {
    if (!open || !server.active || server.candidate || generations.size >= 64)
      throw new Error('MCP Server 当前无法刷新')
    signal.throwIfAborted()
    const material = captureMcpCredential(
      hostEpoch,
      credentials,
      server.audience,
    )
    if (!material) throw new Error('MCP Server 缺少当前凭据授权')
    const connection = createMcpConnection({
      endpoint: server.endpoint,
      fetch: dial,
      authorize: material.authorize,
      // 已由本地撤下的代次仍可用原授权向同一目标发送一次会话清理。
      isAllowed: () => material.isGranted(),
      invalidate: () => invalidate(server, generation),
    })
    const generation: Generation = {
      connectionId: crypto.randomUUID(),
      catalogRevision: crypto.randomUUID(),
      scopeId: crypto.randomUUID(),
      registrations: [],
      active: true,
      credentials: material,
      connection,
    }
    generations.add(generation)
    server.candidate = generation
    return track(
      (async () => {
        try {
          const deadline = AbortSignal.any([
            signal,
            AbortSignal.timeout(10_000),
          ])
          await connection.connect(deadline)
          const definitions = await discoverMcpTools(
            connection,
            server.audience.server.serverId,
            server.allow,
            (input) => {
              const schema = modelRecord(JsonValueSchema.parse(input))
              const result = prepareToolSchema(schema, 'arguments')
              if (!result.ok) throw new Error('MCP 工具输入 Schema 不受支持')
              return schema
            },
            deadline,
          )
          // 先完成整个候选注册。出错不触碰仍有效的已发布代次。
          for (const definition of definitions) {
            generation.registrations.push(
              registry.register(
                {
                  scopeId: generation.scopeId,
                  namespace: MCP_RESOURCE_NAMESPACE,
                  ownerId: generation.connectionId,
                  revision: generation.catalogRevision,
                  toolName: definition.name,
                  description: definition.description,
                  inputSchema: definition.inputSchema,
                  outputSchema: { type: 'string' },
                  effects: ['read'],
                  requiredCapabilities: [],
                  schemaVersion: 1,
                  timeoutMs: 10_000,
                  concurrencyKey: null,
                  idempotency: 'none',
                },
                createMcpTool(
                  connection,
                  definition.rawName,
                  toolBoundaryRejection,
                  captureDispatch,
                ),
              ),
            )
          }
          deadline.throwIfAborted()
          if (
            !generation.active ||
            !open ||
            !server.active ||
            !material.isGranted()
          )
            throw new Error('MCP 候选代次失效')

          publish(server, generation)
        } catch {
          retire(server, generation)
          await generation.connection.stop()
          throw new Error('MCP 工具目录刷新失败')
        } finally {
          delete server.candidate
        }
      })(),
    )
  }

  return Object.freeze({
    hostEpoch,
    registry,
    /** 注册可信配置。刷新可重试，原连接不可通过重试静默替换。 */
    addServer(config: ServerConfiguration) {
      if (!open || servers.size >= 32)
        throw new Error('MCP Server 超出容量或已停止')
      const { serverId, serverRevision } = config.server
      const { profileId, subjectId } = config.principal
      const { scopeId, policyRevision } = config.authorization
      if (
        typeof serverId !== 'string' ||
        !MCP_SERVER_ID.test(serverId) ||
        typeof serverRevision !== 'string' ||
        !MCP_REVISION.test(serverRevision) ||
        [profileId, subjectId, scopeId, policyRevision].some(
          (value) => typeof value !== 'string' || !value.trim(),
        )
      )
        throw new Error('MCP Server 授权身份无效')
      let endpoint: URL
      try {
        endpoint = new URL(config.url)
      } catch {
        throw new Error('MCP Server 地址无效')
      }
      if (
        endpoint.username ||
        endpoint.password ||
        endpoint.hash ||
        endpoint.search ||
        (endpoint.protocol !== 'https:' &&
          !(
            options.allowLoopbackHttp &&
            endpoint.protocol === 'http:' &&
            endpoint.hostname === '127.0.0.1'
          ))
      )
        throw new Error('MCP Server 地址越界')
      const allow = new Set(config.readOnlyTools)
      if (
        !allow.size ||
        allow.size !== config.readOnlyTools.length ||
        allow.size > MAX_TURN_MCP_TOOLS ||
        [...allow].some(
          (name) =>
            typeof name !== 'string' ||
            !name ||
            name.includes('\0') ||
            Buffer.byteLength(name) > 256,
        )
      )
        throw new Error('MCP Server 只读白名单无效')
      const key = JSON.stringify([
        profileId,
        subjectId,
        scopeId,
        policyRevision,
        serverId,
      ])
      if (servers.has(key)) throw new Error('MCP Server 已注册')
      // 凭据按配置版本授权，撤下后也不能把同一版本改指另一端点。
      const revisionKey = JSON.stringify([key, serverRevision])
      const fingerprint = JSON.stringify([endpoint.href, [...allow].sort()])
      const previous = configuredRevisions.get(revisionKey)
      if (previous !== undefined && previous !== fingerprint)
        throw new Error('MCP Server 同版本配置冲突')
      if (previous === undefined && configuredRevisions.size >= 256)
        throw new Error('MCP Server 配置版本超出容量')
      configuredRevisions.set(revisionKey, fingerprint)
      const server: Server = {
        endpoint,
        allow,
        ...(config.onInvalidated && { onInvalidated: config.onInvalidated }),
        active: true,
        audience: {
          principal: { profileId, subjectId },
          authorization: { scopeId, policyRevision },
          server: { serverId, serverRevision },
        },
      }
      servers.set(key, server)
      return Object.freeze({
        inspect: () => inspect(server),
        refresh: (signal: AbortSignal) => refresh(server, signal),
        dispose() {
          if (servers.get(key) === server) {
            servers.delete(key)
            remove(server)
          }
        },
      })
    },
    bindAdmission(resolve: AdmissionPlanResolver): AdmissionPlanResolver {
      return async (request, signal) => {
        const result = await resolve(request, signal)
        if (
          !result.ok ||
          result.value.configuration.driver.kind !== 'native-loop'
        )
          return result
        signal.throwIfAborted()
        const { configuration, resources, authorization } = result.value
        const { mcp: _provided, ...driver } = result.value.configuration.driver
        const references = resources.references.filter(
          ({ namespace }) => namespace !== MCP_RESOURCE_NAMESPACE,
        )
        const mcp: TurnMcpBinding[] = []
        for (const server of servers.values()) {
          const generation = server.current
          if (
            !generation?.registrations.length ||
            !generation.credentials.isGranted() ||
            !sameOwner(server.audience, {
              principal: request.principal,
              authorization,
            })
          )
            continue
          const tools = generation.registrations.map(
            ({ descriptor }) => descriptor.reference,
          )
          references.push(...tools.map(resource))
          mcp.push({
            ...server.audience.server,
            connectionId: generation.connectionId,
            catalogRevision: generation.catalogRevision,
            tools,
          })
        }
        return {
          ok: true,
          value: {
            ...result.value,
            configuration: {
              ...configuration,
              driver: { ...driver, ...(mcp.length ? { mcp } : {}) },
            },
            resources: { ...resources, references },
          },
        }
      }
    },
    bindTurnSetup(resolve: Setup): Setup {
      return async (request, signal) => {
        const setup = await resolve(request, signal)
        signal.throwIfAborted()
        const bindings = request.configuration.driver.mcp
        if (
          !bindings ||
          (setup.assembly.tools.length && setup.assembly.toolChoice === 'none')
        )
          return setup
        const toolReferences = [...setup.toolReferences]
        const tools = [...setup.assembly.tools]
        const names = new Set(toolReferences.map(({ toolName }) => toolName))
        for (const binding of bindings) {
          for (const reference of binding.tools) {
            const entry = lookup(reference, request.context)
            if (
              !entry ||
              entry.generation.connectionId !== binding.connectionId ||
              entry.generation.catalogRevision !== binding.catalogRevision ||
              entry.server.audience.server.serverId !== binding.serverId ||
              entry.server.audience.server.serverRevision !==
                binding.serverRevision
            )
              continue
            if (
              names.has(reference.toolName) ||
              tools.some(
                ({ definition }) => definition.name === reference.toolName,
              )
            )
              throw new Error('MCP 工具与已有贡献重名')
            names.add(reference.toolName)
            const definition = {
              name: reference.toolName,
              description: entry.descriptor.description,
              inputSchema: entry.descriptor.inputSchema,
            }
            toolReferences.push(reference)
            tools.push({
              definition,
              source: {
                type: 'tool-definition',
                toolName: reference.toolName,
                revision: reference.revision,
                digest: contextDigest(definition),
              },
            })
          }
        }
        return {
          ...setup,
          toolReferences,
          assembly: {
            ...setup.assembly,
            tools,
            toolChoice: tools.length ? 'auto' : 'none',
          },
        }
      }
    },
    resolveScope: ((context, origin, reference) =>
      origin.source === 'model'
        ? lookup(reference, context)?.descriptor.scopeId
        : undefined) satisfies ToolExecutorDependencies['resolveScope'],
    resolveAction: ((descriptor, _args, context) =>
      lookup(descriptor.reference, context)
        ? { effects: ['read'], resources: [resource(descriptor.reference)] }
        : undefined) satisfies ToolExecutorDependencies['resolveAction'],
    stop() {
      open = false
      for (const server of servers.values()) remove(server)
      servers.clear()
      configuredRevisions.clear()
    },
    async drain() {
      while (pending.size) await Promise.allSettled(pending)
      if (closeFailure) throw closeFailure
    },
  })
}
