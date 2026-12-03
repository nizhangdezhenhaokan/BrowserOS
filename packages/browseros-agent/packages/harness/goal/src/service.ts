import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  goalAgentJobRequest,
  type PersistedGoal,
} from '@browseros/harness-core-api/ports/goal'
import type {
  HarnessPersistence,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentJobComposition,
  type JobCaller,
  JobCommandError,
} from '@browseros/harness-jobs/api'
import {
  type GoalCreate,
  GoalCreateSchema,
  type GoalReceipt,
  GoalRevisionTargetSchema,
  type GoalTarget,
  GoalTargetSchema,
} from '@browseros/harness-protocol/domain/goal'
import type { AgentJobSnapshot } from '@browseros/harness-protocol/domain/job'
import type { GoalService } from './api'

function unavailable() {
  return new JobCommandError('HOST_UNAVAILABLE', 'Goal 当前不可用', true)
}

function indeterminate() {
  return new JobCommandError(
    'RESULT_INDETERMINATE',
    'Goal 写入待核对原关联',
    true,
  )
}

async function readGoal(view: PersistenceReadView, target: GoalTarget) {
  if (!view.goals) throw unavailable()
  const record = await view.goals.read(target)
  if (!record)
    throw new JobCommandError('STALE_RESOURCE', 'Goal 不存在或已失效')
  return record
}

async function readOriginalJob(
  view: PersistenceReadView,
  record: PersistedGoal,
) {
  const { goalId, jobId, threadId } = record.receipt
  const job = await view.jobs?.read({ threadId, jobId })
  if (
    job?.kind !== 'agent' ||
    !isDeepStrictEqual(
      job.request,
      goalAgentJobRequest(record.request, goalId),
    ) ||
    job.snapshot.seq !== record.snapshot.source.jobSeq ||
    job.snapshot.status !== record.snapshot.source.jobStatus ||
    job.snapshot.turnId !== record.snapshot.source.turnId
  )
    throw new Error('Goal 无法核对原 Agent Job 及其水位')
  return job.snapshot
}

export function createGoalService(
  persistence: HarnessPersistence,
  jobs: AgentJobComposition,
  now: () => number,
) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const inflight = new Set<Promise<unknown>>()
  let accepting = false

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

  function authorize(
    caller: JobCaller,
    threadId: string,
    operation: 'submit' | 'read' | 'cancel',
  ) {
    return jobs.authorize(caller, threadId, operation, signal)
  }

  async function replay(view: PersistenceReadView, request: GoalCreate) {
    if (!view.goals) throw unavailable()
    const original = await view.goals.find(request.requestId)
    if (!original) return null
    if (!isDeepStrictEqual(original.request, request)) return 'conflict'
    await readOriginalJob(view, original)
    return original.receipt
  }

  const service: GoalService = Object.freeze<GoalService>({
    create: (caller, input) =>
      invoke(async () => {
        const parsed = GoalCreateSchema.safeParse(input)
        if (!parsed.success)
          throw new JobCommandError(
            'CAPABILITY_UNSUPPORTED',
            'Goal 创建输入无效',
          )
        const request = parsed.data
        const scope = await authorize(caller, request.threadId, 'submit')
        if (scope.access !== 'write') throw unavailable()
        const result = await persistence.write<GoalReceipt | 'conflict'>(
          scope,
          async (tx) => {
            const original = await replay(tx, request)
            if (original !== null)
              return { action: 'rollback', value: original }
            if (!tx.writeJobs || !tx.writeGoals) throw unavailable()
            if (now() >= request.deadlineAt)
              throw new JobCommandError('STALE_RESOURCE', 'Goal 创建期限已过')
            const goalId = randomUUID()
            const job = await jobs.enqueue(
              tx.writeJobs,
              goalAgentJobRequest(request, goalId),
            )
            const record = await tx.writeGoals.insert(
              request,
              goalId,
              job.snapshot.jobId,
            )
            return record === 'conflict'
              ? { action: 'rollback', value: record }
              : { action: 'commit', value: record.receipt }
          },
          { signal },
        )
        if (result.status === 'failed') throw result.cause
        // 确认丢失只读原请求及对应的 Job，允许原任务已推进。
        const receipt =
          result.status === 'indeterminate'
            ? await persistence
                .read(scope, (view) => replay(view, request))
                .catch(() => null)
            : result.value
        if (receipt === null) throw indeterminate()
        if (receipt === 'conflict')
          throw new JobCommandError(
            'REQUEST_ID_CONFLICT',
            'Goal 请求键已被占用',
          )
        jobs.afterCommit()
        return receipt
      }),
    read: (caller, input) =>
      invoke(async () => {
        const target = GoalTargetSchema.parse(input)
        const scope = await authorize(caller, target.threadId, 'read')
        return persistence.read(
          scope,
          async (view) => (await readGoal(view, target)).snapshot,
          { signal },
        )
      }),
    cancel: (caller, input) =>
      invoke(async () => {
        const { threadId, goalId, revision } =
          GoalRevisionTargetSchema.parse(input)
        const target = { threadId, goalId }
        const scope = await authorize(caller, threadId, 'cancel')
        if (scope.access !== 'write') throw unavailable()
        let staged: PersistedGoal | undefined
        const result = await persistence.write(
          scope,
          async (tx) => {
            const goal = await readGoal(tx, target)
            if (goal.snapshot.revision !== revision)
              throw new JobCommandError(
                'STALE_RESOURCE',
                'Goal revision 已变更',
              )
            if (!tx.writeJobs) throw unavailable()
            const oldJob = await readOriginalJob(tx, goal)
            const job = await tx.writeJobs.cancel(oldJobTarget(oldJob))
            if (job?.kind !== 'agent') throw unavailable()
            if (job.seq === oldJob.seq)
              return { action: 'rollback', value: { goal, job } }
            staged = await readGoal(tx, target)
            return { action: 'commit', value: { goal: staged, job } }
          },
          { signal, priority: 'control' },
        )
        if (result.status === 'failed') throw result.cause
        let observed: { goal: PersistedGoal; job: AgentJobSnapshot }
        if (result.status === 'indeterminate') {
          const original = staged
          if (!original) throw indeterminate()
          const confirmed = await persistence
            .read(scope, async (view) => {
              const goal = await readGoal(view, target)
              const snapshot = await view.goals?.atRevision(
                target,
                original.snapshot.revision,
              )
              if (!isDeepStrictEqual(snapshot, original.snapshot)) return null
              return { goal, job: await readOriginalJob(view, goal) }
            })
            .catch(() => null)
          if (!confirmed) throw indeterminate()
          observed = confirmed
        } else observed = result.value
        jobs.afterCancel(
          scope.principal,
          oldJobTarget(observed.job),
          observed.job,
        )
        return observed.goal.snapshot
      }),
  })

  return {
    service,
    start() {
      if (!signal.aborted) accepting = true
    },
    stop() {
      accepting = false
      lifetime.abort()
    },
    async drain() {
      await Promise.all(inflight)
    },
  }
}

function oldJobTarget({ threadId, jobId }: AgentJobSnapshot) {
  return { threadId, jobId }
}
