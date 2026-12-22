import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  WorkflowOwnerTarget,
  workflowToolTask,
} from '@browseros/harness-core-api/ports/workflow'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentJobComposition,
  JobCommandError,
} from '@browseros/harness-jobs/api'
import { createJobDispatcher } from '@browseros/harness-jobs/queue/dispatch'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import type {
  WorkflowInputCheckpoint,
  WorkflowRunTarget,
} from '@browseros/harness-protocol/domain/workflow'

export interface WorkflowToolOptions {
  readonly select: (
    after?: WorkflowOwnerTarget,
  ) => Promise<WorkflowOwnerTarget | null>
  readonly start: (
    task: ReturnType<typeof workflowToolTask>,
    target: WorkflowOwnerTarget,
  ) => Promise<RuntimeResult<TurnStartResult>>
  readonly interrupt: (target: WorkflowOwnerTarget, turnId: string) => void
}
const resumableAdmission = new Set([
  'RESULT_INDETERMINATE',
  'TURN_ALREADY_ACTIVE',
  'HOST_UNAVAILABLE',
])

/** 待执行节点和已提交的取消请求都从 SQLite 读取。 */
export function createWorkflowToolNodes(
  persistence: HarnessPersistence,
  jobs: AgentJobComposition,
  {
    hostEpoch,
    pollIntervalMs,
    onWorkerError,
  }: {
    hostEpoch: string
    pollIntervalMs: number
    onWorkerError?: (cause: unknown) => void
  },
  options: WorkflowToolOptions,
  signal: AbortSignal,
) {
  let after: WorkflowOwnerTarget | undefined

  async function recordFailure(
    scope: Extract<PersistenceScope, { access: 'write' }>,
    key: WorkflowRunTarget,
    code: string,
  ) {
    const result = await persistence.write(
      scope,
      async (tx) => {
        if (!tx.writeWorkflows) throw new Error('Workflow 写仓储未装配')
        const changed = await tx.writeWorkflows.failToolNode(key, code)
        return { action: changed ? 'commit' : 'rollback', value: null }
      },
      { signal },
    )
    if (result.status === 'failed') throw result.cause
  }

  async function recordSkip(
    scope: PersistenceScope,
    target: WorkflowRunTarget,
    checkpoint: WorkflowInputCheckpoint,
  ) {
    if (scope.access !== 'write') throw new Error('Workflow 条件结算需要写授权')
    const result = await persistence.write(
      scope,
      async (tx) => {
        if (!tx.writeWorkflows) throw new Error('Workflow 写仓储未装配')
        const changed = await tx.writeWorkflows.skipToolNode(target, checkpoint)
        return { action: changed ? 'commit' : 'rollback', value: null }
      },
      { signal },
    )
    if (result.status === 'failed') throw result.cause
  }

  async function startPending(
    target: WorkflowOwnerTarget,
    toolThreadId: string,
  ) {
    const { workflowRunId, threadId, principal } = target
    const caller = { type: 'internal' as const, hostEpoch, principal }
    try {
      if (toolThreadId !== threadId)
        await jobs.authorize(caller, threadId, 'read', signal)
      const admissionScope = await jobs.authorize(
        caller,
        toolThreadId,
        'submit',
        signal,
      )
      const key = { workflowRunId, threadId }
      const prepared = await persistence.read(
        admissionScope,
        async (view) => view.workflows?.prepareTool(key),
        { signal },
      )
      signal.throwIfAborted()
      if (!prepared) return
      if (prepared.status === 'blocked') return prepared.code
      if (prepared.status === 'skipped') {
        await recordSkip(admissionScope, key, prepared.checkpoint)
        return
      }
      const result = await options.start(prepared.task, target)
      if (result.ok) return
      const { code, retryable } = result.error.data
      // 已获接纳的节点与 Turn 同时离开待接纳集合。
      if (!retryable && !resumableAdmission.has(code)) return code
      return undefined
    } catch (cause) {
      if (
        cause instanceof JobCommandError &&
        cause.code === 'PERMISSION_DENIED'
      )
        return cause.code
      throw cause
    }
  }

  async function cycle() {
    const target = await options.select(after)
    after = target ?? undefined
    if (!target || signal.aborted) return
    const caller = {
      type: 'internal' as const,
      hostEpoch,
      principal: target.principal,
    }
    const key = {
      workflowRunId: target.workflowRunId,
      threadId: target.threadId,
    }
    const scope = await jobs.authorize(caller, key.threadId, 'maintain', signal)
    if (scope.access !== 'write') throw new Error('Workflow 维护需要写授权')
    const record = await persistence.read(
      scope,
      async (view) => view.workflows?.read(key),
      { signal },
    )
    if (
      !record?.tool ||
      record.tool.failureCode !== null ||
      record.tool.conditionResult === 'not_matched' ||
      signal.aborted
    )
      return
    if (record.cancelRequested) {
      if (record.tool.turnId) options.interrupt(target, record.tool.turnId)
      return
    }
    if (record.tool.turnId) return
    const failure = await startPending(target, record.tool.threadId)
    if (failure) await recordFailure(scope, key, failure)
  }

  return createJobDispatcher(cycle, pollIntervalMs, (cause) => {
    if (!signal.aborted) onWorkerError?.(cause)
  })
}
