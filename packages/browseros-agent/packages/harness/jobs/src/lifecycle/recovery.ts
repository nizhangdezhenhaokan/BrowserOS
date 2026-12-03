import type {
  JobOwnerTarget,
  JobWriter,
  PersistedJob,
} from '@browseros/harness-core-api/ports/job-execution'
import { claimOf } from '../registry/agent-handler'

/** 只在排空当前 Core 或确认前一 Host 已退出后调用。 */
export async function recoverJob(
  target: JobOwnerTarget,
  read: (target: JobOwnerTarget) => Promise<PersistedJob | null>,
  write: <T>(
    target: JobOwnerTarget,
    work: (writer: JobWriter) => Promise<T>,
  ) => Promise<T>,
) {
  const job = await read(target)
  if (!job?.claimToken) return
  const claim = claimOf(job)
  // 父 Workflow Job 只有交接前持有认领。交接完成后恢复在途的子 Job。
  const recovered = await write(target, (writer) =>
    job.snapshot.turnId === null
      ? writer.release(claim, 0)
      : writer.settle(claim),
  )
  if (!recovered) throw new Error('Job 恢复缺少已确认的接纳或终态证据')
}
