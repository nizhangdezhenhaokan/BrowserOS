import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { JobCaller } from '@browseros/harness-jobs/api'
import type {
  GoalCreate,
  GoalReceipt,
  GoalRevisionTarget,
  GoalSnapshot,
  GoalTarget,
} from '@browseros/harness-protocol/domain/goal'

/** 可信 Host 操作单个持久 Goal，取消需要所观察的 revision。 */
export interface GoalService {
  readonly create: (
    caller: JobCaller,
    request: GoalCreate,
  ) => Promise<RuntimeResult<GoalReceipt>>
  readonly read: (
    caller: JobCaller,
    target: GoalTarget,
  ) => Promise<RuntimeResult<GoalSnapshot>>
  readonly cancel: (
    caller: JobCaller,
    target: GoalRevisionTarget,
  ) => Promise<RuntimeResult<GoalSnapshot>>
}
