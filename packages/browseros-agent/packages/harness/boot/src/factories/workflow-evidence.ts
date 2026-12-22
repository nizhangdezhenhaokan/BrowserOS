import { isDeepStrictEqual } from 'node:util'
import { readBoundTurn } from '@browseros/harness-core/runtime/turn-controller'
import { workflowJobRunRequest } from '@browseros/harness-core-api/ports/job-execution'
import type {
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  PersistedWorkflow,
  WorkflowDirectoryEntry,
} from '@browseros/harness-core-api/ports/workflow'
import {
  BACKGROUND_AGENT,
  WORKFLOW_TOOL_AGENT,
} from '@browseros/harness-protocol/app/thread'
import {
  WorkflowChoiceSchema,
  type WorkflowNode,
  type WorkflowRow,
} from '@browseros/harness-protocol/app/workflow'
import {
  type WorkflowRunSnapshot,
  type WorkflowToolNode,
  workflowNodes,
} from '@browseros/harness-protocol/domain/workflow'
import { readWorkflowSnapshot } from '@browseros/harness-workflow/run-snapshot'
import { originalJobTurn } from './background-control'

export function workflowRow(
  run: WorkflowRunSnapshot,
  parentJobId: string | null,
): WorkflowRow {
  const { threadId, workflowRunId, revision, createdAt, status } = run
  return {
    threadId,
    workflowRunId,
    workflowId: WorkflowChoiceSchema.parse(run.workflowId),
    revision,
    createdAt,
    status,
    parentJobId,
  }
}
export async function originalRun(
  view: PersistenceReadView,
  entry: WorkflowDirectoryEntry,
) {
  const { parentJobId, record } = entry
  if (parentJobId) {
    const { threadId, workflowRunId } = record.receipt
    const parent = await view.jobs?.readRoot(BACKGROUND_AGENT, {
      threadId,
      jobId: parentJobId,
    })
    if (
      parent?.kind !== 'workflow' ||
      parent.snapshot.workflowRunId !== workflowRunId ||
      !isDeepStrictEqual(record.request, workflowJobRunRequest(parent))
    )
      throw Error('父任务与原运行不一致')
  }
  return readWorkflowSnapshot(view, record)
}
function category(code: string | null): WorkflowNode['failure'] {
  switch (code) {
    case null:
      return null
    case 'WORKFLOW_INPUT_MISSING':
      return 'input-missing'
    case 'RESULT_INDETERMINATE':
    case 'WORKFLOW_INPUT_INDETERMINATE':
      return 'uncertain'
    case 'PERMISSION_DENIED':
      return 'denied'
    default:
      return 'execution'
  }
}
async function toolEvidence(
  view: PersistenceReadView,
  scope: PersistenceScope,
  record: PersistedWorkflow,
  node: WorkflowToolNode,
  turnId: string,
) {
  const tool = record.tool
  if (!tool || tool.turnId !== turnId || tool.nodeId !== node.nodeId)
    throw Error('工具身份无效')
  const { threadId, turnRequestId } = tool
  const found = await readBoundTurn(view, scope, { threadId, turnId })
  const admission = await view.admissions.find(threadId, turnRequestId)
  if (
    !found.ok ||
    !admission ||
    admission.configuration.agent.agentDefinitionId !== WORKFLOW_TOOL_AGENT ||
    admission.context.lineage.type !== 'root' ||
    admission.context.principal.subjectId !== scope.principal.subjectId ||
    admission.context.principal.profileId !== scope.principal.profileId ||
    admission.receipt.turnId !== turnId ||
    admission.receipt.acceptedSeq !== found.value.turn.acceptedSeq ||
    found.value.turn.clientRequestId !== turnRequestId
  )
    throw Error('工具原接纳不匹配')
  const calls = await view.toolInvocations.readTask?.(threadId, turnId)
  if (!calls || calls.length > 1) throw Error('任务调用不能唯一确认')
  const { status, acceptedSeq } = found.value.turn
  const execution = { turnId, status, acceptedSeq }
  const call = calls[0]
  if (!call) return { execution, invocation: null }
  const { snapshot, claimed } = call
  const { origin } = snapshot
  if (
    origin.source !== 'tool-task' ||
    origin.turn.threadId !== threadId ||
    origin.turn.turnId !== turnId ||
    origin.turn.agentInstanceId !==
      admission.context.execution.agentInstanceId ||
    !isDeepStrictEqual(snapshot.tool, node.tool)
  )
    throw Error('工具调用与原任务不符')
  const invocation: WorkflowNode['invocation'] = {
    invocationId: snapshot.invocationId,
    revision: snapshot.revision,
    status: snapshot.status,
    claimed,
    dispatch:
      'dispatch' in snapshot
        ? snapshot.dispatch
        : snapshot.status === 'dispatched'
          ? 'dispatched'
          : claimed
            ? 'unknown'
            : 'not-dispatched',
  }
  return { execution, invocation }
}

async function verifyNodeJob(
  view: PersistenceReadView,
  scope: PersistenceScope,
  current: NonNullable<WorkflowRunSnapshot['nodes']>[number],
  node: WorkflowNode,
) {
  const { threadId } = node
  if (!current.jobId) throw Error('缺少节点任务')
  const original = await view.jobs?.read({ threadId, jobId: current.jobId })
  if (
    original?.kind !== 'agent' ||
    original.snapshot.seq !== current.jobSeq ||
    original.snapshot.turnId !== current.turnId ||
    original.subjectId !== scope.principal.subjectId
  )
    throw Error('原节点任务身份已变化')
  node.job = {
    jobId: current.jobId,
    seq: current.jobSeq,
    status: original.snapshot.status,
  }
  node.execution = await originalJobTurn(view, scope, original)
  if (current.turnId && !node.execution) throw Error('原节点执行不匹配')
}
/** 复用原运行投影，节点、接纳、检查点与工具账本必须来自同一个读快照。 */
export async function originalNodes(
  view: PersistenceReadView,
  scope: PersistenceScope,
  record: PersistedWorkflow,
  run: WorkflowRunSnapshot,
) {
  if (
    !(await view.workflows?.verifyCheckpoints({
      threadId: run.threadId,
      workflowRunId: run.workflowRunId,
    }))
  )
    throw Error('依赖检查点失效')
  const defs = workflowNodes(record.request.definition)
  const rows: WorkflowNode[] = []
  for (const current of run.nodes ?? [run.node]) {
    const def = defs[rows.length]
    const threadId = current.threadId ?? run.threadId
    const root = await view.threads.read(threadId)
    if (
      root?.thread.origin.type !== 'root' ||
      current.kind !== def?.kind ||
      current.nodeId !== def.nodeId ||
      root.thread.agentDefinitionId !==
        (def.kind === 'agent' ? BACKGROUND_AGENT : WORKFLOW_TOOL_AGENT)
    )
      throw Error('原节点归属不可用')
    const node: WorkflowNode = {
      nodeId: def.nodeId,
      threadId,
      throughSeq: root.throughSeq,
      kind: def.kind,
      status: current.status,
      condition:
        current.kind === 'tool-task' ? (current.conditionResult ?? null) : null,
      checkpoint:
        ('inputCheckpoint' in current ? current.inputCheckpoint : null) ??
        ('toolOutputCheckpoint' in current
          ? current.toolOutputCheckpoint
          : null) ??
        null,
      failure: category(current.failureCode),
      job: null,
      execution: null,
      invocation: null,
    }
    if (current.jobId) {
      await verifyNodeJob(view, scope, current, node)
    } else if (def.kind === 'tool-task' && current.turnId) {
      Object.assign(
        node,
        await toolEvidence(view, scope, record, def, current.turnId),
      )
    }
    rows.push(node)
  }
  return rows
}
