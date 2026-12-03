import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { JobCaller } from '@browseros/harness-jobs/api'
import type {
  PlanConfirm,
  PlanConfirmation,
  PlanCreate,
  PlanEdit,
  PlanReceipt,
  PlanRevisionTarget,
  PlanSnapshot,
  PlanState,
  PlanTarget,
} from '@browseros/harness-protocol/domain/plan'

/** 可信 Host 按预期内容版本编辑、确认或取消一个单节点计划。 */
export interface PlanService {
  readonly create: (
    caller: JobCaller,
    request: PlanCreate,
  ) => Promise<RuntimeResult<PlanReceipt>>
  readonly read: (
    caller: JobCaller,
    target: PlanTarget,
  ) => Promise<RuntimeResult<PlanSnapshot>>
  readonly edit: (
    caller: JobCaller,
    request: PlanEdit,
  ) => Promise<RuntimeResult<PlanState>>
  readonly confirm: (
    caller: JobCaller,
    request: PlanConfirm,
  ) => Promise<RuntimeResult<PlanConfirmation>>
  readonly cancel: (
    caller: JobCaller,
    target: PlanRevisionTarget,
  ) => Promise<RuntimeResult<PlanSnapshot>>
}
