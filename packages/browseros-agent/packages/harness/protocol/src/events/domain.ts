import { z } from 'zod'
import { JobSnapshotSchema } from '../domain/job'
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
