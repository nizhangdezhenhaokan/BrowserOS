import type {
  createToolExecutionLedger,
  ToolExecutionLedgerDependencies,
} from '@browseros/harness-core/persistence/tool-execution-ledger'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  ToolExecutionRequest,
  ToolExecutor,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { ResolveToolPolicyDependencies } from './resolve-tool-policy'

type Request = ToolExecutionRequest<'external-mcp'>
type Connection = Extract<CallerContext, { type: 'connection' }>
type Grant = Pick<Request, 'clientId' | 'context' | 'deadlineAt' | 'limits'>

/** Host 认证绑定由连接注册表解析，每次执行和审计查询分别鉴权。 */
export interface ExternalMcpAuthority {
  readonly authorize: (
    caller: Connection,
    operation: 'execute' | 'audit/read',
  ) => Grant | null
  readonly readCurrent: ResolveToolPolicyDependencies['readCurrent']
  readonly verifyDispatchClaim: ToolExecutionLedgerDependencies['verifyDispatchClaim']
}

/** Host 拥有独立调用的退出屏障。客户端只收到本次调用句柄及只读审计引用。 */
export function createExternalMcpToolAccess(
  hostEpoch: string,
  authority: ExternalMcpAuthority,
  executor: ToolExecutor,
  readAudit: ReturnType<typeof createToolExecutionLedger>['readAudit'],
) {
  const stop = new AbortController()
  const running = new Set<Promise<void>>()
  let ready = false
  let failure: { cause: unknown } | undefined

  function grant(caller: Connection, operation: 'execute' | 'audit/read') {
    if (
      !ready ||
      stop.signal.aborted ||
      caller.type !== 'connection' ||
      caller.hostEpoch !== hostEpoch
    )
      throw new Error('外部工具入口未就绪或连接已失效')
    const { profileId, subjectId } = caller.session
    const result = authority.authorize(caller, operation)
    if (
      !result ||
      typeof result.clientId !== 'string' ||
      !result.clientId ||
      result.context.hostEpoch !== hostEpoch ||
      result.context.principal.profileId !== profileId ||
      result.context.principal.subjectId !== subjectId
    )
      throw new Error('缺少独立工具授权')
    stop.signal.throwIfAborted()
    return result
  }

  const access = Object.freeze({
    execute(
      caller: Connection,
      input: Pick<Request, 'tool' | 'arguments' | 'signal'>,
    ) {
      const { clientId, context, limits, deadlineAt } = grant(caller, 'execute')
      const auditId = crypto.randomUUID(),
        invocationId = crypto.randomUUID()
      const run = executor.execute({
        tool: input.tool,
        arguments: input.arguments,
        source: 'external-mcp',
        invocationId,
        auditId,
        clientId,
        context,
        limits,
        deadlineAt,
        signal: AbortSignal.any([stop.signal, input.signal]),
      })
      running.add(run.finished)
      void run.finished.then(
        () => running.delete(run.finished),
        (cause) => {
          failure ??= { cause }
          running.delete(run.finished)
        },
      )
      return Object.freeze({ auditId, invocationId, run })
    },
    async read(
      caller: Connection,
      auditId: string,
      signal: AbortSignal,
      revision?: string,
    ) {
      const { clientId, context } = grant(caller, 'audit/read')
      const { scopeId, policyRevision } = context.authorization
      return readAudit(
        {
          access: 'read',
          hostEpoch,
          principal: context.principal,
          authorization: { scopeId, policyRevision },
        },
        clientId,
        auditId,
        AbortSignal.any([signal, context.signal, stop.signal]),
        revision,
      )
    },
  })
  return {
    access,
    start() {
      ready = true
    },
    stop() {
      stop.abort()
    },
    async drain() {
      await Promise.allSettled([...running])
      if (failure) throw failure.cause
    },
  }
}
