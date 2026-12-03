import { createGoalService } from '@browseros/harness-goal/service'
import type { AgentJobComposition } from '@browseros/harness-jobs/api'
import type { SqliteStorage } from '@browseros/harness-storage/api'

/** 静态和 Cordis 复用 Jobs 装配与 Host 关闭屏障。 */
export function bindGoal(
  storage: SqliteStorage,
  jobs: AgentJobComposition,
  now: () => number,
) {
  return createGoalService(storage.persistence, jobs, now)
}
