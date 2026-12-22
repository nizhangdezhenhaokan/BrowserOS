import {
  type JobEvidence,
  type JobReader,
  jobKey,
  sameTask,
  type TaskKey,
} from '@browseros/harness-client-ui/background'
import {
  isFinalJob,
  type SignedJobReceipt,
} from '@browseros/harness-protocol/app/jobs'
import { bindDiagnostics } from './harness-diagnostics'
import type { HarnessReceiptBinding } from './harness-session-receipt'
import {
  type TaskClient,
  taskActions,
  watchTaskDirectory,
} from './harness-task-actions'
import { checkedThreadRead } from './harness-thread-watch-connection'

function address({ threadId, id }: TaskKey) {
  return { threadId, jobId: id }
}
function receipt(row: SignedJobReceipt, revision: string, requestId: string) {
  if (
    row.revision !== revision ||
    row.jobRequestId !== requestId ||
    row.threadId !== `job.${revision}.${requestId}`
  )
    throw new Error('后台接纳回执不匹配')
  return jobKey(row)
}
function verify(actual: TaskKey, expected: TaskKey) {
  if (!sameTask(actual, expected)) throw new Error('后台任务身份变化')
  return actual
}
export function harnessJobReader(
  client: TaskClient,
  binding: HarnessReceiptBinding,
  connected: AbortSignal,
  watching: boolean,
): JobReader {
  const read = (target: TaskKey, signal: AbortSignal) =>
    client.request('jobs/read', address(target), { signal }).then((detail) => {
      verify(jobKey(detail.job), target)
      return detail
    })
  async function evidence(
    target: TaskKey,
    previous: JobEvidence | null,
    signal: AbortSignal,
  ): Promise<JobEvidence> {
    const detail = await read(target, signal)
    const { job } = detail
    if (
      previous &&
      (!sameTask(jobKey(previous.job), target) ||
        previous.job.seq > job.seq ||
        (previous.job.turnId && previous.job.turnId !== job.turnId) ||
        previous.job.createdAt !== job.createdAt)
    )
      throw new Error('原执行证据冲突')
    const events = detail.canReadEvents ? [...(previous?.events ?? [])] : []
    const first = Math.max(0, job.seq - 64)
    let afterSeq = Math.max(first, events.at(-1)?.seq ?? 0)
    while (detail.canReadEvents && afterSeq < job.seq) {
      const batch = await client.request(
        'jobs/events/read',
        {
          ...address(target),
          afterSeq,
          limit: Math.min(8, job.seq - afterSeq),
        },
        { signal },
      )
      verify(jobKey(batch), target)
      if (
        batch.afterSeq !== afterSeq ||
        batch.throughSeq < job.seq ||
        !batch.items.length
      )
        throw new Error('任务进度有缺口')
      for (const progress of batch.items) {
        if (
          progress.seq !== ++afterSeq ||
          afterSeq > job.seq ||
          (progress.turnId && progress.turnId !== job.turnId) ||
          (progress.workflowRunId &&
            progress.workflowRunId !== job.workflowRunId)
        )
          throw new Error('任务事件不连续')
        events.push(progress)
      }
    }
    const last = events.at(-1)
    if (
      last &&
      (last.seq !== job.seq ||
        last.status !== job.status ||
        last.updatedAt !== job.updatedAt ||
        last.turnId !== job.turnId ||
        last.workflowRunId !== job.workflowRunId ||
        last.failure !== job.failure)
    )
      throw new Error('任务水位不一致')
    return {
      ...detail,
      events: events.filter((item) => item.seq > first),
      truncated: first > 0,
    }
  }
  return {
    inspection: bindDiagnostics(client, binding, connected),
    ...taskActions('jobs', binding, connected, {
      async submit({ requestId, revision, choice }, text, signal) {
        if (choice !== 'new-root') throw new Error('后台目标无效')
        return receipt(
          await client.request(
            'jobs/submit',
            { jobRequestId: requestId, target: 'new-root', revision, text },
            { signal },
          ),
          revision,
          requestId,
        )
      },
      async locate({ requestId, revision, textDigest, choice }, signal) {
        if (choice !== 'new-root') throw new Error('后台目标无效')
        const result = await client.request(
          'jobs/admission/read',
          { jobRequestId: requestId, target: 'new-root', revision, textDigest },
          { signal },
        )
        return result.receipt
          ? receipt(result.receipt, revision, requestId)
          : null
      },
      async cancel(target, signal) {
        return verify(
          jobKey(
            await client.request('jobs/cancel', address(target), { signal }),
          ),
          target,
        )
      },
      async cancelled(target, signal) {
        const { job } = await read(target, signal)
        return isFinalJob(job.status)
          ? 'terminal'
          : job.status === 'cancelling'
            ? 'cancelling'
            : 'active'
      },
    }),
    watching,
    list(cursor, signal) {
      return checkedThreadRead(connected, signal, async (signal) => {
        const { items, nextCursor, ...config } = await client.request(
          'jobs/list',
          cursor ? { cursor } : {},
          { signal },
        )
        return { items, nextCursor, config }
      })
    },
    detail: (target, previous, signal) =>
      checkedThreadRead(connected, signal, (signal) =>
        evidence(target, previous, signal),
      ),
  }
}
export const watchHarnessJobs = watchTaskDirectory(harnessJobReader)
