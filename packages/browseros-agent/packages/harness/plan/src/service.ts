import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  HarnessPersistence,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import {
  type PersistedPlan,
  planWorkflowRequest,
} from '@browseros/harness-core-api/ports/plan'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentJobComposition,
  type JobCaller,
  JobCommandError,
} from '@browseros/harness-jobs/api'
import type {
  JobSnapshot,
  JobTarget,
} from '@browseros/harness-protocol/domain/job'
import {
  type PlanConfirm,
  type PlanConfirmation,
  PlanConfirmSchema,
  PlanCreateSchema,
  PlanEditSchema,
  type PlanReceipt,
  PlanRevisionTargetSchema,
  type PlanSnapshot,
  type PlanState,
  type PlanTarget,
  PlanTargetSchema,
} from '@browseros/harness-protocol/domain/plan'
import type { WorkflowComposition } from '@browseros/harness-workflow/api'
import type { PlanService } from './api'

function parse<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false }
  },
  input: unknown,
) {
  const result = schema.safeParse(input)
  if (!result.success)
    throw new JobCommandError('CAPABILITY_UNSUPPORTED', 'Plan 请求格式无效')
  return result.data
}

function unavailable() {
  return new JobCommandError('HOST_UNAVAILABLE', 'Plan 当前不可用', true)
}

function stale() {
  return new JobCommandError('STALE_RESOURCE', 'Plan 已失效或版本已变更')
}

function conflict() {
  return new JobCommandError('REQUEST_ID_CONFLICT', 'Plan 请求键已被占用')
}

async function readState(view: PersistenceReadView, target: PlanTarget) {
  const plan = await view.plans?.read(target)
  if (!plan) throw stale()
  return plan.state
}

/** 从授权视图核对确认时固定的运行与原节点 Job。 */
async function readRun(
  view: PersistenceReadView,
  state: PlanState,
  confirmation: PlanConfirmation,
) {
  const { threadId, workflowRunId, jobId } = confirmation
  const workflow = await view.workflows?.read({ threadId, workflowRunId })
  if (
    !workflow ||
    workflow.profileId !== state.profileId ||
    workflow.receipt.jobId !== jobId ||
    !isDeepStrictEqual(workflow.request, planWorkflowRequest(state))
  )
    throw new Error('Plan 缺少匹配的原 Workflow')
  return workflow
}

interface Cancellation {
  readonly plan: PlanSnapshot
  readonly job?: { readonly target: JobTarget; readonly snapshot: JobSnapshot }
}

export function createPlanService(
  persistence: HarnessPersistence,
  jobs: AgentJobComposition,
  workflows: WorkflowComposition,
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

  async function write<T>(
    scope: PersistenceScope,
    work: (tx: PersistenceTransaction) => Promise<T>,
    recover?: (view: PersistenceReadView) => Promise<T | null>,
    control = false,
  ) {
    if (scope.access !== 'write') throw unavailable()
    const result = await persistence.write(
      scope,
      async (tx) => ({ action: 'commit', value: await work(tx) }),
      { signal, ...(control && { priority: 'control' }) },
    )
    if (result.status === 'failed') throw result.cause
    if (result.status !== 'indeterminate') return result.value
    // 提交结果未知时只查询原提交证据，绝不重跑事务动作。
    const original =
      recover && (await persistence.read(scope, recover).catch(() => null))
    if (original != null) return original
    throw new JobCommandError(
      'RESULT_INDETERMINATE',
      'Plan 写入待核对原版本及关联',
      true,
    )
  }

  async function requireRoot(tx: PersistenceTransaction, threadId: string) {
    const found = await tx.threads.read(threadId)
    if (!found || found.thread.archived) throw stale()
    if (
      found.thread.origin.type !== 'root' ||
      found.thread.driver !== 'native-loop'
    )
      throw new JobCommandError(
        'CAPABILITY_UNSUPPORTED',
        'Plan 需要 Native Loop 根 Thread',
      )
  }

  async function snapshot(
    view: PersistenceReadView,
    state: PlanState,
  ): Promise<PlanSnapshot> {
    const { phase } = state
    if (phase.status !== 'submitted') return { ...state, workflow: null }
    const record = await readRun(view, state, phase.confirmation)
    return { ...state, workflow: await workflows.readSnapshot(view, record) }
  }

  async function replayConfirmation(
    view: PersistenceReadView,
    input: PlanConfirm,
  ) {
    const original = await view.plans?.findConfirmation(input.requestId)
    if (!original) return null
    const { state } = original
    if (
      state.planId !== input.planId ||
      state.threadId !== input.threadId ||
      state.revision !== input.expectedRevision
    )
      throw conflict()
    if (state.phase.status !== 'submitted') throw unavailable()
    const { confirmation } = state.phase
    await readRun(view, state, confirmation)
    return confirmation
  }

  /** 同一事务内确认原草稿并接纳 Workflow 与首节点 Job。 */
  async function stageConfirmation(
    tx: PersistenceTransaction,
    request: PlanConfirm,
  ) {
    const replay = await replayConfirmation(tx, request)
    if (replay) return replay
    const { threadId, planId, expectedRevision } = request
    const state = await readState(tx, { threadId, planId })
    if (state.revision !== expectedRevision) throw stale()
    if (state.phase.status === 'submitted') throw conflict()
    if (state.phase.status !== 'draft') throw stale()
    if (!tx.writePlans) throw unavailable()
    await requireRoot(tx, threadId)
    const run = await workflows.stageRun(
      tx,
      planWorkflowRequest(state),
      randomUUID(),
    )
    if (run === 'conflict') throw conflict()
    const submitted = await tx.writePlans.confirm(request, run.workflowRunId)
    if (submitted === 'conflict') throw conflict()
    if (submitted?.phase.status !== 'submitted') throw stale()
    return submitted.phase.confirmation
  }

  const service: PlanService = Object.freeze<PlanService>({
    create: (caller, input) =>
      invoke(async () => {
        const request = parse(PlanCreateSchema, input)
        const scope = await authorize(caller, request.threadId, 'submit')
        function existing(
          plan: PersistedPlan | null | undefined,
        ): PlanReceipt | null {
          if (!plan) return null
          if (!isDeepStrictEqual(plan.original, request)) throw conflict()
          return plan.receipt
        }
        return write(
          scope,
          async (tx) => {
            if (!tx.plans || !tx.writePlans) throw unavailable()
            const original = existing(await tx.plans.find(request.requestId))
            if (original) return original
            await requireRoot(tx, request.threadId)
            const plan = await tx.writePlans.insert(request, randomUUID())
            if (plan === 'conflict') throw conflict()
            return plan.receipt
          },
          async (view) => existing(await view.plans?.find(request.requestId)),
        )
      }),
    read: (caller, input) =>
      invoke(async () => {
        const target = parse(PlanTargetSchema, input)
        const scope = await authorize(caller, target.threadId, 'read')
        return persistence.read(
          scope,
          async (view) => snapshot(view, await readState(view, target)),
          { signal },
        )
      }),
    edit: (caller, input) =>
      invoke(async () => {
        const request = parse(PlanEditSchema, input)
        const scope = await authorize(caller, request.threadId, 'submit')
        return write(scope, async (tx) => {
          await requireRoot(tx, request.threadId)
          const edited = await tx.writePlans?.edit(request)
          if (!edited) throw stale()
          return edited
        })
      }),
    confirm: (caller, input) =>
      invoke(async () => {
        const request = parse(PlanConfirmSchema, input)
        const scope = await authorize(caller, request.threadId, 'submit')
        const confirmation = await write(
          scope,
          (tx) => stageConfirmation(tx, request),
          (view) => replayConfirmation(view, request),
        )
        jobs.afterCommit()
        return confirmation
      }),
    cancel: (caller, input) =>
      invoke(async () => {
        const request = parse(PlanRevisionTargetSchema, input)
        const { threadId, planId, expectedRevision } = request
        const target = { threadId, planId }
        const scope = await authorize(caller, threadId, 'cancel')
        let stagedJob: JobSnapshot | undefined
        const result = await write<Cancellation>(
          scope,
          async (tx) => {
            const state = await readState(tx, target)
            if (state.revision !== expectedRevision) throw stale()
            if (state.phase.status === 'cancelled')
              return { plan: { ...state, workflow: null } }
            if (state.phase.status === 'draft') {
              const cancelled = await tx.writePlans?.cancelDraft(request)
              if (!cancelled) throw stale()
              return { plan: { ...cancelled, workflow: null } }
            }
            const record = await readRun(tx, state, state.phase.confirmation)
            const { snapshot: workflow, job } =
              await workflows.stageCancellation(tx, {
                threadId,
                workflowRunId: record.receipt.workflowRunId,
              })
            stagedJob = job?.snapshot
            return { plan: { ...state, workflow }, ...(job && { job }) }
          },
          async (view) => {
            const state = await readState(view, target)
            if (
              state.revision !== expectedRevision ||
              state.phase.status === 'draft'
            )
              return null
            if (state.phase.status === 'cancelled')
              return { plan: { ...state, workflow: null } }
            const { confirmation } = state.phase
            const record = await readRun(view, state, confirmation)
            if (
              !stagedJob ||
              stagedJob.jobId !== confirmation.jobId ||
              !view.jobs
            )
              return null
            // 单 Agent 取消的权威事实在 Job 流水，读取本次比较写入的精确水位。
            const jobTarget = { threadId, jobId: confirmation.jobId }
            const [event] = await view.jobs.events(
              jobTarget,
              stagedJob.seq - 1,
              1,
            )
            if (!isDeepStrictEqual(event?.snapshot, stagedJob)) return null
            const job = await view.jobs.read(jobTarget)
            if (job?.kind !== 'agent') return null
            return {
              plan: {
                ...state,
                workflow: await workflows.readSnapshot(view, record),
              },
              job: { target: jobTarget, snapshot: job.snapshot },
            }
          },
          true,
        )
        if (result.job)
          jobs.afterCancel(
            scope.principal,
            result.job.target,
            result.job.snapshot,
          )
        return result.plan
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
