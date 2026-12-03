import type {
  PlanConfirm,
  PlanCreate,
  PlanEdit,
  PlanReceipt,
  PlanRevisionTarget,
  PlanState,
  PlanTarget,
} from '@browseros/harness-protocol/domain/plan'
import { WorkflowSubmitSchema } from '@browseros/harness-protocol/domain/workflow'

export interface PersistedPlan {
  readonly original: PlanCreate
  readonly receipt: PlanReceipt
  readonly state: PlanState
}

/** 固定版本与节点，关联键由原 Plan 身份派生。 */
export function planWorkflowRequest({
  threadId,
  planId,
  revision,
  node,
}: PlanState) {
  const workflowId = `plan:${planId}`
  return WorkflowSubmitSchema.parse({
    threadId,
    requestId: `${workflowId}:${revision}`,
    definition: { workflowId, revision: String(revision), node },
  })
}

export interface PlanReader {
  readonly read: (target: PlanTarget) => Promise<PersistedPlan | null>
  readonly find: (requestId: string) => Promise<PersistedPlan | null>
  readonly findConfirmation: (
    requestId: string,
  ) => Promise<PersistedPlan | null>
}

export interface PlanWriter {
  readonly insert: (
    request: PlanCreate,
    planId: string,
  ) => Promise<PersistedPlan | 'conflict'>
  readonly edit: (request: PlanEdit) => Promise<PlanState | null>
  /** 只确认预期版本并绑定同一事务新接纳的原 Workflow。 */
  readonly confirm: (
    request: PlanConfirm,
    workflowRunId: string,
  ) => Promise<PlanState | 'conflict' | null>
  readonly cancelDraft: (
    target: PlanRevisionTarget,
  ) => Promise<PlanState | null>
}
