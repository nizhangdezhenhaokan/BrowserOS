import { z } from 'zod'
import { GoalSnapshotSchema } from '../domain/goal'
import { JobSnapshotSchema } from '../domain/job'
import { PlanStateSchema } from '../domain/plan'
import { QuestionSnapshotSchema } from '../domain/question'
import { JsonValueSchema } from '../rpc/schema'
import { EventTimestampSchema } from './envelope'

export const JobEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    schemaVersion: z.literal(1),
    aggregateType: z.literal('job'),
    aggregateId: z.string().min(1),
    profileId: z.string().min(1),
    seq: z.int().positive(),
    eventId: z.string().min(1),
    occurredAt: EventTimestampSchema,
    snapshot: JobSnapshotSchema,
  }),
).refine(
  ({ aggregateId, profileId, seq, occurredAt, snapshot }) =>
    aggregateId === snapshot.jobId &&
    profileId === snapshot.profileId &&
    seq === snapshot.seq &&
    occurredAt === snapshot.updatedAt,
)

export type JobEvent = Readonly<z.infer<typeof JobEventSchema>>

/** Goal 单独分配事件序号，与其 revision 同步。 */
export const GoalEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...JobEventSchema.out.shape,
    aggregateType: z.literal('goal'),
    snapshot: GoalSnapshotSchema,
  }),
).refine(
  ({ aggregateId, profileId, seq, occurredAt, snapshot }) =>
    aggregateId === snapshot.goalId &&
    profileId === snapshot.profileId &&
    seq === snapshot.revision &&
    occurredAt === snapshot.updatedAt,
)

export type GoalEvent = Readonly<z.infer<typeof GoalEventSchema>>

/** Plan 事件按 seq 排序，内容 revision 随原状态保存。 */
export const PlanEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...JobEventSchema.out.shape,
    aggregateType: z.literal('plan'),
    snapshot: PlanStateSchema,
  }),
).refine(
  ({ aggregateId, profileId, seq, occurredAt, snapshot }) =>
    aggregateId === snapshot.planId &&
    profileId === snapshot.profileId &&
    seq === snapshot.seq &&
    occurredAt === snapshot.updatedAt,
)

export type PlanEvent = Readonly<z.infer<typeof PlanEventSchema>>

/** 问答水位独立于原 Thread 的工具和 Turn 事实。 */
export const QuestionEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...JobEventSchema.out.shape,
    aggregateType: z.literal('question'),
    snapshot: QuestionSnapshotSchema,
  }),
).refine(
  ({ aggregateId, profileId, seq, occurredAt, snapshot }) =>
    aggregateId === snapshot.questionId &&
    profileId === snapshot.profileId &&
    seq === snapshot.revision &&
    Date.parse(occurredAt) === snapshot.updatedAt,
)
