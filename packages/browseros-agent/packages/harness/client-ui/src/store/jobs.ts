import type {
  JobDetail,
  JobProgress,
  JobRow,
  JobsPage,
} from '@browseros/harness-protocol/app/jobs'
import {
  type BackgroundReader,
  createTaskDirectory,
  type TaskWatch,
} from './task-directory'

export const jobKey = ({
  threadId,
  jobId,
}: Pick<JobRow, 'threadId' | 'jobId'>) => ({ threadId, id: jobId })
export type JobEvidence = JobDetail & {
  events: JobProgress[]
  truncated: boolean
}
export type JobDirectory = Pick<JobsPage, 'submitRevision' | 'canObserve'>
export type JobReader = BackgroundReader<JobRow, JobEvidence, JobDirectory>
export type JobsWatch = TaskWatch<JobReader>
export function createJobDirectory() {
  return createTaskDirectory<JobRow, JobEvidence, JobDirectory>(jobKey)
}
export type JobSource = ReturnType<typeof createJobDirectory>
