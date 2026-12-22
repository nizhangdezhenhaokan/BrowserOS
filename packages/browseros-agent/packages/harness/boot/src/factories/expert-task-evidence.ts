import { isDeepStrictEqual } from 'node:util'
import { findRootToolTaskAdmission } from '@browseros/harness-core/runtime/turn-admission'
import {
  EXPERT_TASK_TOOL_NAME,
  type ExpertQueryTurn,
  type RemoteTaskBinding,
} from '@browseros/harness-core-api/ports/expert-task'
import type {
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolInvocationSnapshot,
  ToolRegistrationReference,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type ExpertCancellation,
  ExpertTaskObservationSchema,
  type ExpertTaskTarget,
  type ExpertTaskView,
} from '@browseros/harness-protocol/app/expert-task'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { isPendingAtSnapshot } from './browser-turn-approval'
import { readerRequestId, readerResources } from './expert-task-reader'
import {
  matchesApproval,
  readToolCard,
  verifiedInvocation,
} from './turn-tool-evidence'

type Permission = { grant: PersistenceScope; tool: ToolRegistrationReference }
export type ExpertManagement = {
  agent: string
  read: Permission | undefined
  cancel: Permission | undefined
}

/** 索引只提供定位，原请求、授权、执行身份和资源都要在同一快照中核对。 */
async function readQueryTurn(
  view: PersistenceReadView,
  binding: RemoteTaskBinding,
  { grant, tool }: Permission,
  agent: string,
  query: ExpertQueryTurn,
  action: 'read' | 'cancel',
) {
  const threadId = binding.readerThreadId
  if (!threadId) return undefined
  const { turnId, clientRequestId, acceptedSeq, expectedVersion } = query
  if (clientRequestId !== readerRequestId(binding, expectedVersion, action))
    return undefined
  const receipt = await findRootToolTaskAdmission(view, {
    principal: grant.principal,
    threadId,
    clientRequestId,
    tool,
    arguments: { taskId: binding.taskId },
  })
  if (
    !receipt.ok ||
    receipt.value?.turnId !== turnId ||
    receipt.value.acceptedSeq !== acceptedSeq
  )
    return undefined
  const record = await view.admissions.find(threadId, clientRequestId)
  const turn = await view.turns.read(threadId, turnId)
  if (
    !record ||
    !turn ||
    turn.turn.acceptedSeq !== acceptedSeq ||
    turn.turn.clientRequestId !== clientRequestId ||
    turn.turn.driver !== 'tool-task' ||
    turn.turn.threadId !== threadId ||
    turn.turn.turnId !== turnId ||
    record.configuration.agent.agentDefinitionId !== agent ||
    record.configuration.driver.kind !== 'tool-task'
  )
    return undefined
  const { context } = record
  if (
    context.hostEpoch !== grant.hostEpoch ||
    context.lineage.type !== 'root' ||
    !isDeepStrictEqual(context.principal, grant.principal) ||
    !isDeepStrictEqual(context.authorization, {
      ...grant.authorization,
      readOnly: action === 'read',
    }) ||
    context.execution.turnId !== turnId ||
    context.execution.threadId !== threadId
  )
    return undefined
  return { turn, context }
}

type RecordView = NonNullable<Awaited<ReturnType<typeof readQueryTurn>>>

function matchesIntent(
  invocation: ToolInvocationSnapshot,
  binding: RemoteTaskBinding,
  tool: ToolRegistrationReference,
  { context }: RecordView,
) {
  const { intent } = invocation
  if (
    !intent ||
    invocation.origin.source !== 'tool-task' ||
    invocation.origin.lineage.type !== 'root' ||
    !isDeepStrictEqual(invocation.tool, tool) ||
    !isDeepStrictEqual(invocation.origin.turn, context.execution) ||
    !isDeepStrictEqual(intent.origin, invocation.origin) ||
    intent.invocationId !== invocation.invocationId ||
    !isDeepStrictEqual(intent.descriptor.reference, tool) ||
    !isDeepStrictEqual(intent.arguments, { taskId: binding.taskId }) ||
    intent.context.hostEpoch !== context.hostEpoch ||
    !isDeepStrictEqual(intent.context.principal, context.principal) ||
    !isDeepStrictEqual(intent.context.authorization, context.authorization) ||
    intent.context.resources.workspace ||
    !isDeepStrictEqual(
      intent.context.resources.references,
      readerResources(binding),
    ) ||
    !isDeepStrictEqual(intent.resources, [readerResources(binding)[0]])
  )
    return false
  return true
}

async function verifiedOutput(
  view: PersistenceReadView,
  binding: RemoteTaskBinding,
  tool: ToolRegistrationReference,
  record: RecordView,
) {
  const { turn } = record
  const { threadId, turnId } = turn.turn
  const calls = await view.toolInvocations.readTask?.(threadId, turnId)
  const call = calls?.[0]
  if (turn.turn.status !== 'completed' || calls?.length !== 1 || !call?.claimed)
    return undefined
  const invocation = verifiedInvocation(call)
  if (
    invocation?.status !== 'succeeded' ||
    invocation.dispatch !== 'dispatched' ||
    !matchesIntent(invocation, binding, tool, record)
  )
    return undefined
  const { output } = invocation
  if (
    output.artifactIds.length ||
    output.delegation ||
    !isDeepStrictEqual(output.modelContent, [
      { type: 'text', text: JSON.stringify(output.value) },
    ])
  )
    return undefined
  const card = await readToolCard(view, turn, invocation)
  const result = ExpertTaskObservationSchema.safeParse(output.value)
  return card &&
    !card.delegation &&
    result.success &&
    result.data.taskId === binding.taskId
    ? result.data
    : undefined
}

/** 主体索引失配也会返回空私账。只能用原执行在创建调用前结算的事实证明未派发。 */
async function settledBeforeInvocation(
  view: PersistenceReadView,
  snapshot: RecordView['turn'],
) {
  const { threadId, turnId, acceptedSeq } = snapshot.turn
  const { events } = await view.events.read({
    threadId,
    afterSeq: acceptedSeq,
    throughSeq: snapshot.throughSeq,
    limit: 3, // 未进入工具时最多包含启动、进入取消中、结算。
  })
  for (const event of events) {
    if (!('turnId' in event) || event.turnId !== turnId) return false
    if (event.type === 'turn/settled')
      return isDeepStrictEqual(event.payload.turn, snapshot.turn)
    if (event.type === 'turn/started') continue
    if (
      event.type !== 'turn/status_changed' ||
      event.payload.turn.status !== 'cancelling'
    )
      return false
  }
  return false
}

/** 取消的审批、核销和派发要属于管理线程本次调用，不能复用第一次发送的决定。 */
async function readCancellation(
  view: PersistenceReadView,
  binding: RemoteTaskBinding,
  tool: ToolRegistrationReference,
  record: RecordView,
  query: ExpertQueryTurn,
  now: number,
): Promise<ExpertCancellation | undefined> {
  const { turn, context } = record
  const { threadId, turnId, acceptedSeq, status } = turn.turn
  const active = !isTerminalTurnStatus(status)
  const receipt: ExpertCancellation = {
    threadId,
    turnId,
    version: acceptedSeq,
    expectedVersion: query.expectedVersion,
    status,
    pending: null,
    decision: null,
    observation: null,
    outcome: active ? 'active' : 'not-dispatched',
  }
  const calls = await view.toolInvocations.readTask?.(threadId, turnId)
  if (!calls || calls.length > 1) return
  const call = calls[0]
  if (!call)
    return active || (await settledBeforeInvocation(view, turn))
      ? receipt
      : undefined
  const invocation = verifiedInvocation(call)
  if (!invocation || !matchesIntent(invocation, binding, tool, record)) return
  const approval = await view.toolApprovals.read(invocation.invocationId)
  if (!approval)
    return invocation.authorization || call.claimed ? undefined : receipt
  const { request, decision } = approval
  const card = await readToolCard(view, turn, invocation)
  if (
    !card ||
    card.delegation ||
    request.profileId !== context.principal.profileId ||
    request.toolName !== EXPERT_TASK_TOOL_NAME.cancel ||
    request.delegationId ||
    request.invocationId !== invocation.invocationId ||
    request.argumentsDigest !== invocation.intent?.argumentsDigest ||
    approval.intentRevision !== invocation.intent?.revision ||
    request.policyRevision !== context.authorization.policyRevision ||
    !(await matchesApproval(view, turn, invocation, approval))
  )
    return
  receipt.decision = decision
  if (
    active &&
    invocation.status === 'prepared' &&
    now < request.expiresAt &&
    isPendingAtSnapshot(
      approval,
      turn,
      binding.profileId,
      EXPERT_TASK_TOOL_NAME.cancel,
    )
  )
    receipt.pending = request
  if (active) return receipt
  if (approval.closed) {
    if (call.claimed || decision) return
    receipt.closed = {
      status: approval.closed,
      threadId,
      turnId,
      approvalId: request.approvalId,
      invocationId: request.invocationId,
    }
  }
  if (status === 'completed') {
    const observed = await verifiedOutput(view, binding, tool, record)
    if (!observed || decision?.decision !== 'approve_once') return
    receipt.outcome = 'settled'
    receipt.observation = observed
  } else if (
    call.claimed &&
    (!('dispatch' in invocation) || invocation.dispatch !== 'not-dispatched')
  ) {
    // 可能已进入外部服务，即使管理 Turn 已中断也只能按原请求查证。
    receipt.outcome = 'unconfirmed'
  }
  return receipt
}

/** 查询和取消同一线程互斥。各自取最近接纳，另保留最近成功的 GetTask 正文。 */
export async function readExpertTaskEvidence(
  view: PersistenceReadView,
  target: ExpertTaskTarget,
  binding: RemoteTaskBinding,
  permissions: ExpertManagement,
  now: number,
): Promise<ExpertTaskView | undefined> {
  const { agent, read, cancel } = permissions
  const empty: ExpertTaskView = {
    ...target,
    phase: 'initial',
    version: 0,
    observedVersion: 0,
    latest: null,
    ...(cancel && { cancellation: { canRefresh: !!read, receipt: null } }),
  }
  const threadId = binding.readerThreadId
  if (!threadId) return empty
  const thread = await view.threads.read(threadId)
  if (
    thread?.thread.driver !== 'tool-task' ||
    thread.thread.agentDefinitionId !== agent ||
    thread.thread.origin.type !== 'root' ||
    thread.thread.profileId !== binding.profileId ||
    thread.thread.archived ||
    !view.expertTasks
  )
    return undefined
  const head = await view.expertTasks.queryTurn(binding, false)
  if (!head)
    return thread.activeTurnId || thread.throughSeq !== 1 ? undefined : empty
  if (thread.activeTurnId && thread.activeTurnId !== head.turnId) return
  const action = head.clientRequestId.startsWith('cancel:') ? 'cancel' : 'read'
  const lastCancel =
    action === 'cancel'
      ? head
      : cancel
        ? await view.expertTasks.queryTurn(binding, false, 'cancel')
        : null
  if (lastCancel) {
    if (!cancel || !empty.cancellation) return undefined
    const record = await readQueryTurn(
      view,
      binding,
      cancel,
      agent,
      lastCancel,
      'cancel',
    )
    if (!record || record.turn.throughSeq > thread.throughSeq) return undefined
    const receipt = await readCancellation(
      view,
      binding,
      cancel.tool,
      record,
      lastCancel,
      now,
    )
    if (
      !receipt ||
      (receipt.outcome === 'active') !==
        (thread.activeTurnId === lastCancel.turnId) ||
      (receipt.outcome === 'active' && lastCancel !== head)
    )
      return undefined
    empty.cancellation.receipt = receipt
  }
  const query =
    action === 'read'
      ? head
      : await view.expertTasks.queryTurn(binding, false, 'read')
  if (!query) return empty
  if (!read) return undefined
  return withQueryEvidence(
    view,
    binding,
    thread,
    agent,
    read,
    query,
    head,
    empty,
  )
}

/** 最新查询可能仍在执行或已失败。只从最后成功的 GetTask 读取正文。 */
async function withQueryEvidence(
  view: PersistenceReadView,
  binding: RemoteTaskBinding,
  thread: ThreadSnapshot,
  agent: string,
  read: Permission,
  query: ExpertQueryTurn,
  head: ExpertQueryTurn,
  empty: ExpertTaskView,
): Promise<ExpertTaskView | undefined> {
  if (!view.expertTasks) return
  const record = await readQueryTurn(view, binding, read, agent, query, 'read')
  if (!record || record.turn.throughSeq > thread.throughSeq) return undefined
  const { status } = record.turn.turn
  const active = !isTerminalTurnStatus(status)
  if (
    active !== (thread.activeTurnId === query.turnId) ||
    (active && query !== head)
  )
    return undefined
  const state: ExpertTaskView = {
    ...empty,
    version: query.acceptedSeq,
    phase: active
      ? 'refreshing'
      : status === 'completed'
        ? 'updated'
        : 'failed',
  }
  const success =
    status === 'completed'
      ? query
      : await view.expertTasks.queryTurn(binding, true, 'read')
  if (!success) return state
  const completed =
    success === query
      ? record
      : await readQueryTurn(view, binding, read, agent, success, 'read')
  if (!completed || completed.turn.throughSeq > thread.throughSeq)
    return undefined
  const latest = await verifiedOutput(view, binding, read.tool, completed)
  return latest
    ? { ...state, observedVersion: success.acceptedSeq, latest }
    : undefined
}
