import { randomUUID } from 'node:crypto'
import {
  type PersistedWorkflowJob,
  workflowJobRunRequest,
} from '@browseros/harness-core-api/ports/job-execution'
import type { PersistenceTransaction } from '@browseros/harness-core-api/ports/persistence'
import type { JobTarget } from '@browseros/harness-protocol/domain/job'
import { JobCommandError, type JobsDependencies } from '../api'
import { claimOf } from './agent-handler'

/** 外键延迟到提交时验证，父槽可在同一事务内先释放，再接纳子 Job。 */
export async function stageWorkflowHandoff(
  tx: PersistenceTransaction,
  job: PersistedWorkflowJob,
  stageWorkflow: JobsDependencies['stageWorkflow'],
) {
  if (!tx.writeJobs) throw new Error('Jobs 写仓储未装配')
  const workflowRunId = randomUUID()
  if (!(await tx.writeJobs.bindWorkflow(claimOf(job), workflowRunId))) return
  const thread = await tx.threads.read(job.snapshot.threadId)
  if (
    !thread ||
    thread.thread.archived ||
    thread.thread.driver !== 'native-loop' ||
    thread.thread.origin.type !== 'root'
  )
    throw new JobCommandError(
      'STALE_RESOURCE',
      'Workflow Job 的 Native Loop 根 Thread 已失效',
    )
  const receipt = await stageWorkflow(
    tx,
    workflowJobRunRequest(job),
    workflowRunId,
  )
  if (receipt === 'conflict')
    throw new JobCommandError(
      'REQUEST_ID_CONFLICT',
      'Workflow Job 的定义版本或请求键已被占用',
    )
}

export async function cancelJobInTransaction(
  tx: PersistenceTransaction,
  target: JobTarget,
  cancelWorkflow: JobsDependencies['cancelWorkflow'],
) {
  if (!tx.jobs || !tx.writeJobs) throw new Error('Jobs 仓储未装配')
  const original = await tx.jobs.read(target)
  if (original?.kind === 'workflow') {
    const { workflowRunId, status } = original.snapshot
    if (workflowRunId && (status === 'running' || status === 'cancelling')) {
      const { threadId } = target
      const { job } = await cancelWorkflow(tx, { workflowRunId, threadId })
      const child = job?.snapshot
      if (child?.kind !== 'agent' || child.threadId !== threadId)
        throw new Error('Workflow 缺少原 Agent Job')
      return { job: await tx.writeJobs.cancel(target), child }
    }
  }
  return { job: await tx.writeJobs.cancel(target) }
}
