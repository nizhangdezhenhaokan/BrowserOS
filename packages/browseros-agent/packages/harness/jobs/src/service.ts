import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type {
  JobClaim,
  JobOwnerTarget,
  JobReader,
  JobWriter,
  PersistedAgentJob,
  PersistedJob,
  PersistedWorkflowJob,
} from '@browseros/harness-core-api/ports/job-execution'
import type {
  PersistenceScope,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  type JobRequest,
  JobRequestSchema,
  type JobSnapshot,
  type JobTarget,
  JobTargetSchema,
} from '@browseros/harness-protocol/domain/job'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import {
  type AgentJobComposition,
  type JobCaller,
  JobCommandError as JobFailure,
  type JobsDependencies,
  type JobsService,
} from './api'
import { recoverJob } from './lifecycle/recovery'
import { createJobDispatcher } from './queue/dispatch'
import { claimOf, dispatchAgentJob } from './registry/agent-handler'
import {
  cancelJobInTransaction,
  stageWorkflowHandoff,
} from './registry/workflow-handler'

type Operation = 'submit' | 'read' | 'cancel' | 'maintain'

function unavailable() {
  return new JobFailure('HOST_UNAVAILABLE', 'Jobs 当前不可用', true)
}

function stale() {
  return new JobFailure('STALE_RESOURCE', 'Job 不存在或已失效')
}

function projectionTarget({ threadId, jobId }: JobTarget): JobTarget {
  return { threadId, jobId }
}

export function createJobsService(dependencies: JobsDependencies) {
  const { hostEpoch, execution, persistence } = dependencies
  const resolveScope = dependencies.resolveScope.bind(dependencies)
  const selectJob = dependencies.selectJob.bind(dependencies)
  const now = dependencies.now.bind(dependencies)
  const maxQueued = dependencies.maxQueuedPerProfile ?? 32
  const intervalMs = dependencies.pollIntervalMs ?? 100
  if (
    !Number.isSafeInteger(maxQueued) ||
    maxQueued < 1 ||
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 10 ||
    intervalMs > 60_000
  )
    throw new Error('Jobs 容量或轮询间隔无效')

  const lifetime = new AbortController()
  const operations = new Set<Promise<unknown>>()
  let accepting = false
  let pendingAdmissionSettlement:
    | { claim: JobClaim; failureCode?: string }
    | undefined
  let afterDenied: JobOwnerTarget | undefined

  function report(cause: unknown) {
    dependencies.onWorkerError?.(cause)
  }

  async function authorize(
    input: JobCaller,
    threadId: string,
    operation: Operation,
    signal: AbortSignal,
  ): Promise<PersistenceScope> {
    signal.throwIfAborted()
    JsonValueSchema.parse(input)
    const caller = structuredClone(input)
    if (
      caller.type !== 'internal' ||
      caller.hostEpoch !== hostEpoch ||
      !caller.principal.profileId ||
      !caller.principal.subjectId
    )
      throw new JobFailure('PERMISSION_DENIED', 'Job 调用者不属于当前 Host')
    const { profileId, subjectId } = caller.principal
    const decision = await resolveScope({ caller, threadId, operation }, signal)
    signal.throwIfAborted()
    JsonValueSchema.parse(decision)
    const scope = structuredClone(decision)
    if (
      !scope ||
      scope.hostEpoch !== hostEpoch ||
      scope.access !== (operation === 'read' ? 'read' : 'write') ||
      scope.principal.profileId !== profileId ||
      scope.principal.subjectId !== subjectId
    )
      throw new JobFailure('PERMISSION_DENIED', 'Job 访问范围未获授权')
    return scope
  }

  function read<T>(
    scope: PersistenceScope,
    work: (reader: JobReader) => Promise<T>,
    signal?: AbortSignal,
  ) {
    return persistence.read(
      scope,
      (view) => {
        if (!view.jobs) throw unavailable()
        return work(view.jobs)
      },
      signal ? { signal } : undefined,
    )
  }

  async function writeTransaction<T>(
    scope: PersistenceScope,
    work: (tx: PersistenceTransaction) => Promise<T>,
    control = false,
    check?: () => void,
  ): Promise<T> {
    if (scope.access !== 'write') throw unavailable()
    const result = await persistence.write<T>(
      scope,
      async (tx) => {
        check?.()
        return {
          action: 'commit',
          value: await work(tx),
          ...(check && {
            checkCommit: () => {
              check()
              return undefined
            },
          }),
        }
      },
      control ? { priority: 'control' } : undefined,
    )
    if (result.status === 'committed') return result.value
    if (result.status === 'indeterminate')
      throw new JobFailure('RESULT_INDETERMINATE', 'Job 写入待核对原请求', true)
    if (result.status === 'failed') throw result.cause
    throw unavailable()
  }

  function write<T>(
    scope: PersistenceScope,
    work: (writer: JobWriter) => Promise<T>,
    control = false,
  ) {
    return writeTransaction(
      scope,
      (tx) => {
        if (!tx.writeJobs) throw unavailable()
        return work(tx.writeJobs)
      },
      control,
    )
  }

  function ownerScope(target: JobOwnerTarget, signal: AbortSignal) {
    return authorize(
      { type: 'internal', hostEpoch, principal: target.principal },
      target.threadId,
      'maintain',
      signal,
    )
  }

  async function enqueue(writer: JobWriter, request: JobRequest) {
    const job = await writer.enqueue({
      request,
      jobId: randomUUID(),
      turnRequestId: `job:${randomUUID()}`,
      maxQueued,
    })
    if (job === 'conflict')
      throw new JobFailure('REQUEST_ID_CONFLICT', 'Job 请求键已被占用')
    if (job === 'full')
      throw new JobFailure('RESOURCE_EXHAUSTED', 'Profile Job 队列已满', true)
    return job
  }

  async function claimAndStart(
    target: JobOwnerTarget,
    scope: PersistenceScope,
    signal: AbortSignal,
  ) {
    const key = projectionTarget(target)
    const token = randomUUID()
    let job: PersistedJob | null
    try {
      job = await write(scope, (writer) => writer.claim(key, token, now()))
    } catch (cause) {
      if (
        !(cause instanceof JobFailure) ||
        cause.code !== 'RESULT_INDETERMINATE'
      )
        throw cause
      job = await read(scope, (reader) => reader.read(key))
      if (job?.snapshot.status !== 'claimed' || job.claimToken !== token)
        throw cause
    }
    if (!job || signal.aborted) return
    if (job.kind === 'workflow') return dispatchWorkflow(target, job, signal)
    const claim = claimOf(job)
    const outcome = await dispatchAgentJob(execution, target, job)
    if (outcome.status === 'busy') pendingAdmissionSettlement = { claim }
    if (outcome.status === 'rejected')
      pendingAdmissionSettlement = { claim, failureCode: outcome.code }
  }

  async function dispatchWorkflow(
    target: JobOwnerTarget,
    job: PersistedWorkflowJob,
    signal: AbortSignal,
  ) {
    const claim = claimOf(job)
    try {
      const scope = await authorize(
        { type: 'internal', hostEpoch, principal: target.principal },
        target.threadId,
        'submit',
        signal,
      )
      await writeTransaction(scope, (tx) =>
        stageWorkflowHandoff(tx, job, dependencies.stageWorkflow),
      )
    } catch (cause) {
      if (!(cause instanceof JobFailure)) throw cause
      // 下次选择读取原认领或已提交的子节点，避免根据回执猜测交接结果。
      if (cause.code === 'RESULT_INDETERMINATE') return
      pendingAdmissionSettlement = cause.retryable
        ? { claim }
        : { claim, failureCode: cause.code }
    }
  }

  async function settleActive(
    target: JobOwnerTarget,
    scope: PersistenceScope,
    job: PersistedAgentJob,
    signal: AbortSignal,
  ) {
    const { turnId } = job.snapshot
    if (!job.claimToken || turnId === null) return
    if (job.snapshot.status === 'cancelling') execution.interrupt(target)
    const current = await persistence.read(
      scope,
      (view) => view.turns.read(target.threadId, turnId),
      { signal },
    )
    if (!current || !isTerminalTurnStatus(current.turn.status)) return
    const claim = claimOf(job)
    await write(scope, (writer) => writer.settle(claim), true)
  }

  async function cycle() {
    const { signal } = lifetime
    execution.reconcileAdmissions()
    const target = await selectJob(now(), true, afterDenied)
    afterDenied = undefined
    if (!target || signal.aborted) return
    const scope = await ownerScope(target, signal).catch((cause: unknown) => {
      // 仅让后续排队项取得一次机会，Storage 始终优先返回已有认领。
      if (cause instanceof JobFailure && cause.code === 'PERMISSION_DENIED')
        afterDenied = target
      throw cause
    })
    const job = await read(
      scope,
      (reader) => reader.read(projectionTarget(target)),
      signal,
    )
    if (!job || signal.aborted) return
    // 接纳明确未发生时，暂时无法写入 Job 收尾也只重试记账。
    if (pendingAdmissionSettlement) {
      const { claim, failureCode } = pendingAdmissionSettlement
      if (job.snapshot.jobId === claim.jobId && job.claimToken === claim.token)
        await write(scope, (writer) =>
          failureCode === undefined
            ? writer.release(claim, now() + Math.max(intervalMs, 1000))
            : writer.settle(claim, failureCode),
        )
      pendingAdmissionSettlement = undefined
    } else if (job.snapshot.status === 'queued') {
      await claimAndStart(target, scope, signal)
    } else if (job.kind === 'agent') {
      await settleActive(target, scope, job, signal)
    } else if (job.snapshot.status === 'claimed') {
      await dispatchWorkflow(target, job, signal)
    }
  }

  const dispatcher = createJobDispatcher(cycle, intervalMs, report)

  function afterCancel(
    principal: ExecutionPrincipal,
    target: JobTarget,
    job: JobSnapshot,
  ) {
    if (job.kind === 'agent' && job.status === 'cancelling')
      execution.interrupt({ ...target, principal })
    dispatcher.wake()
  }

  async function reconcile(signal: AbortSignal) {
    signal.throwIfAborted()
    const target = await selectJob(now(), false)
    if (!target) return
    const scope = await ownerScope(target, signal)
    const pending = pendingAdmissionSettlement
    if (pending?.failureCode && pending.claim.jobId === target.jobId) {
      const { claim, failureCode } = pending
      if (
        await write(scope, (writer) => writer.settle(claim, failureCode), true)
      )
        return
    }
    await recoverJob(
      target,
      (key) =>
        read(scope, (reader) => reader.read(projectionTarget(key)), signal),
      (_key, work) => write(scope, work, true),
    )
  }

  function invoke<T>(work: () => Promise<T>): Promise<RuntimeResult<T>> {
    const task = (async () => {
      try {
        if (!accepting) throw unavailable()
        return { ok: true, value: await work() } as const
      } catch (cause) {
        const error = cause instanceof JobFailure ? cause : unavailable()
        if (!(cause instanceof JobFailure)) {
          try {
            report(cause)
          } catch {
            /* 诊断失败与调用结果隔离 */
          }
        }
        return {
          ok: false,
          error: {
            message: error.message,
            data: { code: error.code, retryable: error.retryable },
          },
        } as const
      }
    })()
    operations.add(task)
    void task.then(() => operations.delete(task))
    return task
  }

  const service: JobsService = Object.freeze<JobsService>({
    submit: (caller, input, guard) =>
      invoke(async () => {
        const parsed = JobRequestSchema.safeParse(input)
        if (!parsed.success)
          throw new JobFailure('CAPABILITY_UNSUPPORTED', 'Job 请求格式无效')
        const request = parsed.data
        const scope = await authorize(
          caller,
          request.threadId,
          'submit',
          lifetime.signal,
        )
        let job: PersistedJob
        try {
          job = await writeTransaction(
            scope,
            async (tx) => {
              if (!tx.writeJobs) throw unavailable()
              // 先查旧键，冲突或重复提交均不新建 Thread。
              if (guard && !(await tx.jobs?.find(request.jobRequestId)))
                await guard.prepare(tx)
              return enqueue(tx.writeJobs, request)
            },
            false,
            guard?.check,
          )
        } catch (cause) {
          if (
            !(cause instanceof JobFailure) ||
            cause.code !== 'RESULT_INDETERMINATE'
          )
            throw cause
          const existing = await read(scope, (reader) =>
            reader.find(request.jobRequestId),
          ).catch(() => null)
          if (!existing || !isDeepStrictEqual(existing.request, request))
            throw cause
          job = existing
        }
        dispatcher.wake()
        const { jobId, threadId, jobRequestId, createdAt } = job.snapshot
        return { jobId, threadId, jobRequestId, createdAt }
      }),
    read: (caller, input) =>
      invoke(async () => {
        const target = JobTargetSchema.parse(input)
        const scope = await authorize(
          caller,
          target.threadId,
          'read',
          lifetime.signal,
        )
        const job = await read(
          scope,
          (reader) => reader.read(target),
          lifetime.signal,
        )
        if (!job) throw stale()
        return job.snapshot
      }),
    readEvents: (caller, input, afterSeq, limit) =>
      invoke(async () => {
        const target = JobTargetSchema.parse(input)
        const scope = await authorize(
          caller,
          target.threadId,
          'read',
          lifetime.signal,
        )
        return read(
          scope,
          (reader) => reader.events(target, afterSeq, limit),
          lifetime.signal,
        )
      }),
    cancel: (caller, input, check) =>
      invoke(async () => {
        const target = JobTargetSchema.parse(input)
        const scope = await authorize(
          caller,
          target.threadId,
          'cancel',
          lifetime.signal,
        )
        const { job, child } = await writeTransaction(
          scope,
          (tx) =>
            cancelJobInTransaction(tx, target, dependencies.cancelWorkflow),
          true,
          check,
        )
        if (!job) throw stale()
        afterCancel(
          scope.principal,
          child ? projectionTarget(child) : target,
          child ?? job,
        )
        return job
      }),
  })

  return {
    service,
    composition: Object.freeze<AgentJobComposition>({
      authorize(caller, threadId, operation, signal) {
        if (!accepting) return Promise.reject(unavailable())
        return authorize(caller, threadId, operation, signal)
      },
      async enqueue(writer, request) {
        const job = await enqueue(writer, request)
        if (job.kind !== 'agent') throw new Error('Workflow 节点需要 Agent Job')
        return job
      },
      afterCommit: dispatcher.wake,
      afterCancel,
    }),
    reconcile,
    start() {
      if (lifetime.signal.aborted || accepting) return
      accepting = true
      dispatcher.start()
    },
    stop() {
      accepting = false
      lifetime.abort()
      dispatcher.stop()
    },
    async drain() {
      await dispatcher.wait()
      await Promise.all(operations)
      await reconcile(new AbortController().signal)
    },
  }
}
