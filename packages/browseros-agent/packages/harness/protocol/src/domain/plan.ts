import { z } from 'zod'
import { EventTimestampSchema } from '../events/envelope'
import { JsonValueSchema } from '../rpc/schema'
import {
  type WorkflowRunSnapshot,
  WorkflowRunTargetSchema,
  WorkflowSingleAgentDefinitionSchema,
} from './workflow'

const identity = WorkflowRunTargetSchema.out.shape.workflowRunId
const revision = z.int().positive()
const node = WorkflowSingleAgentDefinitionSchema.in.shape.node

/** 草稿只表达一个可由现有 Workflow 接纳的 Agent 节点。 */
export const PlanCreateSchema = JsonValueSchema.pipe(
  z.strictObject({
    threadId: identity,
    requestId: identity,
    node,
  }),
).transform((request) => JSON.parse(JSON.stringify(request)) as typeof request)

export const PlanTargetSchema = JsonValueSchema.pipe(
  z.strictObject({
    threadId: identity,
    planId: identity,
  }),
)
export const PlanRevisionTargetSchema = JsonValueSchema.pipe(
  PlanTargetSchema.out.extend({ expectedRevision: revision }),
)
export const PlanEditSchema = JsonValueSchema.pipe(
  PlanRevisionTargetSchema.out.extend({ node }),
).transform((request) => JSON.parse(JSON.stringify(request)) as typeof request)
export const PlanConfirmSchema = JsonValueSchema.pipe(
  PlanRevisionTargetSchema.out.extend({ requestId: identity }),
)

const receiptFields = {
  ...PlanTargetSchema.out.shape,
  requestId: identity,
  revision,
}
const confirmationSchema = z.strictObject({
  ...receiptFields,
  workflowRunId: identity,
  jobId: identity,
})

/** 草稿 revision 在修改内容时增长，领域 seq 记录所有 Plan 变更。 */
export const PlanStateSchema = z
  .strictObject({
    ...receiptFields,
    profileId: z.string().min(1),
    seq: revision,
    createdAt: EventTimestampSchema,
    updatedAt: EventTimestampSchema,
    node,
    phase: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('draft') }),
      z.strictObject({ status: z.literal('cancelled') }),
      z.strictObject({
        status: z.literal('submitted'),
        confirmation: confirmationSchema,
      }),
    ]),
  })
  .refine(
    ({ threadId, planId, revision: current, seq, phase }) =>
      seq >= current &&
      (phase.status !== 'submitted' ||
        (phase.confirmation.threadId === threadId &&
          phase.confirmation.planId === planId &&
          phase.confirmation.revision === current)),
  )

export type PlanCreate = Readonly<z.infer<typeof PlanCreateSchema>>
export type PlanTarget = Readonly<z.infer<typeof PlanTargetSchema>>
export type PlanRevisionTarget = Readonly<
  z.infer<typeof PlanRevisionTargetSchema>
>
export type PlanEdit = Readonly<z.infer<typeof PlanEditSchema>>
export type PlanConfirm = Readonly<z.infer<typeof PlanConfirmSchema>>
export type PlanState = Readonly<z.infer<typeof PlanStateSchema>>
export type PlanReceipt = Pick<
  PlanState,
  'threadId' | 'planId' | 'requestId' | 'revision' | 'createdAt'
>
export type PlanConfirmation = Readonly<z.infer<typeof confirmationSchema>>
export type PlanSnapshot = PlanState & {
  readonly workflow: WorkflowRunSnapshot | null
}
