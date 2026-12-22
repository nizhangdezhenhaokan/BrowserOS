import {
  authorizeDiagnosticsExport,
  authorizeDiagnosticsRead,
  authorizeHistoryWindow,
  authorizeInspection,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { isChatThread } from '@browseros/harness-protocol/app/chat-turn'
import {
  type ContextReadResult,
  type InspectionTarget,
  InspectionTargetSchema,
} from '@browseros/harness-protocol/app/inspection'
import {
  BACKGROUND_AGENT,
  isDirectoryThread,
  type ThreadSnapshot,
  WORKFLOW_TOOL_AGENT,
} from '@browseros/harness-protocol/app/thread'
import {
  bindAuthorizedThreadRead,
  sameThreadGrant,
  staleThread,
} from './authorized-thread-read'
import {
  type BackgroundPolicy,
  originalJobTurn,
  success,
} from './background-control'
import { originalNodes, originalRun } from './workflow-evidence'

export type InspectionGrant =
  | 'diagnostics/read'
  | 'context/read'
  | 'diagnostics/export'
  | 'rollout/export'
  | 'artifact/read'
export interface InspectionPolicy {
  readonly principal: ExecutionPrincipal
  readonly revision: string
  readonly allows: (method: InspectionGrant | 'diagnostics/access') => boolean
  readonly onRevoke: (callback: () => void) => () => void
}
export type ScopeTarget = InspectionTarget & { throughSeq: number }
export type Evidence = {
  target: ScopeTarget
  role: 'chat' | 'root' | 'jobs/read' | 'workflow/read'
  currentHost: boolean
  context?: ContextReadResult
}
export function denied(): RuntimeResult<never> {
  return {
    ok: false,
    error: {
      message: '诊断或导出未授权',
      data: { code: 'PERMISSION_DENIED', retryable: false },
    },
  }
}

/** 任务中心没有历史授权，必须经原目录、任务及工作流节点的同一条读取路径。 */
async function verifyRole(
  view: PersistenceReadView,
  scope: PersistenceScope,
  { thread }: ThreadSnapshot,
  target: ScopeTarget,
  policy?: BackgroundPolicy,
): Promise<Evidence['role'] | null> {
  if (isDirectoryThread(thread)) return isChatThread(thread) ? 'chat' : 'root'
  const { execution, threadId } = target
  if (
    !execution ||
    !policy ||
    thread.origin.type !== 'root' ||
    (thread.agentDefinitionId !== BACKGROUND_AGENT &&
      thread.agentDefinitionId !== WORKFLOW_TOOL_AGENT)
  )
    return null
  const ref = await view.inspection?.background(threadId, execution.turnId)
  if (!ref) return null
  if ('jobId' in ref) {
    if (!policy.allows('jobs/read')) return null
    const job = await view.jobs?.readRoot(BACKGROUND_AGENT, ref)
    const turn = job && (await originalJobTurn(view, scope, job))
    return turn &&
      turn.turnId === execution.turnId &&
      turn.acceptedSeq === execution.acceptedSeq
      ? 'jobs/read'
      : null
  }
  if (!policy.allows('workflow/read')) return null
  const entry = await view.workflows?.readRoot(ref)
  if (!entry) return null
  const nodes = await originalNodes(
    view,
    scope,
    entry.record,
    await originalRun(view, entry),
  )
  return nodes.some(
    (n) =>
      n.threadId === threadId &&
      n.execution?.turnId === execution.turnId &&
      n.execution.acceptedSeq === execution.acceptedSeq,
  )
    ? 'workflow/read'
    : null
}

export function createInspectionTarget(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  policy: InspectionPolicy,
  background?: BackgroundPolicy,
) {
  return async (
    caller: CallerContext,
    raw: InspectionTarget,
    options: RuntimeReadOptions,
    method:
      | 'diagnostics/access'
      | 'context/read'
      | 'diagnostics/read'
      | 'diagnostics/export',
  ) => {
    const live =
      method === 'diagnostics/read' || method === 'diagnostics/export'
    const input = live ? raw : InspectionTargetSchema.parse(raw)
    if (caller.type !== 'connection' || !policy.allows(method)) return denied()
    const scoped = bindAuthorizedThreadRead<InspectionTarget>(
      access,
      persistence,
      (auth, identity, params, requestOptions) => {
        if (method === 'diagnostics/read')
          return authorizeDiagnosticsRead(
            auth,
            identity,
            params,
            requestOptions,
          )
        if (method === 'diagnostics/export')
          return authorizeDiagnosticsExport(
            auth,
            identity,
            params,
            requestOptions,
          )
        return authorizeInspection(
          auth,
          identity,
          { method, params },
          requestOptions,
        )
      },
    )
    // 公开摘要还须持有历史正文授权。它与诊断范围独立，按两次历史授权本身比较。
    let summaryGrant: PersistenceScope | undefined
    const result = await scoped<Evidence>(
      caller,
      input,
      options,
      async (view, snapshot, scope) => {
        const target = {
          ...input,
          throughSeq: input.throughSeq ?? snapshot.throughSeq,
        }
        if (
          !view.inspection ||
          scope.principal.profileId !== policy.principal.profileId ||
          scope.principal.subjectId !== policy.principal.subjectId ||
          scope.hostEpoch !== access.hostEpoch ||
          !(await view.inspection.owns(target))
        )
          return staleThread()
        const role = await verifyRole(view, scope, snapshot, target, background)
        if (!role) return staleThread()
        const currentHost = await view.inspection.currentHost(target)
        if (method !== 'context/read')
          return success({ target, role, currentHost })
        const history =
          role === 'chat' || role === 'root'
            ? await authorizeHistoryWindow(
                access,
                caller,
                { threadId: target.threadId, throughSeq: target.throughSeq },
                options,
              )
            : null
        if (history?.ok) summaryGrant = history.value
        const context = await view.inspection.context(
          target,
          snapshot.throughSeq,
          history?.ok === true,
        )
        return success({ target, role, currentHost, context })
      },
    )
    if (!result.ok) return result
    const { data, scope } = result.value
    if (data.context?.compactions.some((c) => c.summary !== null)) {
      const history = await authorizeHistoryWindow(
        access,
        caller,
        { threadId: data.target.threadId, throughSeq: data.target.throughSeq },
        options,
      )
      if (
        !history.ok ||
        !summaryGrant ||
        !sameThreadGrant(summaryGrant, history.value)
      )
        return denied()
    }
    const canDeliver = () =>
      !options.signal?.aborted &&
      policy.allows(method) &&
      (data.role === 'chat' ||
        data.role === 'root' ||
        !!background?.allows(data.role))
    if (!canDeliver()) return denied()
    return success({ ...data, scope, canDeliver })
  }
}
