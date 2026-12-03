import type {
  AgentJobExecution,
  JobClaim,
  JobOwnerTarget,
  PersistedAgentJob,
  PersistedJob,
} from '@browseros/harness-core-api/ports/job-execution'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

export function claimOf(job: PersistedJob): JobClaim {
  if (!job.claimToken) throw new Error('Job 缺少认领凭据')
  const { threadId, jobId } = job.snapshot
  return { threadId, jobId, token: job.claimToken }
}

/** 仅将持久任务移交 Core。重放、退出和工具派发均由原 Turn 处理。 */
export async function dispatchAgentJob(
  execution: AgentJobExecution,
  target: JobOwnerTarget,
  job: PersistedAgentJob,
) {
  const { input, budget } = job.request
  const result = await execution.start({
    principal: target.principal,
    claim: claimOf(job),
    params: {
      threadId: target.threadId,
      clientRequestId: job.turnRequestId,
      input,
      ...(budget === undefined ? {} : { budget }),
    },
  })
  if (result.ok) return { status: 'linked' } as const
  const { code } = result.error.data
  switch (code) {
    case HARNESS_ERROR_CODES.RESULT_INDETERMINATE:
      return { status: 'pending' } as const
    case HARNESS_ERROR_CODES.TURN_ALREADY_ACTIVE:
    case HARNESS_ERROR_CODES.HOST_UNAVAILABLE:
      return { status: 'busy' } as const
    default:
      return { status: 'rejected', code } as const
  }
}
