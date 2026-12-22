import { isDeepStrictEqual } from 'node:util'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import {
  type CredentialRef,
  type CredentialSource,
  MCP_CREDENTIAL_PURPOSE,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import type {
  McpDiscoverParams,
  McpListResult,
  McpServerView,
} from '@browseros/harness-protocol/app/mcp'
import { createOutboundMcpTools } from './mcp-tools'

type Tools = Parameters<typeof createOutboundMcpTools>[0]
type Server = {
  readonly serverId: string
  readonly serverRevision: string
  readonly name: string
  readonly url: string
  readonly readOnlyTools: readonly string[]
  readonly credentialRef: CredentialRef
  readonly canDiscover: boolean
}
export interface McpDirectoryOptions {
  readonly principal: ExecutionPrincipal
  readonly servers: readonly Server[]
  readonly credentialSource: CredentialSource
  readonly fetch: Tools['fetch']
  readonly valid: () => boolean
  readonly onRevoke: (revoke: () => void) => () => void
}
export const mcpListScope = {
  scopeId: 'native-mcp-list',
  policyRevision: '1',
} as const
export const mcpDiscoverScope = {
  scopeId: 'native-mcp-discovery',
  policyRevision: '1',
} as const

/** 发现只发布到专用作用域。没有执行路由获得此作用域，签名调用方也不能指定派发目标。 */
export function createMcpDirectory(
  props: Pick<Tools, 'hostEpoch' | 'scopes' | 'registry'>,
  options: McpDirectoryOptions,
) {
  const { hostEpoch } = props
  const { principal } = options
  const credentials = createCredentialResolver(
    hostEpoch,
    options.credentialSource,
  )
  const outbound = createOutboundMcpTools({
    ...props,
    credentials,
    fetch: options.fetch,
  })
  const listeners = new Set<() => void>()
  const lifetime = new AbortController()
  let release: (() => void) | undefined
  const enabled = () => !lifetime.signal.aborted && options.valid()
  function notify() {
    for (const listener of [...listeners]) listener()
  }
  function register(config: Server) {
    const { serverId, serverRevision, name, canDiscover } = config
    const audience = {
      principal,
      authorization: mcpDiscoverScope,
      server: { serverId, serverRevision },
      purpose: MCP_CREDENTIAL_PURPOSE,
    } as const
    const grant = credentials.grant(audience, config.credentialRef)
    let batch: string = crypto.randomUUID()
    let pending: Promise<void> | undefined
    let failure: 'failed' | 'invalidated' | null = null
    const remote = outbound.addServer({
      ...audience,
      url: config.url,
      readOnlyTools: config.readOnlyTools,
      onInvalidated() {
        if (!enabled()) return
        failure = 'invalidated'
        if (!pending) batch = crypto.randomUUID()
        notify()
      },
    })
    function snapshot(): McpServerView {
      const published = remote.inspect()
      return {
        serverId,
        serverRevision,
        name,
        batch,
        canDiscover,
        published,
        state: pending
          ? 'discovering'
          : (failure ?? (published ? 'published' : 'configured')),
      }
    }
    function discover(params: McpDiscoverParams) {
      if (
        !canDiscover ||
        pending ||
        !enabled() ||
        params.expectedBatch !== batch ||
        params.serverRevision !== serverRevision ||
        params.serverId !== serverId
      )
        return
      const accepted = crypto.randomUUID()
      batch = accepted
      failure = null
      // 接纳后由 Host 持有一次发现。关闭面板只释放观察，不能自动重发。
      pending = Promise.resolve()
        .then(() => remote.refresh(lifetime.signal))
        .then(
          () => {
            failure = remote.inspect() ? null : 'invalidated'
          },
          () => {
            failure = 'failed'
          },
        )
        .finally(() => {
          pending = undefined
          if (enabled()) notify()
        })
      notify()
      return {
        data: { ...params, batch: accepted },
        canDeliver: () => enabled() && batch === accepted,
      }
    }
    return {
      serverId,
      canDiscover,
      snapshot,
      discover,
      grant,
      dispose: remote.dispose,
      drain: () => pending,
    }
  }
  const rows = options.servers.map(register)
  function stop() {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    release?.()
    release = undefined
    for (const row of rows) {
      if (!options.valid()) row.grant.revoke()
      row.dispose()
    }
    outbound.stop()
    notify()
    listeners.clear()
  }
  function allowed(scope: PersistenceScope, write: boolean) {
    const policy = write ? mcpDiscoverScope : mcpListScope
    return (
      enabled() &&
      scope.hostEpoch === hostEpoch &&
      scope.access === (write ? 'write' : 'read') &&
      scope.authorization.scopeId === policy.scopeId &&
      scope.authorization.policyRevision === policy.policyRevision &&
      scope.principal.profileId === principal.profileId &&
      scope.principal.subjectId === principal.subjectId
    )
  }
  const snapshot = (): McpListResult => ({
    servers: rows.map((row) => row.snapshot()),
  })
  return {
    hostEpoch,
    enabled,
    outbound,
    canDiscover: () => enabled() && rows.some((row) => row.canDiscover),
    async start() {
      if (release || !enabled()) return
      try {
        release = options.onRevoke(stop)
      } catch {
        stop()
      }
    },
    stop,
    async drain() {
      await Promise.all(rows.map((row) => row.drain()))
      await outbound.drain()
      for (const row of rows) row.grant.revoke()
    },
    watch(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    list(scope: PersistenceScope) {
      if (!allowed(scope, false)) return
      const data = snapshot()
      return {
        data,
        canDeliver: () =>
          allowed(scope, false) && isDeepStrictEqual(data, snapshot()),
      }
    },
    discover(scope: PersistenceScope, params: McpDiscoverParams) {
      if (!allowed(scope, true)) return
      return rows
        .find((row) => row.serverId === params.serverId)
        ?.discover(params)
    },
  }
}
export type McpDirectory = ReturnType<typeof createMcpDirectory>
