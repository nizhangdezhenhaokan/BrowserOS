import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolExecutionRequest,
  ToolExecutor,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  createCoreBootstrap,
  type ExternalMcpAuthority,
} from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { toolPlugin } from '../../../boot/tests/fixtures/tool-plugin'
import { loopFixture, modelFixture } from './native-loop'

export type Composition = 'static' | 'cordis'
type Connection = Extract<CallerContext, { type: 'connection' }>
type Request = ToolExecutionRequest<'external-mcp'>

/** 仅连接名、工具副作用和授权来源可控；真实 Boot、Policy、账本及 Executor 共同工作。 */
export async function externalFixture(
  path: string,
  composition: Composition,
  hostEpoch: string,
  options: {
    verifyPreviousHost?: () => Promise<boolean>
    invalidOutput?: boolean
    beforeDispatch?: () => Promise<void>
    onTool?: () => Promise<void>
  } = {},
) {
  let dispatchAllowed = true,
    requireApproval = false,
    maxCalls = 4,
    allowRead = true
  let count = 0
  const f = loopFixture(
    path,
    modelFixture(),
    false,
    undefined,
    hostEpoch,
    composition === 'static' ? 'static' : 'plugin',
    {
      inputSchema: { type: 'integer' },
      async execute() {
        count++
        await options.onTool?.()
        return {
          value: options.invalidOutput ? '超出固定输出 Schema' : count,
          modelContent: [],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'complete', resources: [] },
        }
      },
    },
  )
  const settings = f.options
  const tools = settings.tools
  if (!tools) throw new Error('缺少真实工具')
  // 两个连接可映射到相同客户端；同主体的其他客户端有独立身份。
  const sessions = new Map<Connection, string>()
  function connection(clientId: string, principal = f.own): Connection {
    const caller = {
      type: 'connection',
      hostEpoch,
      session: { ...principal, connectionId: crypto.randomUUID() },
    } as const
    sessions.set(caller, clientId)
    return caller
  }
  const scopeId = (clientId: string) => `audit-scope-${clientId}`
  const authority: ExternalMcpAuthority = {
    authorize(caller, op) {
      const clientId = sessions.get(caller)
      if (!clientId || (op === 'audit/read' && !allowRead)) return null
      const { profileId, subjectId } = caller.session
      const deadlineAt = Date.now() + 20_000
      return {
        clientId,
        deadlineAt,
        limits: {
          maxArgumentsBytes: 256,
          maxResultBytes: 2048,
          maxModelContentBytes: 256,
          maxArtifacts: 0,
          maxResourceEffects: 4,
        },
        context: {
          hostEpoch,
          principal: { profileId, subjectId },
          authorization: {
            scopeId: scopeId(clientId),
            policyRevision: 'v1',
            readOnly: true,
          },
          budget: {
            accountId: `account-${clientId}`,
            limits: {
              maxSteps: null,
              maxModelAttempts: null,
              maxToolCalls: maxCalls,
              maxInputTokens: null,
              maxOutputTokens: null,
              timeoutMs: null,
              maxConcurrency: 1,
              maxArtifactBytes: null,
            },
          },
          resources: {
            scopeId: 'external-resources',
            workspace: null,
            references: [],
          },
          deadlineAt,
          signal: new AbortController().signal,
        },
      }
    },
    async readCurrent({ phase, binding: b, intent }) {
      const origin = b.origin
      if (
        origin.source !== 'external-mcp' ||
        b.scopeId !== scopeId(origin.clientId)
      )
        return null
      if (phase === 'dispatch') {
        await options.beforeDispatch?.()
        if (!dispatchAllowed) return null
      }
      return {
        invocationId: b.invocationId,
        intentRevision: b.intentRevision,
        policyRevision: 'v1',
        scopes: [
          {
            hostEpoch,
            principal: b.principal,
            scopeId: b.scopeId,
            resourceScopeId: b.resourceScopeId,
            owner: {
              type: 'external-mcp',
              clientId: origin.clientId,
              auditId: origin.auditId,
            },
            parentScopeId: null,
            active: true,
            expiresAt: null,
            limits: { readOnly: true, effects: ['read'], capabilities: [] },
            resourceGrants: [],
            approval: requireApproval
              ? {
                  reason: '审批',
                  argumentsSummary: '只读',
                  resourceScopeSummary: '计数',
                  expiresAt: intent.deadlineAt,
                }
              : null,
          },
        ],
      }
    },
    async verifyDispatchClaim(_tx, snapshot) {
      return (
        snapshot.origin.source === 'external-mcp' &&
        snapshot.intent.context.budget.accountId ===
          `account-${snapshot.origin.clientId}`
      )
    },
  }
  let persistence!: HarnessPersistence
  let executor!: ToolExecutor
  const cfg = {
    ...settings,
    storage: {
      ...settings.storage,
      ...(options.verifyPreviousHost
        ? { verifyPreviousHost: options.verifyPreviousHost }
        : {}),
      async resolveAccess(
        ...args: Parameters<typeof settings.storage.resolveAccess>
      ) {
        const [scope] = args
        for (const [caller, clientId] of sessions) {
          if (
            scope.hostEpoch === hostEpoch &&
            scope.authorization.scopeId === scopeId(clientId) &&
            scope.authorization.policyRevision === 'v1' &&
            scope.principal.profileId === caller.session.profileId &&
            scope.principal.subjectId === caller.session.subjectId
          )
            return { type: 'mcp-audit' as const, clientId }
        }
        return settings.storage.resolveAccess(...args)
      },
    },
    tools: {
      ...tools,
      externalMcp: authority,
      createDrivers(...args: Parameters<typeof tools.createDrivers>) {
        ;[executor, persistence] = args
        return tools.createDrivers(...args)
      },
    },
  }
  const boot =
    composition === 'static'
      ? await createCoreBootstrap(cfg)
      : await createPluginBootstrap(cfg, toolPlugin(f))
  const mcp = boot.externalMcp
  if (!mcp) throw new Error('缺少私有 MCP 入口')
  const caller = connection('client-a')
  const tool = f.tool.registry.find(
    f.tool.definition.scopeId,
    f.tool.definition.toolName,
  )?.reference
  if (!tool) throw new Error('缺少已注册工具')
  const input = { tool, arguments: 1, signal: new AbortController().signal }
  const invoke = () => mcp.execute(caller, input)
  return {
    boot,
    mcp,
    caller,
    connection,
    input,
    invoke,
    persistence,
    executor,
    original(auditId: string, invocationId: string): Request {
      const grant = authority.authorize(caller, 'execute')
      if (!grant) throw new Error('缺少独立授权')
      return {
        ...grant,
        ...input,
        source: 'external-mcp',
        auditId,
        invocationId,
      }
    },
    get count() {
      return count
    },
    requireApproval() {
      requireApproval = true
    },
    revokeAtDispatch() {
      dispatchAllowed = false
    },
    denyRead() {
      allowRead = false
    },
    limit(max: number) {
      maxCalls = max
    },
  }
}
