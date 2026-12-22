import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  WorkflowContinuationTarget,
  WorkflowOwnerTarget,
} from '@browseros/harness-core-api/ports/workflow'
import {
  type AgentJobComposition,
  type JobCaller,
  JobCommandError,
} from '@browseros/harness-jobs/api'
import { createJobDispatcher } from '@browseros/harness-jobs/queue/dispatch'

export interface WorkflowContinuationOptions {
  readonly hostEpoch: string
  readonly selectContinuation: (
    after?: WorkflowOwnerTarget,
  ) => Promise<WorkflowContinuationTarget | null>
  readonly pollIntervalMs: number
  readonly onWorkerError?: (cause: unknown) => void
}

/** 推进器只接纳并关联后续 Job。所有 Agent 执行仍由同一个 Jobs 派发槽监督。 */
export function createWorkflowContinuations(
  persistence: HarnessPersistence,
  jobs: AgentJobComposition,
  options: WorkflowContinuationOptions,
  signal: AbortSignal,
) {
  let after: WorkflowOwnerTarget | undefined

  async function refuse(target: WorkflowOwnerTarget, caller: JobCaller) {
    const scope = await jobs.authorize(
      caller,
      target.threadId,
      'maintain',
      signal,
    )
    if (scope.access !== 'write') throw new Error('Workflow 维护需要写授权')
    const result = await persistence.write(
      scope,
      async (tx) => {
        if (!tx.writeWorkflows) throw new Error('Workflow 写仓储未装配')
        const changed = await tx.writeWorkflows.failContinuation(
          { workflowRunId: target.workflowRunId, threadId: target.threadId },
          'PERMISSION_DENIED',
        )
        return { action: changed ? 'commit' : 'rollback', value: null }
      },
      { signal },
    )
    if (result.status === 'failed') throw result.cause
  }

  async function advance(
    scope: PersistenceScope,
    target: WorkflowContinuationTarget,
  ) {
    if (scope.access !== 'write') throw new Error('Workflow 推进需要写授权')
    const { workflowRunId, threadId } = target
    const key = { workflowRunId, threadId }
    const result = await persistence.write<null | 'PERMISSION_DENIED'>(
      scope,
      async (tx) => {
        if (!tx.writeWorkflows || !tx.writeJobs)
          throw new Error('Workflow 写仓储未装配')
        const step = await tx.writeWorkflows.prepareContinuation(key)
        if (!step) return { action: 'rollback', value: null }
        if (step.status === 'blocked') {
          if (step.code === 'PERMISSION_DENIED')
            return { action: 'rollback', value: step.code }
          await tx.writeWorkflows.failContinuation(key, step.code)
        } else {
          if (step.request.threadId !== target.jobThreadId)
            throw new Error('Workflow 后续 Job 的 Thread 与原定位不一致')
          const job = await jobs.enqueue(tx.writeJobs, step.request)
          await tx.writeWorkflows.attachContinuation(key, job.snapshot.jobId)
        }
        return { action: 'commit', value: null }
      },
      { signal },
    )
    if (result.status === 'committed' || result.status === 'indeterminate')
      jobs.afterCommit()
    if (result.status === 'rolled-back' && result.value === 'PERMISSION_DENIED')
      return result.value
    if (result.status === 'failed') {
      if (
        result.cause instanceof JobCommandError &&
        result.cause.code === 'RESOURCE_EXHAUSTED'
      )
        return
      throw result.cause
    }
    return undefined
  }

  async function cycle() {
    const target = await options.selectContinuation(after)
    after = target ?? undefined
    if (!target || signal.aborted) return
    const caller: JobCaller = {
      type: 'internal',
      hostEpoch: options.hostEpoch,
      principal: target.principal,
    }
    let scope: PersistenceScope
    try {
      if (target.threadId !== target.jobThreadId)
        await jobs.authorize(caller, target.threadId, 'read', signal)
      scope = await jobs.authorize(caller, target.jobThreadId, 'submit', signal)
    } catch (cause) {
      if (
        !(cause instanceof JobCommandError) ||
        cause.code !== 'PERMISSION_DENIED'
      )
        throw cause
      await refuse(target, caller)
      return
    }
    if (await advance(scope, target)) await refuse(target, caller)
  }

  return createJobDispatcher(cycle, options.pollIntervalMs, (cause) => {
    if (!signal.aborted) options.onWorkerError?.(cause)
  })
}
