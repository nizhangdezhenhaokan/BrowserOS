import { z } from 'zod'
import { TurnStartParamsSchema } from '../app/turn'
import { EventTimestampSchema } from '../events/envelope'
import { JsonValueSchema } from '../rpc/schema'
import { JobStatusSchema, JobTargetSchema } from './job'

const identity = JobTargetSchema.out.shape.jobId
const revision = z.int().positive()
const deadlineAt = z.int().positive()
const budget = TurnStartParamsSchema.out.shape.budget.unwrap()
const condition = z.strictObject({
  kind: z.literal('assistant-text-equals'),
  text: z.string(),
})

/** 可信 Host 固定一次执行的输入、预算上限、绝对期限与判定条件。 */
export const GoalCreateSchema = JsonValueSchema.pipe(
  z.strictObject({
    requestId: identity,
    threadId: identity,
    input: TurnStartParamsSchema.out.shape.input,
    budget,
    deadlineAt,
    successCondition: condition,
  }),
).transform((request) => JSON.parse(JSON.stringify(request)) as typeof request)

export type GoalCreate = z.infer<typeof GoalCreateSchema>

export const GoalTargetSchema = JsonValueSchema.pipe(
  z.strictObject({ threadId: identity, goalId: identity }),
)
export const GoalRevisionTargetSchema = JsonValueSchema.pipe(
  GoalTargetSchema.out.extend({ revision }),
)

export type GoalTarget = Readonly<z.infer<typeof GoalTargetSchema>>
export type GoalRevisionTarget = Readonly<
  z.infer<typeof GoalRevisionTargetSchema>
>

const receipt = z.strictObject({
  ...GoalTargetSchema.out.shape,
  requestId: identity,
  jobId: identity,
  revision,
  createdAt: EventTimestampSchema,
})

export type GoalReceipt = Readonly<z.infer<typeof receipt>>

export const GoalStatusSchema = z.enum([
  'queued',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
])

export const GoalSnapshotSchema = receipt
  .extend({
    profileId: z.string().min(1),
    updatedAt: EventTimestampSchema,
    deadlineAt,
    budget,
    successCondition: condition,
    status: GoalStatusSchema,
    failureCode: z.string().min(1).nullable(),
    source: z.strictObject({
      jobSeq: revision,
      jobStatus: JobStatusSchema,
      turnId: z.string().min(1).nullable(),
      item: z
        .strictObject({
          itemId: z.string().min(1),
          itemSeq: revision,
        })
        .nullable(),
    }),
  })
  .refine(
    ({ status, source, failureCode }) =>
      (source.item === null ||
        (source.turnId !== null && source.jobStatus === 'completed')) &&
      (status !== 'succeeded' ||
        (source.item !== null && failureCode === null)),
  )

export type GoalSnapshot = Readonly<z.infer<typeof GoalSnapshotSchema>>
