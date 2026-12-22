import { z } from 'zod'
import { JobStatusSchema } from '../domain/job'
import { EventTimestampSchema } from '../events/envelope'
import { SignedTurnTextSchema } from './common'
import { ToolInvocationStatusSchema } from './item'
import {
  BackgroundPageSchema,
  BackgroundDigestSchema as digest,
  BackgroundIdSchema as id,
} from './jobs'
import { serviceRequest, serviceResponse } from './service-catalog'
import { TurnStatusSchema } from './turn'

/** 只有随包受信模板可选。父 Job 的工具形态不在目录中。 */
export const WorkflowChoiceSchema = z.enum([
  'summary',
  'review',
  'measure',
  'summary-measure',
  'measure-report',
  'conditional',
  'queued-summary',
  'queued-review',
])
export type WorkflowChoice = z.infer<typeof WorkflowChoiceSchema>
export const isQueuedWorkflow = (choice: WorkflowChoice) =>
  choice === 'queued-summary' || choice === 'queued-review'
export const usesWorkflowTool = (choice: WorkflowChoice) =>
  choice === 'measure' ||
  choice === 'measure-report' ||
  choice === 'summary-measure' ||
  choice === 'conditional'
const target = z.strictObject({ threadId: id, workflowRunId: id })
const original = z.strictObject({
  requestId: z.uuidv4(),
  choice: WorkflowChoiceSchema,
  revision: digest,
})
const submit = original.extend({ text: SignedTurnTextSchema })
const locate = original.extend({ textDigest: digest })
const receipt = z
  .discriminatedUnion('mode', [
    original.extend({
      mode: z.literal('direct'),
      ...target.shape,
      definitionRevision: digest,
    }),
    original.extend({
      mode: z.literal('queue'),
      threadId: id,
      jobId: id,
      definitionRevision: digest,
    }),
  ])
  .refine((r) => isQueuedWorkflow(r.choice) === (r.mode === 'queue'))
const admission = z.strictObject({ receipt: receipt.nullable() })
const status = z.enum([
  'queued',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])
const nodeStatus = z.enum([...status.options, 'waiting', 'skipped'])
const row = target
  .extend({
    workflowId: WorkflowChoiceSchema,
    revision: digest,
    createdAt: EventTimestampSchema,
    status,
    parentJobId: id.nullable(),
  })
  .refine((r) => isQueuedWorkflow(r.workflowId) === (r.parentJobId !== null))
const page = z
  .strictObject({
    items: z.array(row).max(6),
    nextCursor: z.string().min(1).max(256).nullable(),
    choices: z.array(WorkflowChoiceSchema).max(8),
    submitRevision: digest.nullable(),
    canObserve: z.boolean(),
  })
  .refine(
    (r) =>
      !!r.choices.length === (r.submitRevision !== null) &&
      new Set(r.choices).size === r.choices.length &&
      (!r.nextCursor || r.items.length > 0) &&
      new Set(r.items.map((i) => i.workflowRunId)).size === r.items.length,
  )
const seq = z.int().positive()
const checkpoint = z.union([
  z.strictObject({ jobSeq: seq, turnId: id, itemId: id, itemSeq: seq }),
  z.strictObject({ turnId: id, invocationId: id, invocationRevision: id }),
])
const invocation = z
  .strictObject({
    invocationId: id,
    revision: id,
    status: ToolInvocationStatusSchema,
    claimed: z.boolean(),
    dispatch: z.enum(['not-dispatched', 'dispatched', 'unknown']),
  })
  .refine(
    (v) =>
      v.status !== 'succeeded' || (v.claimed && v.dispatch === 'dispatched'),
  )
const node = z
  .strictObject({
    nodeId: id,
    threadId: id,
    throughSeq: seq,
    kind: z.enum(['agent', 'tool-task']),
    status: nodeStatus,
    job: z.strictObject({ jobId: id, seq, status: JobStatusSchema }).nullable(),
    execution: z
      .strictObject({ turnId: id, acceptedSeq: seq, status: TurnStatusSchema })
      .nullable(),
    checkpoint: checkpoint.nullable(),
    condition: z.enum(['matched', 'not_matched']).nullable(),
    invocation: invocation.nullable(),
    failure: z
      .enum(['input-missing', 'uncertain', 'denied', 'execution'])
      .nullable(),
  })
  .refine(
    (n) =>
      (n.kind === 'agent' ? !n.invocation && !n.condition : !n.job) &&
      (!n.invocation || n.execution !== null) &&
      (!n.execution || n.execution.acceptedSeq <= n.throughSeq) &&
      ((n.status !== 'waiting' && n.status !== 'skipped') ||
        (!n.job && !n.execution)) &&
      (n.condition !== 'not_matched' || n.status === 'skipped'),
  )
function related(elements: z.infer<typeof node>[]) {
  const [first, next] = elements
  if (
    !first ||
    first.checkpoint ||
    first.status === 'waiting' ||
    first.status === 'skipped'
  )
    return false
  if (!next) return true
  if (
    next.nodeId === first.nodeId ||
    (first.kind === next.kind) !== (first.threadId === next.threadId)
  )
    return false
  const saved = next.checkpoint
  if (!saved) return !next.job && !next.execution && !next.condition
  if (first.status !== 'completed' || saved.turnId !== first.execution?.turnId)
    return false
  if ('jobSeq' in saved)
    return (
      first.kind === 'agent' &&
      first.job?.seq === saved.jobSeq &&
      saved.itemSeq <= first.throughSeq
    )
  return (
    first.kind === 'tool-task' &&
    saved.invocationId === first.invocation?.invocationId &&
    saved.invocationRevision === first.invocation.revision &&
    first.invocation.status === 'succeeded'
  )
}
function matchesTemplate(
  choice: WorkflowChoice,
  nodes: z.infer<typeof node>[],
) {
  const [first, second] = nodes
  if (!first || first.condition) return false
  const startsWithTool = choice === 'measure' || choice === 'measure-report'
  const single =
    choice === 'summary' || choice === 'measure' || choice === 'queued-summary'
  if ((first.kind === 'tool-task') !== startsWithTool || !!second === single)
    return false
  if (!second) return true
  if (
    (second.kind === 'tool-task') !==
    (choice === 'summary-measure' || choice === 'conditional')
  )
    return false
  if (second.condition && choice !== 'conditional') return false
  if (choice === 'conditional' && !!second.checkpoint !== !!second.condition)
    return false
  return (
    first.threadId !== second.threadId || first.throughSeq === second.throughSeq
  )
}
const detail = z
  .strictObject({
    run: row,
    nodes: z.array(node).min(1).max(2),
    cancelRequested: z.boolean(),
    canCancel: z.boolean(),
  })
  .refine(
    (r) =>
      r.nodes[0]?.threadId === r.run.threadId &&
      related(r.nodes) &&
      matchesTemplate(r.run.workflowId, r.nodes) &&
      (!r.canCancel || (!r.cancelRequested && !isFinalWorkflow(r.run.status))),
  )
export function isFinalWorkflow(value: z.infer<typeof status>) {
  return (
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'interrupted'
  )
}
export type WorkflowRow = z.infer<typeof row>
export type WorkflowPage = z.infer<typeof page>
export type WorkflowNode = z.infer<typeof node>
export type WorkflowDetail = z.infer<typeof detail>
export type WorkflowAddress = z.infer<typeof target>
export type SignedWorkflowSubmit = z.infer<typeof submit>
export type SignedWorkflowLocate = z.infer<typeof locate>
export type SignedWorkflowReceipt = z.infer<typeof receipt>

export const workflowParams = {
  'workflow/list': BackgroundPageSchema,
  'workflow/read': target,
  'workflow/submit': submit,
  'workflow/admission/read': locate,
  'workflow/cancel': target,
} as const
export const workflowResults = {
  'workflow/list': page,
  'workflow/read': detail,
  'workflow/submit': receipt,
  'workflow/admission/read': admission,
  'workflow/cancel': row,
} as const
export type WorkflowMethod = keyof typeof workflowParams
export type WorkflowMap = {
  [M in WorkflowMethod]: {
    params: z.infer<(typeof workflowParams)[M]>
    result: z.infer<(typeof workflowResults)[M]>
  }
}
export const workflowRequests = {
  'workflow/list': serviceRequest(
    'workflow/list',
    workflowParams['workflow/list'],
  ),
  'workflow/read': serviceRequest(
    'workflow/read',
    workflowParams['workflow/read'],
  ),
  'workflow/submit': serviceRequest(
    'workflow/submit',
    workflowParams['workflow/submit'],
  ),
  'workflow/admission/read': serviceRequest(
    'workflow/admission/read',
    workflowParams['workflow/admission/read'],
  ),
  'workflow/cancel': serviceRequest(
    'workflow/cancel',
    workflowParams['workflow/cancel'],
  ),
}
export const workflowResponses = {
  'workflow/list': serviceResponse(workflowResults['workflow/list']),
  'workflow/read': serviceResponse(workflowResults['workflow/read']),
  'workflow/submit': serviceResponse(workflowResults['workflow/submit']),
  'workflow/admission/read': serviceResponse(
    workflowResults['workflow/admission/read'],
  ),
  'workflow/cancel': serviceResponse(workflowResults['workflow/cancel']),
}
