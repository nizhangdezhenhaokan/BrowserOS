import type {
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { PersistedWorkflow } from '@browseros/harness-core-api/ports/workflow'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { JobCaller, JobSubmissionGuard } from '@browseros/harness-jobs/api'
import type {
  JobSnapshot,
  JobTarget,
} from '@browseros/harness-protocol/domain/job'
import type {
  WorkflowReceipt,
  WorkflowRequest,
  WorkflowRunSnapshot,
  WorkflowRunTarget,
  WorkflowSubmit,
} from '@browseros/harness-protocol/domain/workflow'

export interface StagedWorkflowCancellation {
  readonly job?: { snapshot: JobSnapshot; target: JobTarget }
  readonly toolTurnId?: string
  readonly snapshot: WorkflowRunSnapshot
}

/** 调用方提供同一授权事务，以原 Workflow 处理接纳、读取与取消。 */
export interface WorkflowComposition {
  readonly stageRun: (
    tx: PersistenceTransaction,
    request: WorkflowRequest,
    workflowRunId: string,
  ) => Promise<WorkflowReceipt | 'conflict'>
  readonly stageCancellation: (
    tx: PersistenceTransaction,
    target: WorkflowRunTarget,
  ) => Promise<StagedWorkflowCancellation>
  readonly readSnapshot: (
    view: PersistenceReadView,
    record: PersistedWorkflow,
  ) => Promise<WorkflowRunSnapshot>
}

/** 受信 Host 提交单节点、顺序双 Agent 或混合双节点。 */
export interface WorkflowService {
  readonly submit: (
    caller: JobCaller,
    request: WorkflowSubmit | WorkflowRequest,
    guard?: JobSubmissionGuard,
  ) => Promise<RuntimeResult<WorkflowReceipt>>
  readonly read: (
    caller: JobCaller,
    target: WorkflowRunTarget,
  ) => Promise<RuntimeResult<WorkflowRunSnapshot>>
  readonly cancel: (
    caller: JobCaller,
    target: WorkflowRunTarget,
    check?: () => void,
  ) => Promise<RuntimeResult<WorkflowRunSnapshot>>
}
