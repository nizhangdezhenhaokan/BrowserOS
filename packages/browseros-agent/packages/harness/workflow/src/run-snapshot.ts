import type { PersistenceReadView } from '@browseros/harness-core-api/ports/persistence'
import {
  type PersistedWorkflow,
  workflowAgentContinuationStatus,
  workflowNodeJobRequestId,
} from '@browseros/harness-core-api/ports/workflow'
import { JobCommandError } from '@browseros/harness-jobs/api'
import {
  isTerminalTurnStatus,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import type { AgentJobSnapshot } from '@browseros/harness-protocol/domain/job'
import {
  type WorkflowBoundNodeSnapshot,
  type WorkflowNodeSnapshot,
  type WorkflowRunSnapshot,
  type WorkflowRunTarget,
  type WorkflowStatus,
  type WorkflowToolNodeSnapshot,
  workflowNodes,
} from '@browseros/harness-protocol/domain/workflow'

export async function readWorkflowRecord(
  view: PersistenceReadView,
  target: WorkflowRunTarget,
) {
  if (!view.workflows) throw new Error('Workflow 仓储未装配')
  const record = await view.workflows.read(target)
  if (!record)
    throw new JobCommandError('STALE_RESOURCE', 'Workflow Run 不存在或已失效')
  return record
}

function projectNode(
  record: PersistedWorkflow,
  job: AgentJobSnapshot,
  nodeId: string,
  threadId: string,
): WorkflowBoundNodeSnapshot {
  const { profileId, receipt } = record
  if (
    job.threadId !== threadId ||
    job.profileId !== profileId ||
    job.jobRequestId !== workflowNodeJobRequestId(receipt.workflowRunId, nodeId)
  )
    throw new Error('Workflow 节点缺少匹配的原 Job')
  return {
    nodeId,
    jobId: job.jobId,
    kind: 'agent',
    status: job.status === 'claimed' ? 'running' : job.status,
    jobSeq: job.seq,
    turnId: job.turnId,
    failureCode: job.failureCode,
    ...(threadId !== receipt.threadId && { threadId }),
  }
}

async function readJobNode(
  view: PersistenceReadView,
  record: PersistedWorkflow,
  threadId: string,
  jobId: string,
  nodeId: string,
) {
  if (!view.jobs) throw new Error('Workflow Job 仓储未装配')
  const found = await view.jobs.read({ threadId, jobId })
  if (found?.kind !== 'agent' || found.snapshot.jobId !== jobId)
    throw new Error('Workflow 缺少原 Job')
  return projectNode(record, found.snapshot, nodeId, threadId)
}

function waitingNode(
  record: PersistedWorkflow,
  first: WorkflowStatus,
  nodeId: string,
): WorkflowNodeSnapshot {
  const failureCode = record.next?.failureCode ?? null
  const skipped = record.cancelRequested || canSkip(first)
  const threadId = record.next?.threadId
  return {
    nodeId,
    kind: 'agent',
    status:
      failureCode === 'WORKFLOW_INPUT_INDETERMINATE'
        ? 'skipped'
        : failureCode
          ? 'failed'
          : skipped
            ? 'skipped'
            : 'waiting',
    jobId: null,
    jobSeq: null,
    turnId: null,
    failureCode,
    ...(threadId && threadId !== record.receipt.threadId && { threadId }),
  }
}

function canSkip(status: WorkflowStatus) {
  return (
    status === 'failed' || status === 'cancelled' || status === 'interrupted'
  )
}

function toolNodeStatus(
  status: TurnStatus | undefined,
  failureCode: string | null,
  cancelled: boolean,
  first?: WorkflowStatus,
): WorkflowToolNodeSnapshot['status'] {
  if (status && isTerminalTurnStatus(status)) return status
  if (failureCode)
    return failureCode === 'WORKFLOW_INPUT_INDETERMINATE' ? 'skipped' : 'failed'
  if (status)
    return cancelled || status === 'cancelling' ? 'cancelling' : 'running'
  if (first) return cancelled || canSkip(first) ? 'skipped' : 'waiting'
  return cancelled ? 'cancelled' : 'queued'
}

function mixedRunStatus(
  first: WorkflowStatus,
  next: WorkflowToolNodeSnapshot,
): WorkflowStatus {
  if (next.conditionResult === 'not_matched') return 'completed'
  if (next.failureCode === 'WORKFLOW_INPUT_INDETERMINATE') return 'interrupted'
  if (next.status === 'waiting')
    return first === 'completed' ? 'running' : first
  if (next.status === 'skipped')
    return first === 'completed' ? 'cancelled' : first
  return next.status
}

async function projectToolNode(
  view: PersistenceReadView,
  record: PersistedWorkflow,
  first?: WorkflowBoundNodeSnapshot,
): Promise<WorkflowToolNodeSnapshot> {
  const { tool } = record
  if (!tool) throw new Error('Workflow 缺少原工具节点')
  const snapshot = tool.turnId
    ? await view.turns.read(tool.threadId, tool.turnId)
    : null
  if (
    tool.turnId &&
    (snapshot?.turn.driver !== 'tool-task' ||
      snapshot.turn.clientRequestId !== tool.turnRequestId)
  )
    throw new Error('Workflow 工具节点缺少匹配的原 Turn')
  const turn = snapshot?.turn
  if (first && turn && !tool.inputCheckpoint)
    throw new Error('Workflow 后续工具节点缺少原输入检查点')
  const status =
    tool.conditionResult === 'not_matched'
      ? 'skipped'
      : toolNodeStatus(
          turn?.status,
          tool.failureCode,
          record.cancelRequested,
          first?.status,
        )
  return {
    kind: 'tool-task',
    nodeId: tool.nodeId,
    threadId: tool.threadId,
    jobId: null,
    jobSeq: null,
    turnId: tool.turnId,
    status,
    failureCode: tool.failureCode ?? turn?.error?.code ?? null,
    ...(tool.inputCheckpoint && { inputCheckpoint: tool.inputCheckpoint }),
    ...(tool.conditionResult && { conditionResult: tool.conditionResult }),
  }
}

export async function readWorkflowSnapshot(
  view: PersistenceReadView,
  record: PersistedWorkflow,
): Promise<WorkflowRunSnapshot> {
  const { profileId, receipt } = record
  const { threadId, jobId, nodeId } = receipt
  const head =
    jobId === null
      ? await projectToolNode(view, record)
      : await readJobNode(view, record, threadId, jobId, nodeId)
  if (head.status === 'waiting' || head.status === 'skipped')
    throw new Error('Workflow 首节点没有有效状态')
  const [, next] = workflowNodes(record.request.definition)
  const base = { ...receipt, profileId, node: head }
  if (!next) return { ...base, status: head.status }
  if (next.kind === 'tool-task') {
    if (head.kind !== 'agent') throw new Error('Workflow 后续工具需要首 Agent')
    const tail = await projectToolNode(view, record, head)
    const status = mixedRunStatus(head.status, tail)
    return { ...base, status, nodes: [head, tail] }
  }
  const linked = record.next
  if (!linked) throw new Error('Workflow 缺少后续节点的持久状态')
  if (linked.jobId) {
    if (!linked.inputCheckpoint && !linked.toolOutputCheckpoint)
      throw new Error('Workflow 后续 Job 或输入检查点缺失')
    const tail = {
      ...(await readJobNode(
        view,
        record,
        linked.threadId,
        linked.jobId,
        next.nodeId,
      )),
      ...(linked.inputCheckpoint && {
        inputCheckpoint: linked.inputCheckpoint,
      }),
      ...(linked.toolOutputCheckpoint && {
        toolOutputCheckpoint: linked.toolOutputCheckpoint,
      }),
    }
    return {
      ...base,
      status: workflowAgentContinuationStatus(
        head.status,
        tail.status,
        linked.failureCode,
        record.cancelRequested,
      ),
      nodes: [head, tail],
    }
  }
  const tail = waitingNode(record, head.status, next.nodeId)
  const status = workflowAgentContinuationStatus(
    head.status,
    null,
    linked.failureCode,
    record.cancelRequested,
  )
  return { ...base, status, nodes: [head, tail] }
}
