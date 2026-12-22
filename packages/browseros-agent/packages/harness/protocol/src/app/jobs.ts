import { z } from 'zod'
import { JobStatusSchema } from '../domain/job'
import { EventTimestampSchema } from '../events/envelope'
import { JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { SignedTurnTextSchema } from './common'
import { FailureCategorySchema } from './diagnostics'
import {
  ServiceWatchParamsSchema,
  serviceRequest,
  serviceResponse,
} from './service-catalog'
import { TurnStatusSchema } from './turn'

/** 专用根只接收由 Host 创建的、无工具权限的后台文本任务。 */
export { BACKGROUND_AGENT } from './thread'
export const BackgroundIdSchema = z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/u)
export const BackgroundDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u)
export const BackgroundPageSchema = z.strictObject({
  cursor: z.string().min(1).max(256).exactOptional(),
  limit: z.int().min(1).max(6).exactOptional(),
})
const list = BackgroundPageSchema
const target = z.strictObject({
  threadId: BackgroundIdSchema,
  jobId: BackgroundIdSchema,
})
const events = target.extend({
  afterSeq: z.int().nonnegative(),
  limit: z.int().positive().max(8).exactOptional(),
})
const address = z.strictObject({
  jobRequestId: z.uuidv4(),
  revision: BackgroundDigestSchema,
  target: z.literal('new-root'),
})
const submit = address.extend({ text: SignedTurnTextSchema })
const locate = address.extend({ textDigest: BackgroundDigestSchema })
const receipt = target.extend({
  jobRequestId: z.uuidv4(),
  revision: BackgroundDigestSchema,
  createdAt: EventTimestampSchema,
})
const admission = z.strictObject({ receipt: receipt.nullable() })
export const JobProgressSchema = z.strictObject({
  status: JobStatusSchema,
  seq: z.int().positive(),
  updatedAt: EventTimestampSchema,
  turnId: BackgroundIdSchema.nullable(),
  workflowRunId: BackgroundIdSchema.nullable(),
  failure: FailureCategorySchema.nullable(),
})
const job = target
  .extend({
    ...JobProgressSchema.shape,
    kind: z.enum(['agent', 'workflow']),
    createdAt: EventTimestampSchema,
    priority: z.int().min(0).max(100),
    deadlineAt: z.int().positive().nullable(),
  })
  .refine((row) =>
    row.kind === 'workflow' ? row.turnId === null : row.workflowRunId === null,
  )
const detail = z
  .strictObject({
    job,
    canCancel: z.boolean(),
    canReadEvents: z.boolean(),
    execution: z
      .strictObject({
        turnId: BackgroundIdSchema,
        acceptedSeq: z.int().positive(),
        status: TurnStatusSchema,
      })
      .nullable(),
  })
  .refine((row) => row.job.turnId === (row.execution?.turnId ?? null))
const page = z
  .strictObject({
    items: z.array(job).max(6),
    nextCursor: z.string().min(1).max(256).nullable(),
    submitRevision: BackgroundDigestSchema.nullable(),
    canObserve: z.boolean(),
  })
  .refine(
    ({ items, nextCursor }) =>
      (!nextCursor || items.length > 0) &&
      new Set(items.map((x) => x.jobId)).size === items.length,
  )
/** 事件只返回同一 Job 的公开快照字段，续读不能消费 Thread 日志。 */
const changes = target
  .extend({
    afterSeq: z.int().nonnegative(),
    throughSeq: z.int().positive(),
    items: z.array(JobProgressSchema).max(8),
  })
  .refine(
    ({ afterSeq, throughSeq, items }) =>
      afterSeq + items.length <= throughSeq &&
      (afterSeq === throughSeq || items.length > 0) &&
      items.every((item, i) => item.seq === afterSeq + i + 1),
  )
const watch = ServiceWatchParamsSchema
const watching = z.strictObject({ status: z.literal('watching') })
export const JOBS_CHANGED = 'jobs/changed'
export const JobsChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(JOBS_CHANGED),
    params: z.strictObject({ status: z.enum(['changed', 'unavailable']) }),
  }),
)

export type JobRow = z.infer<typeof job>
export type JobDetail = z.infer<typeof detail>
export type JobProgress = z.infer<typeof JobProgressSchema>
export type JobAddress = z.infer<typeof target>
export type JobChanges = z.infer<typeof changes>
export type JobsPage = z.infer<typeof page>
export type SignedJobSubmit = z.infer<typeof submit>
export type SignedJobLocate = z.infer<typeof locate>
export type SignedJobReceipt = z.infer<typeof receipt>
export function isFinalJob(status: JobRow['status']) {
  return (
    status === 'completed' ||
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'interrupted'
  )
}
export const jobsParams = {
  'jobs/list': list,
  'jobs/read': target,
  'jobs/events/read': events,
  'jobs/submit': submit,
  'jobs/admission/read': locate,
  'jobs/cancel': target,
  'jobs/watch': watch,
} as const
export const jobsResults = {
  'jobs/list': page,
  'jobs/read': detail,
  'jobs/events/read': changes,
  'jobs/submit': receipt,
  'jobs/admission/read': admission,
  'jobs/cancel': job,
  'jobs/watch': watching,
} as const
export type JobsMethod = keyof typeof jobsParams
export type JobsMap = {
  [M in JobsMethod]: {
    params: z.infer<(typeof jobsParams)[M]>
    result: z.infer<(typeof jobsResults)[M]>
  }
}
export const jobsRequests = {
  'jobs/list': serviceRequest('jobs/list', jobsParams['jobs/list']),
  'jobs/read': serviceRequest('jobs/read', jobsParams['jobs/read']),
  'jobs/events/read': serviceRequest(
    'jobs/events/read',
    jobsParams['jobs/events/read'],
  ),
  'jobs/submit': serviceRequest('jobs/submit', jobsParams['jobs/submit']),
  'jobs/admission/read': serviceRequest(
    'jobs/admission/read',
    jobsParams['jobs/admission/read'],
  ),
  'jobs/cancel': serviceRequest('jobs/cancel', jobsParams['jobs/cancel']),
  'jobs/watch': serviceRequest('jobs/watch', jobsParams['jobs/watch']),
}
export const jobsResponses = {
  'jobs/list': serviceResponse(jobsResults['jobs/list']),
  'jobs/read': serviceResponse(jobsResults['jobs/read']),
  'jobs/events/read': serviceResponse(jobsResults['jobs/events/read']),
  'jobs/submit': serviceResponse(jobsResults['jobs/submit']),
  'jobs/admission/read': serviceResponse(jobsResults['jobs/admission/read']),
  'jobs/cancel': serviceResponse(jobsResults['jobs/cancel']),
  'jobs/watch': serviceResponse(jobsResults['jobs/watch']),
}
