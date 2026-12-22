import type {
  TurnStartParams,
  TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import type {
  AgentJobRequest,
  AgentJobSnapshot,
  JobRequest,
  JobSnapshot,
  JobTarget,
  WorkflowJobRequest,
  WorkflowJobSnapshot,
} from '@browseros/harness-protocol/domain/job'
import type { WorkflowRequest } from '@browseros/harness-protocol/domain/workflow'
import type { JobEvent } from '@browseros/harness-protocol/events/domain'
import type { ExecutionPrincipal } from '../execution-context'
import type { RuntimeResult } from '../runtime-facade'
import type { PersistedTurnAdmission } from './persistence'

/** 私有定位，只有持有当前认领的 Host 能尝试接纳。 */
export interface JobClaim extends JobTarget {
  readonly token: string
}

export interface JobOwnerTarget extends JobTarget {
  readonly principal: ExecutionPrincipal
}

export interface AgentJobAdmission {
  readonly claim: JobClaim
  readonly principal: ExecutionPrincipal
  readonly params: TurnStartParams
}

export interface AgentJobExecution {
  /** 当前 Host 只核对已尝试接纳或结算的编排 Turn。 */
  readonly reconcileAdmissions: () => void
  readonly start: (
    input: AgentJobAdmission,
  ) => Promise<RuntimeResult<TurnStartResult>>
  readonly interrupt: (input: JobOwnerTarget) => void
}

interface PersistedJobIdentity {
  readonly subjectId: string
  readonly claimToken: string | null
}

export interface PersistedAgentJob extends PersistedJobIdentity {
  readonly kind: 'agent'
  readonly snapshot: AgentJobSnapshot
  readonly request: AgentJobRequest
  readonly turnRequestId: string
}

export interface PersistedWorkflowJob extends PersistedJobIdentity {
  readonly kind: 'workflow'
  readonly snapshot: WorkflowJobSnapshot
  readonly request: WorkflowJobRequest
}

export type PersistedJob = PersistedAgentJob | PersistedWorkflowJob

export function workflowJobRunRequest(
  job: PersistedWorkflowJob,
): WorkflowRequest {
  return {
    requestId: `workflow-job:${job.snapshot.jobId}`,
    threadId: job.snapshot.threadId,
    definition: job.request.definition,
  }
}

export interface JobReader {
  /** 仅枚举当前主体、给定根角色下的直接任务，按 SQLite 持久入队次序倒序。 */
  readonly listRoots: (
    agentDefinitionId: string,
    params: { cursor?: string; limit?: number },
  ) => Promise<{ items: readonly PersistedJob[]; nextCursor: string | null }>
  readonly readRoot: (
    agentDefinitionId: string,
    target: JobTarget,
  ) => Promise<PersistedJob | null>
  /** 仅出示确切 Turn 与认领的当前派发资格，适用于 Core owner 的收尾范围。 */
  readonly canDispatch: (claim: JobClaim, turnId: string) => Promise<boolean>
  readonly read: (target: JobTarget) => Promise<PersistedJob | null>
  readonly find: (jobRequestId: string) => Promise<PersistedJob | null>
  readonly events: (
    target: JobTarget,
    afterSeq: number,
    limit: number,
  ) => Promise<readonly JobEvent[]>
}

export interface JobWriter {
  readonly enqueue: (input: {
    readonly request: JobRequest
    readonly jobId: string
    readonly turnRequestId: string
    readonly maxQueued: number
  }) => Promise<PersistedJob | 'conflict' | 'full'>
  readonly claim: (
    target: JobTarget,
    token: string,
    now: number,
  ) => Promise<PersistedJob | null>
  readonly cancel: (target: JobTarget) => Promise<JobSnapshot | null>
  readonly bind: (
    claim: JobClaim,
    admission: PersistedTurnAdmission,
  ) => Promise<void>
  /** 释放父槽，并要求同一事务写入该请求对应的原 Workflow。 */
  readonly bindWorkflow: (
    claim: JobClaim,
    workflowRunId: string,
  ) => Promise<boolean>
  readonly release: (claim: JobClaim, eligibleAt: number) => Promise<boolean>
  readonly settle: (
    claim: JobClaim,
    admissionFailure?: string,
  ) => Promise<boolean>
}
