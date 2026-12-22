/** 静态与 Cordis 借用同一实际 HTTPS Card 端点及 SQLite 证据。 */

import { Database } from 'bun:sqlite'
import { fileURLToPath } from 'node:url'
import type { TurnExpertBinding } from '@browseros/harness-core-api/configuration'
import {
  EXPERT_TASK_PURPOSE,
  type ExpertTaskAction,
  type ExpertTaskRoute,
  type RemoteTaskBinding,
} from '@browseros/harness-core-api/ports/expert-task'
import {
  type CredentialSource,
  credentialRef,
  EXPERT_DISCOVERY_PURPOSE,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import { A2ANetworkPolicy } from '@browseros/harness-experts/a2a-client/network-policy'
import {
  createExpertCatalog,
  EXPERT_RESOURCE_NAMESPACE,
  type ExpertAccess,
} from '@browseros/harness-experts/registry/catalog'
import { EXPERT_TASK_NAMESPACE } from '@browseros/harness-experts/tools/expert-tasks'
import { LIST_EXPERT_AGENTS } from '@browseros/harness-experts/tools/list-expert-agents'
import { bindExpertCatalog } from '../../../boot/src/factories/expert-catalog'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import {
  createExpertDiscoveryCredential,
  createExpertTaskCredential,
} from '../../../boot/src/factories/resolve-expert-credential'
import { scope } from './core-sqlite-harness'
import type { loopFixture } from './native-loop'

export const expertTool = LIST_EXPERT_AGENTS
export const expertId = 'fixture-expert'

export function readExpertBinding(
  path: string,
  turnId: string,
): TurnExpertBinding | undefined {
  using db = new Database(path, { readonly: true })
  const row = db
    .query<{ binding: string | null }, [string]>(`
    SELECT json_extract(admission_json, '$.configuration.driver.experts') AS binding
    FROM harness_admissions WHERE json_extract(admission_json, '$.receipt.turnId') = ?
  `)
    .get(turnId)
  if (!row) throw new Error('未找到专家接纳事实')
  return row.binding ? JSON.parse(row.binding) : undefined
}

export function readExpertTools(path: string, turnId: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<
      { snapshot_json: string; dispatch_claimed: number },
      [string, string]
    >(`
    SELECT snapshot_json, dispatch_claimed FROM harness_tool_invocations
    WHERE turn_id = ? AND json_extract(snapshot_json, '$.tool.toolName') = ?
  `)
    .all(turnId, expertTool)
    .map(({ snapshot_json, dispatch_claimed }) => ({
      snapshot: JSON.parse(snapshot_json),
      claimed: dispatch_claimed,
    }))
}

export function readExpertTaskBindings(
  path: string,
): readonly RemoteTaskBinding[] {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ binding_json: string }, []>(
      'SELECT binding_json FROM harness_expert_tasks ORDER BY rowid',
    )
    .all()
    .map(({ binding_json }) => JSON.parse(binding_json))
}

export async function createExpertFixtureServer(
  key: string,
  task?: (request: Request) => Promise<Response>,
  hostname: 'expert.test' | '127.0.0.1' = 'expert.test',
) {
  const fixtures = new URL(
    '../../../../../apps/server/tests/__fixtures__/a2a-tls/',
    import.meta.url,
  )
  const caPath = fileURLToPath(
    new URL(
      hostname === 'expert.test' ? 'test-cert.pem' : 'test-loopback-cert.pem',
      fixtures,
    ),
  )
  const ca = await Bun.file(caPath).text()
  const privateKey = await Bun.file(new URL('test-key.pem', fixtures)).text()
  let version = 'first'
  let invalid = false
  let calls = 0
  let nonDiscovery = 0
  let authenticated = 0
  let pendingCard: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: ca, key: privateKey },
    async fetch(request, serving): Promise<Response> {
      const url = new URL(request.url)
      if (task && url.pathname === '/tasks' && request.method === 'POST') {
        nonDiscovery++
        if (
          request.headers.get('host') !== `${hostname}:${serving.port}` ||
          request.headers.get('A2A-Version') !== '1.0'
        )
          return new Response(null, { status: 400 })
        return task(request)
      }
      if (
        request.method !== 'GET' ||
        url.pathname !== '/.well-known/agent-card.json'
      ) {
        nonDiscovery++
        return new Response(null, { status: 405 })
      }
      calls++
      if (
        request.headers.get('host') !== `${hostname}:${serving.port}` ||
        request.headers.get('A2A-Version') !== '1.0' ||
        request.headers.get('authorization') !== `Bearer ${key}`
      )
        return new Response(null, { status: 401 })
      authenticated++
      if (pendingCard) {
        // 只对故意暂缓的测试响应留出余量，由 Host 的 12 秒整批期限决定成败。
        serving.timeout(request, 20)
        await pendingCard.promise
      }
      if (invalid) return Response.json({ name: 'invalid candidate' })
      return Response.json({
        name: `Expert ${version}`,
        version: '1',
        description: 'Read reports',
        capabilities: { streaming: false },
        supportedInterfaces: [
          {
            url: `https://${hostname}:${serving.port}/tasks`,
            protocolBinding: 'JSONRPC',
            protocolVersion: '1.0',
            ...(task ? { tenant: 'fixture-tenant' } : {}),
          },
        ],
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        skills: [
          {
            id: 'read',
            name: 'Read',
            description: 'Summarize',
            tags: ['read'],
          },
        ],
        securitySchemes: { token: { privateField: 'private-card-metadata' } },
        ignoredMetadata: { key },
      })
    },
  })
  const origin = `https://${hostname}:${server.port}`
  return {
    ca,
    caPath,
    key,
    cardUrl: `${origin}/.well-known/agent-card.json`,
    calls: () => calls,
    nonDiscovery: () => nonDiscovery,
    authenticated: () => authenticated,
    update(next: string) {
      version = next
    },
    invalid(on: boolean) {
      invalid = on
    },
    holdDiscovery() {
      if (pendingCard) throw new Error('已有暂缓中的 Card')
      const held = Promise.withResolvers<void>()
      pendingCard = held
      return () => {
        if (pendingCard === held) pendingCard = undefined
        held.resolve()
      }
    },
    stop() {
      pendingCard?.resolve()
      return server.stop(true)
    },
  }
}

type Loop = ReturnType<typeof loopFixture>

/** 两种目录装配共用真实工具授权与原执行资源检查。 */
export function expertFixturePolicy(
  fixture: Loop,
  controls: {
    readonly policyAllowed?: () => boolean
    readonly tasks?: { readonly needsApproval?: boolean }
  } = {},
) {
  const { hostEpoch } = fixture.options
  return createReadCurrentToolPolicy({
    hostEpoch,
    scopes: fixture.scopes,
    now: Date.now,
    async readOwnerPolicy(_live, { binding, intent }) {
      if (controls.policyAllowed?.() === false) return null
      const effects = intent.effects
      const readOnly = effects.every((effect) => effect === 'read')
      return {
        binding,
        policyRevision: intent.context.authorization.policyRevision,
        active: true,
        expiresAt: null,
        limits: { readOnly, effects, capabilities: [] },
        approval:
          !readOnly && controls.tasks?.needsApproval
            ? {
                reason: '端到端专家任务测试',
                argumentsSummary: '专家任务',
                resourceScopeSummary: '当前 Thread',
                expiresAt: intent.deadlineAt,
              }
            : null,
        resourceGrants: intent.context.resources.references
          .filter(
            ({ namespace }) =>
              namespace === EXPERT_RESOURCE_NAMESPACE ||
              (controls.tasks && namespace === EXPERT_TASK_NAMESPACE),
          )
          .map((resource) => ({
            resource,
            resourceScopeId: binding.resourceScopeId,
            active: true,
            expiresAt: null,
          })),
      }
    },
  })
}

export function attachFixtureExperts(
  fixture: Loop,
  bootstrap: Loop['options'],
  connection: Pick<
    Awaited<ReturnType<typeof createExpertFixtureServer>>,
    'cardUrl' | 'ca' | 'key'
  >,
  controls: {
    readonly canRead?: () => boolean
    readonly policyAllowed?: () => boolean
    readonly other?: ExpertAccess
    readonly credentialSource?: CredentialSource
    readonly tasks?: {
      readonly key: string
      readonly isAllowed?: (
        route: ExpertTaskRoute,
        action: ExpertTaskAction,
      ) => boolean
      readonly needsApproval?: boolean
    }
    readonly lookup?: () => Promise<{ address: string; family: number }[]>
  } = {},
) {
  const { hostEpoch, tools } = bootstrap
  if (!tools) throw new Error('缺少工具执行装配')
  const owner = scope(hostEpoch, 'write')
  const config = {
    expertId,
    configRevision: 'conf-1',
    cardUrl: connection.cardUrl,
    authentication: 'bearer',
    endpoints: [new URL('/tasks', connection.cardUrl).href],
  } as const
  const credential = createCredentialResolver(
    hostEpoch,
    controls.credentialSource ??
      (async (reference) => ({
        key:
          reference === 'A2A_FIXTURE_KEY'
            ? connection.key
            : (controls.tasks?.key ?? connection.key),
        revision: 'key-1',
      })),
  )
  const grantFor = (access: ExpertAccess) =>
    credential.grant(
      {
        ...access,
        expert: config,
        purpose: EXPERT_DISCOVERY_PURPOSE,
      },
      credentialRef('A2A_FIXTURE_KEY'),
    )
  const grant = grantFor(owner)
  if (controls.other) grantFor(controls.other)
  const taskGrants = new Map<ExpertTaskAction, () => void>()
  if (controls.tasks) {
    for (const action of ['send', 'read', 'cancel'] as const) {
      const registration = credential.grant(
        {
          ...owner,
          expert: config,
          purpose: EXPERT_TASK_PURPOSE[action],
        },
        credentialRef(`A2A_FIXTURE_TASK_${action}`),
      )
      taskGrants.set(action, registration.revoke)
    }
  }
  const matches = (left: ExpertAccess, right: ExpertAccess) =>
    left.principal.profileId === right.principal.profileId &&
    left.principal.subjectId === right.principal.subjectId &&
    left.authorization.scopeId === right.authorization.scopeId &&
    left.authorization.policyRevision === right.authorization.policyRevision
  const accessAllowed = (access: ExpertAccess) =>
    matches(access, owner) ||
    !!(controls.other && matches(access, controls.other))
  const network = new A2ANetworkPolicy({
    allowedPrivateHosts: ['expert.test'],
    lookup:
      controls.lookup ?? (async () => [{ address: '127.0.0.1', family: 4 }]),
  })
  const pinnedFetch = (async (input, init) => {
    const tls = init && 'tls' in init ? init.tls : undefined
    return fetch(input, { ...init, tls: { ...tls, ca: connection.ca } })
  }) as typeof fetch
  const catalog = createExpertCatalog({
    hostEpoch,
    canPublish: accessAllowed,
    isAllowed: (access) =>
      accessAllowed(access) && controls.canRead?.() !== false,
    discovery: {
      network,
      fetch: pinnedFetch,
      isAllowed: accessAllowed,
      credential: createExpertDiscoveryCredential(hostEpoch, credential),
    },
  })
  const experts = bindExpertCatalog(
    catalog,
    fixture.tool.registry,
    fixture.scopes,
    Date.now,
  )
  const expertPolicy = expertFixturePolicy(fixture, controls)
  return {
    experts,
    catalog,
    owner,
    config,
    grant,
    revokeTask: (action: ExpertTaskAction) => taskGrants.get(action)?.(),
    refresh: (signal: AbortSignal) => catalog.refresh(owner, [config], signal),
    bootstrap: {
      ...bootstrap,
      experts,
      ...(controls.tasks && bootstrap.core.resolveAdmissionPlan
        ? {
            core: {
              ...bootstrap.core,
              resolveAdmissionPlan: (async (request, signal) => {
                const result = await bootstrap.core.resolveAdmissionPlan?.(
                  request,
                  signal,
                )
                if (!result) throw new Error('缺少接纳解析')
                return result.ok
                  ? {
                      ok: true,
                      value: {
                        ...result.value,
                        authorization: {
                          ...result.value.authorization,
                          readOnly: false,
                        },
                        budget: {
                          ...result.value.budget,
                          accountId: request.execution.turnId,
                        },
                      },
                    }
                  : result
              }) satisfies NonNullable<
                typeof bootstrap.core.resolveAdmissionPlan
              >,
            },
          }
        : {}),
      ...(controls.tasks
        ? {
            expertTasks: {
              network,
              fetch: pinnedFetch,
              credential: createExpertTaskCredential(hostEpoch, credential),
              isAllowed: (
                access: ExpertAccess,
                route: ExpertTaskRoute,
                action: ExpertTaskAction,
              ) =>
                matches(access, owner) &&
                route.expertId === expertId &&
                route.configRevision === config.configRevision &&
                config.endpoints.includes(route.endpoint) &&
                controls.tasks?.isAllowed?.(route, action) !== false,
            },
          }
        : {}),
      tools: {
        ...tools,
        readCurrent: ((request) =>
          request.intent.descriptor.namespace === EXPERT_RESOURCE_NAMESPACE ||
          (controls.tasks &&
            request.intent.descriptor.namespace === EXPERT_TASK_NAMESPACE)
            ? expertPolicy(request)
            : tools.readCurrent(request)) satisfies typeof tools.readCurrent,
      },
    },
  }
}
