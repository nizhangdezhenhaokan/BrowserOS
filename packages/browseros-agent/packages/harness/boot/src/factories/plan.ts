import type { AgentJobComposition } from '@browseros/harness-jobs/api'
import { createPlanService } from '@browseros/harness-plan/service'
import type { SqliteStorage } from '@browseros/harness-storage/api'
import type { WorkflowComposition } from '@browseros/harness-workflow/api'

/** 双装配借用同一个 Jobs 队列和 Workflow 事务入口。 */
export function bindPlan(
  storage: SqliteStorage,
  jobs: AgentJobComposition,
  workflows: WorkflowComposition,
) {
  return createPlanService(storage.persistence, jobs, workflows)
}
