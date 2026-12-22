import type { CallerAccessResolver } from '@browseros/harness-core/access/caller-access'
import { turnTextDigest } from '@browseros/harness-core/runtime/text-digest'
import type { PersistedJob } from '@browseros/harness-core-api/ports/job-execution'
import type {
  HarnessPersistence,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { JobsService } from '@browseros/harness-jobs/api'
import { classifyFailure } from '@browseros/harness-protocol/app/diagnostics'
import {
  BACKGROUND_AGENT,
  isFinalJob,
  type JobProgress,
  type JobRow,
  type SignedJobLocate,
} from '@browseros/harness-protocol/app/jobs'
import type {
  JobSnapshot,
  JobTarget,
} from '@browseros/harness-protocol/domain/job'
import type { WorkflowService } from '@browseros/harness-workflow/api'
import {
  type BackgroundPolicy,
  backgroundControl,
  backgroundThread,
  originalJobTurn,
  rejected,
  stageBackgroundRoot,
  success,
} from './background-control'
import { workflowDirectory } from './workflow-directory'

function progress(job: JobSnapshot): JobProgress {
  const { seq, status, turnId, updatedAt } = job
  return {
    seq,
    status,
    turnId,
    updatedAt,
    workflowRunId: job.kind === 'workflow' ? job.workflowRunId : null,
    failure: job.failureCode ? classifyFailure(job.failureCode) : null,
  }
}
export function backgroundJob(
  record: PersistedJob,
  snapshot = record.snapshot,
): JobRow {
  const { threadId, jobId, createdAt, kind } = snapshot
  if (
    record.kind !== kind ||
    record.snapshot.jobId !== jobId ||
    record.snapshot.threadId !== threadId
  )
    throw new Error('任务归属不一致')
  return {
    threadId,
    jobId,
    kind,
    createdAt,
    ...progress(snapshot),
    priority: record.request.priority,
    deadlineAt:
      record.kind === 'agent' ? (record.request.deadlineAt ?? null) : null,
  }
}

async function findSubmission(
  view: PersistenceReadView,
  params: SignedJobLocate,
) {
  const { jobRequestId, revision, textDigest } = params
  const found = await view.jobs?.find(jobRequestId)
  if (!found) return success({ receipt: null })
  const threadId = backgroundThread('job', revision, jobRequestId)
  const { jobId, createdAt } = found.snapshot
  if (
    found.kind !== 'agent' ||
    threadId !== found.snapshot.threadId ||
    found.request.input.length !== 1 ||
    !found.request.input[0] ||
    turnTextDigest(found.request.input[0].text) !== textDigest ||
    found.request.priority !== 0 ||
    found.request.deadlineAt !== undefined ||
    found.request.budget !== undefined ||
    !(await view.jobs?.readRoot(BACKGROUND_AGENT, { threadId, jobId }))
  )
    return rejected('REQUEST_ID_CONFLICT')
  return success({
    receipt: { threadId, jobId, createdAt, jobRequestId, revision },
  })
}

export function bindJobDirectory(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  policy: BackgroundPolicy | undefined,
  jobs: JobsService | null,
  workflows: WorkflowService | null,
  now: () => number,
) {
  if (!policy || !jobs || !workflows) return null
  const { bind, observe } = backgroundControl(access, persistence, policy)
  const flow = workflowDirectory(
    bind,
    persistence,
    policy,
    jobs,
    workflows,
    now,
  )
  const root = (view: PersistenceReadView, target: JobTarget) =>
    view.jobs?.readRoot(BACKGROUND_AGENT, {
      threadId: target.threadId,
      jobId: target.jobId,
    })
  const canCancel = (record: PersistedJob) =>
    policy.allows('jobs/cancel') &&
    (record.kind === 'agent' || policy.allows('workflow/cancel')) &&
    !isFinalJob(record.snapshot.status) &&
    record.snapshot.status !== 'cancelling'
  return {
    ...flow,
    'jobs/list': bind('jobs/list', async ({ scope, signal }, params) => {
      const page = await persistence
        .read(
          scope,
          async (view) => view.jobs?.listRoots(BACKGROUND_AGENT, params),
          signal ? { signal } : undefined,
        )
        .catch(() => null)
      if (!page) return rejected()
      return success({
        items: page.items.map((item) => backgroundJob(item)),
        nextCursor: page.nextCursor,
        canObserve: policy.allows('jobs/watch'),
        submitRevision: policy.allows('jobs/submit') ? policy.revision : null,
      })
    }),
    'jobs/read': bind('jobs/read', async ({ scope, signal }, target) =>
      persistence.read(
        scope,
        async (view) => {
          const record = await root(view, target)
          if (!record) return rejected()
          const execution = await originalJobTurn(view, scope, record)
          if (record.snapshot.turnId && !execution) return rejected()
          return success({
            job: backgroundJob(record),
            execution,
            canCancel: canCancel(record),
            canReadEvents: policy.allows('jobs/events/read'),
          })
        },
        signal ? { signal } : undefined,
      ),
    ),
    'jobs/events/read': bind(
      'jobs/events/read',
      async ({ caller, scope, signal }, params) => {
        const { threadId, jobId, afterSeq, limit } = params
        const record = await persistence.read(
          scope,
          async (view) => root(view, params),
          signal ? { signal } : undefined,
        )
        if (!record || afterSeq > record.snapshot.seq) return rejected()
        const throughSeq = record.snapshot.seq
        const response = await jobs.readEvents(
          caller,
          { threadId, jobId },
          afterSeq,
          limit ?? 8,
        )
        if (!response.ok) return response
        const items: JobProgress[] = []
        for (const {
          aggregateId,
          profileId,
          seq,
          snapshot,
        } of response.value) {
          if (seq > throughSeq) break
          if (
            profileId !== scope.principal.profileId ||
            aggregateId !== jobId ||
            snapshot.threadId !== threadId ||
            snapshot.kind !== record.kind ||
            snapshot.jobRequestId !== record.request.jobRequestId ||
            seq !== afterSeq + items.length + 1
          )
            return rejected()
          items.push(progress(snapshot))
        }
        if (afterSeq < throughSeq && !items.length) return rejected()
        return success({ threadId, jobId, afterSeq, throughSeq, items })
      },
    ),
    'jobs/submit': bind('jobs/submit', async ({ caller, check }, params) => {
      const { revision, text, jobRequestId } = params
      if (revision !== policy.revision) return rejected()
      const threadId = backgroundThread('job', revision, jobRequestId)
      const result = await jobs.submit(
        caller,
        { threadId, jobRequestId, input: [{ type: 'text', text }] },
        {
          prepare: (tx) =>
            stageBackgroundRoot(
              tx,
              caller.principal.profileId,
              threadId,
              now(),
            ),
          check,
        },
      )
      if (!result.ok) return result
      return success({ ...result.value, revision })
    }),
    'jobs/admission/read': bind(
      'jobs/admission/read',
      ({ scope, signal }, params) =>
        persistence.read(
          scope,
          (view) => findSubmission(view, params),
          signal ? { signal } : undefined,
        ),
    ),
    'jobs/cancel': bind(
      'jobs/cancel',
      async ({ caller, scope, check }, target) => {
        const record = await persistence.read(scope, async (view) =>
          root(view, target),
        )
        if (!record || !canCancel(record)) return rejected()
        const result = await jobs.cancel(caller, target, check)
        if (!result.ok) return result
        return success(backgroundJob(record, result.value))
      },
    ),
    onRevoke: policy.onRevoke,
    watch: observe(async (view, target) =>
      'jobId' in target
        ? policy.allows('jobs/list') && !!(await root(view, target))
        : policy.allows('workflow/list') &&
          !!(await view.workflows?.readRoot(target)),
    ),
  }
}
