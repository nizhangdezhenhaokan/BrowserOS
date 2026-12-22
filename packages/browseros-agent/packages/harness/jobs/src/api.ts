import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type {
  AgentJobExecution,
  JobOwnerTarget,
  JobWriter,
  PersistedAgentJob,
} from '@browseros/harness-core-api/ports/job-execution'
import type {
  HarnessPersistence,
  PersistenceScope,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type {
  AgentJobRequest,
  JobReceipt,
  JobSnapshot,
  JobSubmit,
  JobTarget,
} from '@browseros/harness-protocol/domain/job'
import type {
  WorkflowReceipt,
  WorkflowRequest,
  WorkflowRunTarget,
} from '@browseros/harness-protocol/domain/workflow'
import type { JobEvent } from '@browseros/harness-protocol/events/domain'
import type { HarnessErrorCode } from '@browseros/harness-protocol/rpc/errors'

export type JobCaller = Extract<CallerContext, { type: 'internal' }>

export type ResolveJobScope = (
  request: {
    readonly caller: JobCaller
    readonly threadId: string
    readonly operation: 'submit' | 'read' | 'cancel' | 'maintain'
  },
  signal: AbortSignal,
) => Promise<PersistenceScope | null>

export class JobCommandError extends Error {
  constructor(
    readonly code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
    message: string,
    readonly retryable = false,
  ) {
    super(message)
  }
}

/** 编排服务可在自己的短事务中提交一个 Agent Job，共用授权、队列额度与去重。 */
export interface AgentJobComposition {
  readonly authorize: (
    caller: JobCaller,
    threadId: string,
    operation: 'submit' | 'read' | 'cancel' | 'maintain',
    signal: AbortSignal,
  ) => Promise<PersistenceScope>
  readonly enqueue: (
    writer: JobWriter,
    request: AgentJobRequest,
  ) => Promise<PersistedAgentJob>
  readonly afterCommit: () => void
  readonly afterCancel: (
    principal: ExecutionPrincipal,
    target: JobTarget,
    job: JobSnapshot,
  ) => void
}

/** maintain 只供可信 Host 核对队列。发起 Turn 时 Core 独立检查当前主体授权。 */
export interface JobsOptions {
  readonly resolveScope: ResolveJobScope
  readonly maxQueuedPerProfile?: number
  readonly pollIntervalMs?: number
  readonly onWorkerError?: (cause: unknown) => void
}

export interface JobsDependencies extends JobsOptions {
  readonly hostEpoch: string
  readonly now: () => number
  readonly persistence: HarnessPersistence
  readonly execution: AgentJobExecution
  readonly stageWorkflow: (
    tx: PersistenceTransaction,
    request: WorkflowRequest,
    workflowRunId: string,
  ) => Promise<WorkflowReceipt | 'conflict'>
  readonly cancelWorkflow: (
    tx: PersistenceTransaction,
    target: WorkflowRunTarget,
  ) => Promise<{ job?: { snapshot: JobSnapshot } }>
  readonly selectJob: (
    now: number,
    includeQueued: boolean,
    after?: JobOwnerTarget,
  ) => Promise<JobOwnerTarget | null>
}

/** 可信 Host 可在原接纳事务内建立专用根。控制命令在提交前同步复核授权。 */
export interface JobSubmissionGuard {
  readonly prepare: (tx: PersistenceTransaction) => Promise<void>
  readonly check: () => void
}

export interface JobsService {
  readonly submit: (
    caller: JobCaller,
    request: JobSubmit,
    guard?: JobSubmissionGuard,
  ) => Promise<RuntimeResult<JobReceipt>>
  readonly read: (
    caller: JobCaller,
    target: JobTarget,
  ) => Promise<RuntimeResult<JobSnapshot>>
  readonly readEvents: (
    caller: JobCaller,
    target: JobTarget,
    afterSeq: number,
    limit: number,
  ) => Promise<RuntimeResult<readonly JobEvent[]>>
  readonly cancel: (
    caller: JobCaller,
    target: JobTarget,
    check?: () => void,
  ) => Promise<RuntimeResult<JobSnapshot>>
}
