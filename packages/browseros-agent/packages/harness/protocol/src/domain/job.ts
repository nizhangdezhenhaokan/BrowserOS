import { z } from 'zod'
import { TurnStartParamsSchema } from '../app/turn'
import { EventTimestampSchema } from '../events/envelope'
import { JsonValueSchema } from '../rpc/schema'
import {
  WorkflowSequentialAgentDefinitionSchema,
  type WorkflowSequentialAgentSubmit,
  WorkflowSingleAgentDefinitionSchema,
  type WorkflowSingleSubmit,
} from './workflow'

const jobIdentity = z
  .string()
  .min(1)
  .max(256)
  .refine((id) => !id.includes('\0') && !/[\uD800-\uDFFF]/u.test(id))

export const JobTargetSchema = JsonValueSchema.pipe(
  z.strictObject({
    threadId: jobIdentity,
    jobId: jobIdentity,
  }),
)

export type JobTarget = Readonly<z.infer<typeof JobTargetSchema>>

export const AgentJobRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jobRequestId: jobIdentity,
    priority: z.int().min(0).max(100).exactOptional(),
    ...TurnStartParamsSchema.out.omit({ clientRequestId: true, threadId: true })
      .shape,
    threadId: jobIdentity,
    // 可选绝对期限覆盖排队期，随原 Agent Job 请求持久化。
    deadlineAt: z.int().positive().exactOptional(),
  }),
).transform((request) => {
  const normalized = { ...request, priority: request.priority ?? 0 }
  // 与持久化后的输入比较，包括优先级和预算中的 -0。
  return JSON.parse(JSON.stringify(normalized)) as typeof normalized
})

export type AgentJobRequest = z.infer<typeof AgentJobRequestSchema>

export const WorkflowJobRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    kind: z.literal('workflow'),
    jobRequestId: jobIdentity,
    threadId: jobIdentity,
    priority: z.int().min(0).max(100).exactOptional(),
    definition: z.union([
      WorkflowSingleAgentDefinitionSchema,
      WorkflowSequentialAgentDefinitionSchema,
    ]),
  }),
).transform((request) => {
  const normalized = { ...request, priority: request.priority ?? 0 }
  // 幂等比较沿用持久 JSON 表示，包括预算和优先级中的 -0。
  return JSON.parse(JSON.stringify(normalized)) as typeof normalized
})

export const JobRequestSchema = z.union([
  AgentJobRequestSchema,
  WorkflowJobRequestSchema,
])
export type WorkflowJobRequest = z.output<typeof WorkflowJobRequestSchema>
export type JobRequest = z.output<typeof JobRequestSchema>
export type JobSubmit = (
  | Omit<AgentJobRequest, 'priority'>
  | (Omit<WorkflowJobRequest, 'priority' | 'definition'> &
      Pick<WorkflowSingleSubmit | WorkflowSequentialAgentSubmit, 'definition'>)
) & { readonly priority?: number }

export const JobStatusSchema = z.enum([
  'queued',
  'claimed',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])

const snapshot = {
  jobId: jobIdentity,
  threadId: jobIdentity,
  jobRequestId: jobIdentity,
  profileId: z.string().min(1),
  status: JobStatusSchema,
  createdAt: EventTimestampSchema,
  updatedAt: EventTimestampSchema,
  seq: z.int().positive(),
  failureCode: z.string().min(1).nullable(),
}
const agentJobSnapshot = z.strictObject({
  ...snapshot,
  kind: z.literal('agent'),
  turnId: z.string().min(1).nullable(),
})
const workflowJobSnapshot = z.strictObject({
  ...snapshot,
  kind: z.literal('workflow'),
  turnId: z.null(),
  workflowRunId: jobIdentity.nullable(),
})
export const JobSnapshotSchema = z.discriminatedUnion('kind', [
  agentJobSnapshot,
  workflowJobSnapshot,
])

export type JobSnapshot = Readonly<z.infer<typeof JobSnapshotSchema>>
export type AgentJobSnapshot = Readonly<z.infer<typeof agentJobSnapshot>>
export type WorkflowJobSnapshot = Readonly<z.infer<typeof workflowJobSnapshot>>

export type JobReceipt = Readonly<
  Pick<JobSnapshot, 'jobId' | 'threadId' | 'jobRequestId' | 'createdAt'>
>
