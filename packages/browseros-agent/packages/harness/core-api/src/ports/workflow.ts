import type { AgentJobRequest } from '@browseros/harness-protocol/domain/job'
import type {
  WorkflowAgentNode,
  WorkflowConditionResult,
  WorkflowInputCheckpoint,
  WorkflowReceipt,
  WorkflowRequest,
  WorkflowRunTarget,
  WorkflowStatus,
  WorkflowToolNode,
  WorkflowToolOutputCheckpoint,
} from '@browseros/harness-protocol/domain/workflow'
import type { ExecutionPrincipal } from '../execution-context'
import type { PersistedTurnAdmission } from './persistence'
import type { ToolOutput } from './tool-executor'

export interface PersistedWorkflow {
  readonly profileId: string
  readonly receipt: WorkflowReceipt
  readonly request: WorkflowRequest
  readonly cancelRequested: boolean
  readonly tool?: {
    readonly nodeId: string
    readonly threadId: string
    readonly turnRequestId: string
    readonly turnId: string | null
    readonly failureCode: string | null
    readonly inputCheckpoint: WorkflowInputCheckpoint | null
    readonly conditionResult: WorkflowConditionResult | null
  }
  readonly next?: {
    readonly threadId: string
    readonly jobId: string | null
    readonly failureCode: string | null
    readonly inputCheckpoint: WorkflowInputCheckpoint | null
    readonly toolOutputCheckpoint: WorkflowToolOutputCheckpoint | null
  }
}

export interface WorkflowOwnerTarget extends WorkflowRunTarget {
  readonly principal: ExecutionPrincipal
}
export interface WorkflowContinuationTarget extends WorkflowOwnerTarget {
  readonly jobThreadId: string
}

/** 以原节点状态和持久推进结果计算 Agent 后续节点所属的运行状态。 */
export function workflowAgentContinuationStatus(
  first: WorkflowStatus,
  next: WorkflowStatus | null,
  failureCode: string | null,
  cancelRequested: boolean,
): WorkflowStatus {
  if (next) return next === 'queued' ? 'running' : next
  if (first !== 'completed') return first
  if (failureCode)
    return failureCode === 'WORKFLOW_INPUT_INDETERMINATE'
      ? 'interrupted'
      : 'failed'
  return cancelRequested ? 'cancelled' : 'running'
}

export type WorkflowContinuation =
  | {
      readonly status: 'ready'
      readonly request: AgentJobRequest
      readonly checkpoint:
        | WorkflowInputCheckpoint
        | WorkflowToolOutputCheckpoint
    }
  | {
      readonly status: 'blocked'
      readonly code:
        | 'WORKFLOW_INPUT_MISSING'
        | 'WORKFLOW_INPUT_INDETERMINATE'
        | 'STALE_RESOURCE'
        | 'PERMISSION_DENIED'
    }

export type WorkflowDirectoryEntry = {
  record: PersistedWorkflow
  parentJobId: string | null
}
export interface WorkflowReader {
  /** 与普通 Thread 元数据授权分离。混合节点的两个根都必须在同一范围内。 */
  readonly listRoots: (params: {
    cursor?: string
    limit?: number
  }) => Promise<{ items: WorkflowDirectoryEntry[]; nextCursor: string | null }>
  readonly readRoot: (
    target: WorkflowRunTarget,
  ) => Promise<WorkflowDirectoryEntry | null>
  readonly verifyCheckpoints: (target: WorkflowRunTarget) => Promise<boolean>
  readonly read: (
    target: WorkflowRunTarget,
  ) => Promise<PersistedWorkflow | null>
  readonly find: (requestId: string) => Promise<PersistedWorkflow | null>
  readonly prepareTool: (
    target: WorkflowRunTarget,
  ) => Promise<WorkflowToolPreparation | null>
}

export type WorkflowToolPreparation =
  | {
      readonly status: 'ready'
      readonly task: ReturnType<typeof workflowToolTask>
      readonly checkpoint: WorkflowInputCheckpoint | null
      readonly conditionResult: 'matched' | null
    }
  | {
      readonly status: 'skipped'
      readonly checkpoint: WorkflowInputCheckpoint
    }
  | {
      readonly status: 'blocked'
      readonly code:
        | 'WORKFLOW_INPUT_MISSING'
        | 'WORKFLOW_INPUT_INDETERMINATE'
        | 'STALE_RESOURCE'
        | 'PERMISSION_DENIED'
    }

export interface WorkflowWriter {
  readonly insert: (input: {
    readonly request: WorkflowRequest
    readonly workflowRunId: string
    readonly jobId: string | null
  }) => Promise<PersistedWorkflow | 'conflict'>
  readonly attachToolTurn: (
    target: WorkflowRunTarget,
    admission: PersistedTurnAdmission,
  ) => Promise<void>
  readonly failToolNode: (
    target: WorkflowRunTarget,
    code: string,
  ) => Promise<boolean>
  /** 复核同一待执行节点和检查点后，原子记录条件不成立。 */
  readonly skipToolNode: (
    target: WorkflowRunTarget,
    checkpoint: WorkflowInputCheckpoint,
  ) => Promise<boolean>
  readonly prepareContinuation: (
    target: WorkflowRunTarget,
  ) => Promise<WorkflowContinuation | null>
  readonly attachContinuation: (
    target: WorkflowRunTarget,
    jobId: string,
  ) => Promise<void>
  readonly failContinuation: (
    target: WorkflowRunTarget,
    code: string,
  ) => Promise<boolean>
  readonly cancelPending: (target: WorkflowRunTarget) => Promise<void>
}

export const WORKFLOW_TOOL_REQUEST_PREFIX = 'workflow-tool:'

export function workflowToolTurnRequestId(
  workflowRunId: string,
  nodeId: string,
) {
  return `${WORKFLOW_TOOL_REQUEST_PREFIX}${workflowRunId}:${nodeId}`
}

export function workflowToolTask(
  target: WorkflowRunTarget,
  node: WorkflowToolNode,
  principal: ExecutionPrincipal,
  threadId = target.threadId,
) {
  const { nodeId, tool, arguments: args, budget } = node
  return {
    principal,
    threadId,
    clientRequestId: workflowToolTurnRequestId(target.workflowRunId, nodeId),
    tool,
    arguments: args,
    ...(budget === undefined ? {} : { budget }),
  }
}

export function workflowAgentJobRequest(
  target: WorkflowRunTarget,
  node: WorkflowAgentNode,
  input?: { readonly sourceNodeId: string } & (
    | { readonly assistantText: string }
    | { readonly toolModelContent: ToolOutput['modelContent'] }
  ),
  threadId = target.threadId,
): AgentJobRequest {
  const { nodeId, priority, budget } = node
  return {
    threadId,
    jobRequestId: workflowNodeJobRequestId(target.workflowRunId, nodeId),
    input: input
      ? [...node.input, { type: 'text', text: JSON.stringify(input) }]
      : node.input,
    priority,
    ...(budget === undefined ? {} : { budget }),
  }
}

export function workflowNodeJobRequestId(
  workflowRunId: string,
  nodeId: string,
) {
  return `workflow:${workflowRunId}:${nodeId}`
}
