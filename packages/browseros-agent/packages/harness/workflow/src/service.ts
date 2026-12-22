import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  HarnessPersistence,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import { workflowAgentJobRequest } from '@browseros/harness-core-api/ports/workflow'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentJobComposition,
  type JobCaller,
  JobCommandError,
} from '@browseros/harness-jobs/api'
import {
  type WorkflowReceipt,
  type WorkflowRequest,
  type WorkflowRunTarget,
  WorkflowRunTargetSchema,
  WorkflowSubmitSchema,
  workflowNodes,
} from '@browseros/harness-protocol/domain/workflow'
import type { StagedWorkflowCancellation, WorkflowService } from './api'
import {
  createWorkflowContinuations,
  type WorkflowContinuationOptions,
} from './continuations'
import { readWorkflowRecord, readWorkflowSnapshot } from './run-snapshot'
import { createWorkflowToolNodes, type WorkflowToolOptions } from './tool-node'

function unavailable() {
  return new JobCommandError('HOST_UNAVAILABLE', 'Workflow 当前不可用', true)
}

function conflict() {
  return new JobCommandError(
    'REQUEST_ID_CONFLICT',
    'Workflow 请求键或定义版本已被占用',
  )
}

async function stageCancellation(
  tx: PersistenceTransaction,
  target: WorkflowRunTarget,
): Promise<StagedWorkflowCancellation> {
  if (!tx.writeWorkflows) throw unavailable()
  const record = await readWorkflowRecord(tx, target)
  await tx.writeWorkflows.cancelPending(target)
  if (
    record.tool &&
    !record.next?.jobId &&
    (record.receipt.jobId === null || record.tool.turnId !== null)
  ) {
    const snapshot = await readWorkflowSnapshot(
      tx,
      await readWorkflowRecord(tx, target),
    )
    return {
      snapshot,
      ...(snapshot.status === 'cancelling' &&
        record.tool.turnId && { toolTurnId: record.tool.turnId }),
    }
  }
  const jobId = record.next?.jobId ?? record.receipt.jobId
  if (!tx.writeJobs || jobId === null) throw unavailable()
  const jobTarget = {
    threadId: record.next?.jobId ? record.next.threadId : target.threadId,
    jobId,
  }
  const job = await tx.writeJobs.cancel(jobTarget)
  if (!job) throw unavailable()
  const snapshot = await readWorkflowSnapshot(
    tx,
    await readWorkflowRecord(tx, target),
  )
  return { job: { snapshot: job, target: jobTarget }, snapshot }
}

export function createWorkflowService(
  persistence: HarnessPersistence,
  jobs: AgentJobComposition,
  continuationOptions: WorkflowContinuationOptions,
  toolOptions?: WorkflowToolOptions,
) {
  const lifetime = new AbortController()
  const inflight = new Set<Promise<unknown>>()
  let accepting = false
  const continuations = createWorkflowContinuations(
    persistence,
    jobs,
    continuationOptions,
    lifetime.signal,
  )
  const toolNodes =
    toolOptions &&
    createWorkflowToolNodes(
      persistence,
      jobs,
      continuationOptions,
      toolOptions,
      lifetime.signal,
    )

  function wake() {
    jobs.afterCommit()
    toolNodes?.wake()
  }

  async function stageFirstNode(
    tx: PersistenceTransaction,
    request: WorkflowRequest,
    workflowRunId: string,
  ): Promise<string | null> {
    const [node, next] = workflowNodes(request.definition)
    if (next && 'threadId' in next)
      await requireThread(
        tx,
        next.threadId,
        next.kind === 'agent' ? 'native-loop' : 'tool-task',
      )
    if (node.kind === 'agent') {
      if (!tx.writeJobs) throw unavailable()
      const job = await jobs.enqueue(
        tx.writeJobs,
        workflowAgentJobRequest(
          { workflowRunId, threadId: request.threadId },
          node,
        ),
      )
      return job.snapshot.jobId
    }
    await requireThread(tx, request.threadId, 'tool-task')
    return null
  }

  async function requireThread(
    tx: PersistenceTransaction,
    threadId: string,
    driver: 'native-loop' | 'tool-task',
  ) {
    if (driver === 'tool-task' && !toolOptions)
      throw new JobCommandError(
        'CAPABILITY_UNSUPPORTED',
        'Host 尚未装配 Workflow 工具节点',
      )
    const thread = await tx.threads.read(threadId)
    if (!thread || thread.thread.archived)
      throw new JobCommandError('STALE_RESOURCE', 'Workflow 执行 Thread 已失效')
    if (thread.thread.driver !== driver || thread.thread.origin.type !== 'root')
      throw new JobCommandError(
        'CAPABILITY_UNSUPPORTED',
        `Workflow 节点需要 ${driver} 根 Thread`,
      )
  }

  async function stageRun(
    tx: PersistenceTransaction,
    request: WorkflowRequest,
    workflowRunId: string,
  ) {
    if (!tx.writeWorkflows) throw unavailable()
    const jobId = await stageFirstNode(tx, request, workflowRunId)
    const record = await tx.writeWorkflows.insert({
      request,
      workflowRunId,
      jobId,
    })
    return record === 'conflict' ? record : record.receipt
  }

  async function authorizeRun(
    caller: JobCaller,
    target: WorkflowRunTarget,
    operation: 'read' | 'cancel',
  ) {
    const signal = lifetime.signal
    const scope = await jobs.authorize(
      caller,
      target.threadId,
      operation,
      signal,
    )
    const record = await persistence.read(
      scope,
      (view) => readWorkflowRecord(view, target),
      { signal },
    )
    const otherThreadId = record.next?.threadId ?? record.tool?.threadId
    if (otherThreadId && otherThreadId !== target.threadId)
      await jobs.authorize(caller, otherThreadId, operation, signal)
    return scope
  }

  function invoke<T>(work: () => Promise<T>): Promise<RuntimeResult<T>> {
    const task = (async () => {
      try {
        if (!accepting) throw unavailable()
        return { ok: true, value: await work() } as const
      } catch (cause) {
        const error = cause instanceof JobCommandError ? cause : unavailable()
        return {
          ok: false,
          error: {
            message: error.message,
            data: { code: error.code, retryable: error.retryable },
          },
        } as const
      }
    })()
    inflight.add(task)
    void task.then(() => inflight.delete(task))
    return task
  }

  const service: WorkflowService = Object.freeze<WorkflowService>({
    submit: (caller, input, guard) =>
      invoke(async () => {
        const parsed = WorkflowSubmitSchema.safeParse(input)
        if (!parsed.success)
          throw new JobCommandError(
            'CAPABILITY_UNSUPPORTED',
            'Workflow 需要合法的单节点或顺序双节点定义',
          )
        const request = parsed.data
        const scope = await jobs.authorize(
          caller,
          request.threadId,
          'submit',
          lifetime.signal,
        )
        if (scope.access !== 'write') throw unavailable()
        const [, next] = workflowNodes(request.definition)
        if (next && 'threadId' in next)
          await jobs.authorize(caller, next.threadId, 'submit', lifetime.signal)
        const result = await persistence.write<WorkflowReceipt | 'conflict'>(
          scope,
          async (tx) => {
            if (!tx.workflows || !tx.writeWorkflows) throw unavailable()
            const existing = await tx.workflows.find(request.requestId)
            if (existing)
              return {
                action: 'rollback',
                value: isDeepStrictEqual(existing.request, request)
                  ? existing.receipt
                  : 'conflict',
              }
            await guard?.prepare(tx)
            const receipt = await stageRun(tx, request, randomUUID())
            return receipt === 'conflict'
              ? { action: 'rollback', value: 'conflict' }
              : {
                  action: 'commit',
                  value: receipt,
                  ...(guard && {
                    checkCommit: () => {
                      guard.check()
                      return undefined
                    },
                  }),
                }
          },
          { signal: lifetime.signal },
        )
        if (result.status === 'failed') throw result.cause
        if (result.status === 'indeterminate') {
          const original = await persistence
            .read(scope, async (view) =>
              view.workflows?.find(request.requestId),
            )
            .catch(() => null)
          if (!original || !isDeepStrictEqual(original.request, request))
            throw new JobCommandError(
              'RESULT_INDETERMINATE',
              'Workflow 提交待核对原请求',
              true,
            )
          wake()
          return original.receipt
        }
        if (result.value === 'conflict') throw conflict()
        if (result.status === 'committed') wake()
        return result.value
      }),
    read: (caller, input) =>
      invoke(async () => {
        const target = WorkflowRunTargetSchema.parse(input)
        const scope = await authorizeRun(caller, target, 'read')
        return persistence.read(
          scope,
          async (view) =>
            readWorkflowSnapshot(view, await readWorkflowRecord(view, target)),
          { signal: lifetime.signal },
        )
      }),
    cancel: (caller, input, check) =>
      invoke(async () => {
        const target = WorkflowRunTargetSchema.parse(input)
        const scope = await authorizeRun(caller, target, 'cancel')
        if (scope.access !== 'write') throw unavailable()
        const result = await persistence.write(
          scope,
          async (tx) => ({
            action: 'commit',
            value: await stageCancellation(tx, target),
            ...(check && {
              checkCommit: () => {
                check()
                return undefined
              },
            }),
          }),
          { signal: lifetime.signal, priority: 'control' },
        )
        if (result.status === 'failed') throw result.cause
        if (result.status === 'indeterminate')
          throw new JobCommandError(
            'RESULT_INDETERMINATE',
            'Workflow 取消待核对原运行',
            true,
          )
        if (result.status !== 'committed') throw unavailable()
        const { job, toolTurnId } = result.value
        if (job) jobs.afterCancel(scope.principal, job.target, job.snapshot)
        if (toolTurnId)
          toolOptions?.interrupt(
            { ...target, principal: scope.principal },
            toolTurnId,
          )
        return result.value.snapshot
      }),
  })

  return {
    service,
    stageRun,
    stageCancellation,
    // Plan 在自己的授权快照中读取原节点水位。
    readSnapshot: readWorkflowSnapshot,
    start() {
      if (accepting || lifetime.signal.aborted) return
      accepting = true
      continuations.start()
      toolNodes?.start()
    },
    stop() {
      accepting = false
      lifetime.abort()
      continuations.stop()
      toolNodes?.stop()
    },
    async drain() {
      await Promise.all(inflight)
      await Promise.all([continuations.wait(), toolNodes?.wait()])
    },
  }
}
