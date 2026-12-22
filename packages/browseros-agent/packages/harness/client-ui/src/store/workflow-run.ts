import {
  isFinalWorkflow,
  type WorkflowAddress,
  type WorkflowDetail,
  type WorkflowNode,
  type WorkflowPage,
  type WorkflowRow,
} from '@browseros/harness-protocol/app/workflow'
import type { JobReader } from './jobs'
import {
  type BackgroundReader,
  createTaskDirectory,
  sameTask,
  type TaskKey,
  type TaskWatch,
} from './task-directory'

export function workflowKey({ threadId, workflowRunId }: WorkflowAddress) {
  return { threadId, id: workflowRunId }
}
type Configuration = Omit<WorkflowPage, 'items' | 'nextCursor'>
export type WorkflowReader = BackgroundReader<
  WorkflowRow,
  WorkflowDetail,
  Configuration
>
export type WorkflowWatch = TaskWatch<WorkflowReader>
export type TaskCenterWatch = {
  jobs: TaskWatch<JobReader>
  workflow: WorkflowWatch
}
export function createWorkflowDirectory() {
  return createTaskDirectory<WorkflowRow, WorkflowDetail, Configuration>(
    workflowKey,
  )
}

function consistent(before: WorkflowNode, now: WorkflowNode) {
  if (
    before.nodeId !== now.nodeId ||
    before.threadId !== now.threadId ||
    before.kind !== now.kind ||
    before.throughSeq > now.throughSeq
  )
    return false
  if (
    before.execution &&
    (now.execution?.turnId !== before.execution.turnId ||
      before.execution.acceptedSeq !== now.execution.acceptedSeq)
  )
    return false
  if (
    before.job &&
    (before.job.jobId !== now.job?.jobId || before.job.seq > now.job.seq)
  )
    return false
  if (
    before.checkpoint &&
    JSON.stringify(before.checkpoint) !== JSON.stringify(now.checkpoint)
  )
    return false
  if (before.condition && before.condition !== now.condition) return false
  if (before.invocation) {
    const next = now.invocation
    if (
      !next ||
      next.invocationId !== before.invocation.invocationId ||
      (before.invocation.claimed && !next.claimed)
    )
      return false
    if (
      before.invocation.dispatch === 'dispatched' &&
      next.dispatch !== 'dispatched'
    )
      return false
  }
  return true
}
/** 运行没有独立 seq。只比对同一运行的稳定身份、节点检查点和各自的水位。 */
export function verifyWorkflow(
  key: TaskKey,
  prior: WorkflowDetail | null,
  value: WorkflowDetail,
) {
  const row = value.run
  if (!sameTask(key, workflowKey(row))) throw Error('工作流身份已变化')
  if (!prior) return value
  const previous = prior.run
  if (
    !sameTask(key, workflowKey(previous)) ||
    previous.revision !== row.revision ||
    previous.workflowId !== row.workflowId ||
    previous.createdAt !== row.createdAt ||
    previous.parentJobId !== row.parentJobId ||
    (isFinalWorkflow(previous.status) && row.status !== previous.status) ||
    (prior.cancelRequested && !value.cancelRequested) ||
    prior.nodes.length !== value.nodes.length ||
    prior.nodes.some(
      (node, index) =>
        !value.nodes[index] || !consistent(node, value.nodes[index]),
    )
  )
    throw Error('原运行与节点证据冲突')
  return value
}
