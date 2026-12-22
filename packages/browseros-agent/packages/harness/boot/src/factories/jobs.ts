import type { HarnessCore } from '@browseros/harness-core/create-harness-core'
import type { JobsOptions } from '@browseros/harness-jobs/api'
import { createJobsService } from '@browseros/harness-jobs/service'
import type { SqliteStorage } from '@browseros/harness-storage/api'
import { createWorkflowService } from '@browseros/harness-workflow/service'
import { bindGoal } from './goal'
import { bindPlan } from './plan'

export function bindJobs(
  options: JobsOptions | undefined,
  hostEpoch: string,
  now: () => number,
  storage: SqliteStorage,
  core: HarnessCore,
  enableToolNodes: boolean,
  backgroundOnly = false,
) {
  if (!options)
    return {
      jobs: null,
      workflows: null,
      goals: null,
      plans: null,
      owner: undefined,
    }
  const toolTasks = enableToolNodes ? core.owner.toolTasks : undefined
  const jobs = createJobsService({
    ...options,
    hostEpoch,
    now,
    resolveScope: options.resolveScope.bind(options),
    persistence: storage.persistence,
    execution: core.owner.agentJobs,
    selectJob: storage.owner.selectJob,
    stageWorkflow: (tx, request, runId) =>
      workflows.stageRun(tx, request, runId),
    cancelWorkflow: (tx, target) => workflows.stageCancellation(tx, target),
  })
  const workflows = createWorkflowService(
    storage.persistence,
    jobs.composition,
    {
      hostEpoch,
      selectContinuation: storage.owner.selectWorkflowContinuation,
      pollIntervalMs: options.pollIntervalMs ?? 100,
      ...(options.onWorkerError && {
        onWorkerError: options.onWorkerError.bind(options),
      }),
    },
    toolTasks && {
      select: storage.owner.selectWorkflowToolNode,
      start: (task, { workflowRunId, threadId }) =>
        toolTasks.start(task, { workflowRunId, threadId }),
      interrupt: ({ principal, workflowRunId, threadId }, turnId) =>
        toolTasks.interruptWorkflow({
          principal,
          workflow: { workflowRunId, threadId },
          turnId,
        }),
    },
  )
  const goals = backgroundOnly ? null : bindGoal(storage, jobs.composition, now)
  const plans = backgroundOnly
    ? null
    : bindPlan(storage, jobs.composition, workflows)
  return {
    goals: goals?.service ?? null,
    plans: plans?.service ?? null,
    jobs: jobs.service,
    workflows: workflows.service,
    owner: {
      reconcile: jobs.reconcile,
      start() {
        jobs.start()
        workflows.start()
        goals?.start()
        plans?.start()
      },
      stop() {
        plans?.stop()
        goals?.stop()
        workflows.stop()
        jobs.stop()
      },
      async drain() {
        await plans?.drain()
        await goals?.drain()
        await workflows.drain()
        await jobs.drain()
      },
    },
  }
}
