import { isDeepStrictEqual } from 'node:util'
import {
  EXPERT_TURN_AGENT,
  expertTextDigest,
} from '@browseros/harness-core/runtime/expert-turn'
import {
  findRootExpertTurnAdmission,
  originalExpertReference,
} from '@browseros/harness-core/runtime/turn-admission'
import {
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_TOOL_NAME,
} from '@browseros/harness-core-api/ports/expert-task'
import type {
  PersistedToolApproval,
  PersistedTurnAdmission,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationSnapshot } from '@browseros/harness-core-api/ports/tool-executor'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import { expertResource } from '@browseros/harness-experts/registry/catalog'
import { taskArguments } from '@browseros/harness-experts/tools/expert-tasks'
import { canRecordApproval } from '@browseros/harness-protocol/app/approval'
import {
  ExpertFirstReplySchema,
  type ExpertTurnAdmissionParams,
  type ExpertTurnTarget,
  ExpertTurnTargetSchema,
  type ExpertTurnView,
  type ExpertTurnWatchParams,
} from '@browseros/harness-protocol/app/expert-turn'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  type TurnSnapshot,
} from '@browseros/harness-protocol/app/turn'
import { staleThread } from './authorized-thread-read'
import { isPendingAtSnapshot } from './browser-turn-approval'
import type { bindExpertTasks } from './expert-tasks'
import {
  matchesApproval,
  readToolCard,
  verifiedInvocation,
} from './turn-tool-evidence'

type Tasks = Pick<
  ReturnType<typeof bindExpertTasks>,
  'matchesSend' | 'canSend' | 'matchesBinding'
>
type Original = {
  snapshot: TurnSnapshot
  admission: PersistedTurnAdmission
  active: boolean
}

/** 只从原接纳已固定的请求、驱动及执行定位。历史文本和当前目录不提供任何请求字段。 */
export async function locateExpertTurn(
  view: PersistenceReadView,
  thread: ThreadSnapshot,
  scope: PersistenceScope,
  params: ExpertTurnWatchParams,
): Promise<RuntimeResult<ExpertTurnTarget>> {
  const { threadId, turnId } = params
  if (
    thread.thread.archived ||
    thread.thread.agentDefinitionId !== EXPERT_TURN_AGENT ||
    thread.thread.origin.type !== 'root'
  )
    return staleThread()
  const snapshot = await view.turns.read(threadId, turnId)
  const clientRequestId = snapshot?.turn.clientRequestId
  if (!clientRequestId || snapshot?.turn.acceptedSeq !== params.acceptedSeq)
    return staleThread()
  const admission = await view.admissions.find(threadId, clientRequestId)
  if (!admission) return staleThread()
  const candidate = ExpertTurnTargetSchema.safeParse({
    ...params,
    clientRequestId,
    ...originalExpertReference(admission),
  })
  if (!candidate.success) return staleThread()
  // 复用完整接纳比较，包括原正文摘要、主体、Host 代、授权范围、活动槽及持久回执。
  const proof = await readOriginalExpertTurn(
    view,
    thread,
    scope,
    candidate.data,
  )
  return proof.ok && proof.value
    ? { ok: true, value: candidate.data }
    : staleThread()
}

/** 同一授权读视图内，先核对原请求，再核对原执行的全部定位。 */
export async function readOriginalExpertTurn(
  view: PersistenceReadView,
  thread: ThreadSnapshot | null,
  scope: PersistenceScope,
  params: ExpertTurnAdmissionParams | ExpertTurnTarget,
): Promise<RuntimeResult<Original | null>> {
  const { threadId, clientRequestId } = params
  if (
    !thread ||
    thread.thread.threadId !== threadId ||
    thread.thread.profileId !== scope.principal.profileId ||
    thread.thread.origin.type !== 'root' ||
    thread.thread.driver !== 'native-loop' ||
    thread.thread.agentDefinitionId !== EXPERT_TURN_AGENT
  )
    return staleThread()
  const found = await findRootExpertTurnAdmission(view, scope, params)
  if (!found.ok) return found
  const admission = found.value
  if (!admission)
    return 'turnId' in params ? staleThread() : { ok: true, value: null }
  const { turnId, acceptedSeq } = admission.receipt
  const { authorization, execution } = admission.context
  if (
    ('turnId' in params &&
      (turnId !== params.turnId || acceptedSeq !== params.acceptedSeq)) ||
    authorization.scopeId !== scope.authorization.scopeId ||
    authorization.policyRevision !== scope.authorization.policyRevision ||
    authorization.readOnly ||
    execution.turnId !== turnId ||
    execution.threadId !== threadId ||
    admission.configuration.preset?.presetId !== EXPERT_TURN_AGENT
  )
    return staleThread()
  const snapshot = await view.turns.read(threadId, turnId)
  if (
    !snapshot ||
    snapshot.turn.clientRequestId !== clientRequestId ||
    snapshot.turn.threadId !== threadId ||
    snapshot.turn.turnId !== turnId ||
    snapshot.turn.acceptedSeq !== acceptedSeq ||
    snapshot.turn.driver !== 'native-loop' ||
    snapshot.throughSeq > thread.throughSeq
  )
    return staleThread()
  const active = thread.activeTurnId === turnId
  if (!active && !isTerminalTurnStatus(snapshot.turn.status))
    return staleThread()
  return { ok: true, value: { snapshot, admission, active } }
}

export function originalExpertIntent(
  tasks: Tasks,
  invocation: ToolInvocationSnapshot | null,
  approval: PersistedToolApproval,
  admission: PersistedTurnAdmission,
  params: ExpertTurnTarget,
) {
  if (!invocation?.intent) return
  const { origin, intent, invocationId } = invocation
  const { context } = admission
  const { request } = approval
  const args = taskArguments('send', intent.arguments)
  const resource = expertResource(params)
  const refs = intent.context.resources.references
  if (
    origin.source === 'model' &&
    origin.lineage.type === 'root' &&
    isDeepStrictEqual(origin.turn, context.execution) &&
    isDeepStrictEqual(intent.origin, origin) &&
    intent.context.hostEpoch === context.hostEpoch &&
    isDeepStrictEqual(intent.context.principal, context.principal) &&
    isDeepStrictEqual(intent.context.authorization, context.authorization) &&
    request.profileId === context.principal.profileId &&
    request.threadId === params.threadId &&
    request.turnId === params.turnId &&
    request.toolName === EXPERT_TASK_TOOL_NAME.send &&
    tasks.matchesSend(invocation.tool) &&
    tasks.matchesSend(intent.descriptor.reference) &&
    invocationId === request.invocationId &&
    intent.invocationId === invocationId &&
    intent.revision === approval.intentRevision &&
    intent.argumentsDigest === request.argumentsDigest &&
    request.delegationId === undefined &&
    args?.action === 'send' &&
    args.expertId === params.expertId &&
    expertTextDigest(args.text) === params.textDigest &&
    refs.length === 2 &&
    refs.some((ref) => isDeepStrictEqual(ref, resource)) &&
    refs.some(
      (ref) =>
        ref.namespace === EXPERT_TASK_NAMESPACE &&
        ref.resourceId === params.textDigest,
    ) &&
    isDeepStrictEqual(intent.resources, [resource])
  )
    return intent
  return undefined
}

type Call = Parameters<typeof verifiedInvocation>[0]

/** 审批不等于发包，私有任务绑定也不等于已接收。只交付已结算且观察值一致的首次响应。 */
async function firstReply(
  view: PersistenceReadView,
  tasks: Tasks,
  call: Call,
  invocation: ToolInvocationSnapshot,
  params: ExpertTurnTarget,
): Promise<ExpertTurnView['reply'] | undefined> {
  const { origin, intent, invocationId } = invocation
  if (!intent || origin.source !== 'model' || !view.expertTasks) return
  const binding = await view.expertTasks.findByInvocation(
    params.threadId,
    params.turnId,
    invocationId,
  )
  if (
    binding &&
    (!call.claimed ||
      binding.claimRevision !== call.claimedRevision ||
      binding.profileId !== intent.context.principal.profileId ||
      binding.subjectId !== intent.context.principal.subjectId ||
      binding.agentInstanceId !== origin.turn.agentInstanceId ||
      binding.itemId !== origin.itemId ||
      binding.threadId !== params.threadId ||
      binding.turnId !== params.turnId ||
      binding.invocationId !== invocationId ||
      binding.managerResourceId !== params.textDigest ||
      binding.route.expertId !== params.expertId ||
      binding.route.expertRevision !== params.expertRevision ||
      !tasks.matchesBinding(intent.context, binding.route))
  )
    return
  if (invocation.status === 'indeterminate') return { kind: 'unconfirmed' }
  if (invocation.status !== 'succeeded') {
    if ('dispatch' in invocation && invocation.dispatch !== 'not-dispatched')
      return { kind: 'unconfirmed' }
    return null
  }
  const result = ExpertFirstReplySchema.safeParse(invocation.output.value)
  const observed = binding?.observation
  if (
    !result.success ||
    !binding ||
    !observed ||
    result.data.kind !== observed.type ||
    invocation.output.artifactIds.length ||
    invocation.output.delegation ||
    !isDeepStrictEqual(invocation.output.modelContent, [
      { type: 'text', text: JSON.stringify(invocation.output.value) },
    ])
  )
    return
  if (
    result.data.kind === 'task' &&
    (observed.type !== 'task' ||
      result.data.state !== observed.state ||
      result.data.taskId !== binding.taskId)
  )
    return
  return result.data
}

export async function readExpertTurnEvidence(
  view: PersistenceReadView,
  original: Original,
  tasks: Tasks,
  params: ExpertTurnTarget,
  now: number,
): Promise<RuntimeResult<ExpertTurnView>> {
  const { snapshot, admission, active } = original
  const {
    threadId,
    turnId,
    expertId,
    expertRevision,
    acceptedSeq,
    clientRequestId,
  } = params
  const value: ExpertTurnView = {
    textDigest: params.textDigest,
    approvalText: null,
    threadId,
    turnId,
    expertId,
    expertRevision,
    acceptedSeq,
    clientRequestId,
    status: snapshot.turn.status,
    throughSeq: snapshot.throughSeq,
    pending: null,
    decision: null,
    reply: null,
  }
  const calls = await view.toolInvocations.readTask?.(threadId, turnId)
  if (!calls || calls.length > 1) return staleThread()
  const [call] = calls
  if (!call) return { ok: true, value }
  const invocation = verifiedInvocation(call)
  if (
    invocation?.origin.source !== 'model' ||
    !tasks.matchesSend(invocation.tool) ||
    !isDeepStrictEqual(invocation.origin.turn, admission.context.execution)
  )
    return staleThread()
  const approval = await view.toolApprovals.read(invocation.invocationId)
  if (!approval)
    return invocation.authorization || call.claimed
      ? staleThread()
      : { ok: true, value }
  const intent = originalExpertIntent(
    tasks,
    invocation,
    approval,
    admission,
    params,
  )
  if (!intent || !(await matchesApproval(view, snapshot, invocation, approval)))
    return staleThread()
  const card = await readToolCard(view, snapshot, invocation)
  if (!card || card.delegation) return staleThread()
  value.decision = approval.decision
  if (
    active &&
    canRecordApproval(snapshot.turn.status) &&
    invocation.status === 'prepared' &&
    now < approval.request.expiresAt &&
    isPendingAtSnapshot(
      approval,
      snapshot,
      admission.context.principal.profileId,
      EXPERT_TASK_TOOL_NAME.send,
    )
  ) {
    const args = taskArguments('send', intent.arguments)
    if (args?.action !== 'send') return staleThread()
    value.pending = approval.request
    value.approvalText = args.text
  }
  const reply = await firstReply(view, tasks, call, invocation, params)
  if (
    reply === undefined ||
    (reply && approval.decision?.decision !== 'approve_once')
  )
    return staleThread()
  return { ok: true, value: { ...value, reply } }
}
