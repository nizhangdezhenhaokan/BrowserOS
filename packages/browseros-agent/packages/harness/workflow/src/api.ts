import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { JobCaller } from '@browseros/harness-jobs/api'
import type {
  WorkflowReceipt,
  WorkflowRunSnapshot,
  WorkflowRunTarget,
  WorkflowSubmit,
} from '@browseros/harness-protocol/domain/workflow'

/** 可信 Host 提交单 Agent、单 ToolTask 和顺序双 Agent 工作流。 */
export interface WorkflowService {
  readonly submit: (
    caller: JobCaller,
    request: WorkflowSubmit,
  ) => Promise<RuntimeResult<WorkflowReceipt>>
  readonly read: (
    caller: JobCaller,
    target: WorkflowRunTarget,
  ) => Promise<RuntimeResult<WorkflowRunSnapshot>>
  readonly cancel: (
    caller: JobCaller,
    target: WorkflowRunTarget,
  ) => Promise<RuntimeResult<WorkflowRunSnapshot>>
}
