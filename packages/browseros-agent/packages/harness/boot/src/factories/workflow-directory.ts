import type {
  HarnessPersistence,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import { JobCommandError, type JobsService } from '@browseros/harness-jobs/api'
import { BACKGROUND_AGENT } from '@browseros/harness-protocol/app/jobs'
import {
  isFinalWorkflow,
  isQueuedWorkflow,
  type SignedWorkflowLocate,
  type SignedWorkflowReceipt,
  type SignedWorkflowSubmit,
  type WorkflowAddress,
} from '@browseros/harness-protocol/app/workflow'
import { workflowNodes } from '@browseros/harness-protocol/domain/workflow'
import type { WorkflowService } from '@browseros/harness-workflow/api'
import {
  type BackgroundExecution,
  type BackgroundPolicy,
  type backgroundControl,
  rejected,
  stageBackgroundRoot,
  success,
} from './background-control'
import { originalNodes, originalRun, workflowRow } from './workflow-evidence'
import {
  matchesDefinition,
  materialize,
  queuedDefinition,
} from './workflow-template'

function address({
  choice,
  requestId,
  revision,
}: SignedWorkflowSubmit | SignedWorkflowLocate) {
  return { choice, requestId, revision }
}
async function lookup(
  view: PersistenceReadView,
  input: SignedWorkflowLocate,
): Promise<RuntimeResult<{ receipt: SignedWorkflowReceipt | null }>> {
  const run = await view.workflows?.find(input.requestId)
  const parent = await view.jobs?.find(input.requestId)
  if (!parent && !run) return success({ receipt: null })
  const conflict = () => rejected('REQUEST_ID_CONFLICT')
  if (isQueuedWorkflow(input.choice)) {
    if (
      run ||
      parent?.kind !== 'workflow' ||
      !matchesDefinition(parent.request, input) ||
      !(await view.jobs?.readRoot(BACKGROUND_AGENT, {
        threadId: parent.snapshot.threadId,
        jobId: parent.snapshot.jobId,
      }))
    )
      return conflict()
    const { jobId, threadId } = parent.snapshot
    return success({
      receipt: {
        ...address(input),
        mode: 'queue',
        threadId,
        jobId,
        definitionRevision: parent.request.definition.revision,
      },
    })
  }
  if (
    parent ||
    !run ||
    !matchesDefinition(run.request, input) ||
    !(await view.workflows?.readRoot(run.receipt))
  )
    return conflict()
  const { threadId, workflowRunId } = run.receipt
  return success({
    receipt: {
      ...address(input),
      mode: 'direct',
      threadId,
      workflowRunId,
      definitionRevision: run.receipt.revision,
    },
  })
}

export function workflowDirectory(
  bind: ReturnType<typeof backgroundControl>['bind'],
  persistence: HarnessPersistence,
  policy: BackgroundPolicy,
  jobs: JobsService,
  flows: WorkflowService,
  now: () => number,
) {
  async function submit(
    { caller, check }: BackgroundExecution,
    input: SignedWorkflowSubmit,
  ): Promise<RuntimeResult<SignedWorkflowReceipt>> {
    if (
      input.revision !== policy.revision ||
      !policy.choices?.includes(input.choice)
    )
      return rejected()
    const request = materialize(input, policy.statistics)
    const { threadId, definition, requestId } = request
    const common = {
      ...address(input),
      threadId,
      definitionRevision: definition.revision,
    }
    const root = (
      tx: Parameters<typeof stageBackgroundRoot>[0],
      id: string,
      kind: 'agent' | 'tool-task',
    ) =>
      stageBackgroundRoot(
        tx,
        caller.principal.profileId,
        id,
        now(),
        kind === 'agent' ? 'native-loop' : 'tool-task',
      )
    if (isQueuedWorkflow(input.choice)) {
      const result = await jobs.submit(
        caller,
        {
          kind: 'workflow',
          jobRequestId: requestId,
          threadId,
          definition: queuedDefinition(definition),
        },
        {
          check,
          async prepare(tx) {
            if (await tx.workflows?.find(requestId))
              throw new JobCommandError('REQUEST_ID_CONFLICT', '原请求已使用')
            await root(tx, threadId, 'agent')
          },
        },
      )
      return result.ok
        ? success({ ...common, mode: 'queue', jobId: result.value.jobId })
        : result
    }
    const result = await flows.submit(caller, request, {
      check,
      async prepare(tx) {
        if (await tx.jobs?.find(requestId))
          throw new JobCommandError('REQUEST_ID_CONFLICT', '原请求已使用')
        const [first, next] = workflowNodes(definition)
        await root(tx, threadId, first.kind)
        if (next && 'threadId' in next) await root(tx, next.threadId, next.kind)
      },
    })
    return result.ok
      ? success({
          ...common,
          mode: 'direct',
          workflowRunId: result.value.workflowRunId,
        })
      : result
  }
  async function detail(
    { scope, signal }: BackgroundExecution,
    target: WorkflowAddress,
    includeNodes: boolean,
  ) {
    return persistence.read(
      scope,
      async (view) => {
        const entry = await view.workflows?.readRoot(target)
        if (!entry) return null
        const run = await originalRun(view, entry)
        const { parentJobId, record } = entry
        return {
          run: workflowRow(run, parentJobId),
          nodes: includeNodes
            ? await originalNodes(view, scope, record, run)
            : [],
          cancelRequested: record.cancelRequested,
          canCancel:
            policy.allows('workflow/cancel') &&
            !isFinalWorkflow(run.status) &&
            !record.cancelRequested &&
            run.status !== 'cancelling' &&
            (!parentJobId || policy.allows('jobs/cancel')),
        }
      },
      signal ? { signal } : undefined,
    )
  }
  return {
    'workflow/list': bind(
      'workflow/list',
      async ({ scope, signal }, params) => {
        const choices = policy.allows('workflow/submit')
          ? [...(policy.choices ?? [])]
          : []
        const page = await persistence
          .read(
            scope,
            async (view) => {
              if (!view.workflows) return null
              const { items, nextCursor } =
                await view.workflows.listRoots(params)
              const rows = []
              for (const entry of items)
                rows.push(
                  workflowRow(
                    await originalRun(view, entry),
                    entry.parentJobId,
                  ),
                )
              return {
                items: rows,
                nextCursor,
                choices,
                submitRevision: choices.length ? policy.revision : null,
                canObserve: policy.allows('jobs/watch'),
              }
            },
            signal ? { signal } : undefined,
          )
          .catch(() => null)
        return page ? success(page) : rejected()
      },
    ),
    'workflow/submit': bind('workflow/submit', submit),
    'workflow/admission/read': bind(
      'workflow/admission/read',
      ({ scope, signal }, params) =>
        persistence.read(
          scope,
          (view) => lookup(view, params),
          signal ? { signal } : undefined,
        ),
    ),
    'workflow/read': bind('workflow/read', async (execution, target) => {
      const found = await detail(execution, target, true)
      return found ? success(found) : rejected()
    }),
    'workflow/cancel': bind('workflow/cancel', async (execution, target) => {
      const found = await detail(execution, target, false)
      if (!found?.canCancel) return rejected()
      const { caller, check } = execution
      const id = found.run.parentJobId
      const result = id
        ? await jobs.cancel(
            caller,
            { threadId: target.threadId, jobId: id },
            check,
          )
        : await flows.cancel(caller, target, check)
      if (!result.ok) return result
      const actual = await detail(execution, target, false)
      return actual ? success(actual.run) : rejected()
    }),
  }
}
