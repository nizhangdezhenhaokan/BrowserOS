import { isDeepStrictEqual } from 'node:util'
import { BROWSER_TAB_NAMESPACE } from '@browseros/harness-browser/api'
import {
  outlineDefinition,
  readPageOutline,
} from '@browseros/harness-browser/tools/page-outline'
import { matchesSnapshotOutput } from '@browseros/harness-browser/tools/snapshot'
import { boundedDelegateAgentOutput } from '@browseros/harness-core/tools/delegate-agent'
import type {
  PersistedLocalDelegation,
  PersistedTurnAdmission,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolInvocationIntent,
  ToolInvocationSnapshot,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { BrowserTurnDelegationReadResult } from '@browseros/harness-protocol/app/browser-turn'
import type { TurnSnapshot } from '@browseros/harness-protocol/app/turn'
import { DelegationSettledEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import { frozenRead, matchesReadResources } from './browser-read'
import {
  originalBrowserIntent,
  type readOriginalBrowserTurn,
} from './browser-turn-approval'
import type { bindDelegateAgent } from './delegate-agent'
import {
  matchesApproval,
  readToolCard,
  verifiedInvocation,
} from './turn-tool-evidence'

type Browser = Pick<ReturnType<typeof bindBrowser>, 'matchesSnapshot'>
type Delegate = Pick<
  ReturnType<typeof bindDelegateAgent>,
  'matches' | 'reference'
>
type Original = NonNullable<Awaited<ReturnType<typeof readOriginalBrowserTurn>>>
type Delegation = NonNullable<BrowserTurnDelegationReadResult['delegation']>
type Evidence = {
  readonly delegation: Delegation | null
  /** 仅供 Host 绑定提交监听，不能放入对外的委派投影。 */
  readonly childThreadId?: string
  /** 只有原委派和原 AX 都确认成功时才允许在此父流水位之后选取摘要。 */
  readonly summaryAfterSeq?: number
  readonly extraction?: {
    text: string
    truncated: boolean
    settledSeq: number
    childThroughSeq: number
  }
}

/** 从原关系找子执行，不能用同一 Profile 下另一个 Browser Turn 代替。 */
async function readChild(
  view: PersistenceReadView,
  admission: PersistedTurnAdmission,
  edge: PersistedLocalDelegation,
) {
  const { child, reference, parent, childRequestId } = edge
  const { threadId, turnId } = child
  const thread = await view.threads.read(threadId)
  const { principal, hostEpoch } = admission.context
  const origin = {
    type: 'delegation',
    parentThreadId: parent.threadId,
    delegationId: reference.delegationId,
  }
  if (
    reference.childThreadId !== threadId ||
    reference.childTurnId !== turnId ||
    threadId === parent.threadId ||
    turnId === parent.turnId ||
    child.agentInstanceId === parent.agentInstanceId ||
    thread?.thread.threadId !== threadId ||
    thread.thread.profileId !== principal.profileId ||
    thread.thread.agentDefinitionId !== 'browser' ||
    thread.thread.driver !== 'native-loop' ||
    thread.thread.archived ||
    !isDeepStrictEqual(thread.thread.origin, origin)
  )
    return

  const snapshot = await view.turns.read(threadId, turnId)
  if (
    snapshot?.turn.threadId !== threadId ||
    snapshot.turn.turnId !== turnId ||
    snapshot.turn.clientRequestId !== childRequestId ||
    snapshot.turn.driver !== 'native-loop' ||
    snapshot.throughSeq !== thread.throughSeq
  )
    return
  const stored = await view.admissions.find(threadId, childRequestId)
  if (
    !stored ||
    stored.request.threadId !== threadId ||
    stored.request.clientRequestId !== childRequestId ||
    stored.receipt.threadId !== threadId ||
    stored.receipt.turnId !== turnId ||
    stored.receipt.acceptedSeq !== snapshot.turn.acceptedSeq ||
    !isDeepStrictEqual(
      frozenRead(admission.configuration),
      frozenRead(stored.configuration),
    ) ||
    stored.configuration.agent.agentDefinitionId !== 'browser' ||
    stored.configuration.driver.kind !== 'native-loop' ||
    stored.context.hostEpoch !== hostEpoch ||
    !stored.context.authorization.readOnly ||
    !isDeepStrictEqual(stored.context.principal, principal) ||
    !isDeepStrictEqual(stored.context.execution, child) ||
    !isDeepStrictEqual(stored.context.lineage, {
      ...origin,
      parentTurnId: parent.turnId,
      parentItemId: edge.parentItemId,
      parentInvocationId: edge.parentInvocationId,
    })
  )
    return
  return { snapshot, admission: stored }
}

type Child = NonNullable<Awaited<ReturnType<typeof readChild>>>

/** 只看原 AX 的状态，不从快照文本、工具反馈或模型回答推断执行成功。 */
async function readAxStatus(
  view: PersistenceReadView,
  child: Child,
  intent: ToolInvocationIntent,
  browser: Browser,
) {
  const { threadId, turnId } = child.snapshot.turn
  const calls = await view.toolInvocations.readTask?.(threadId, turnId)
  if (!calls || calls.length > 1) return
  const [call] = calls
  if (!call) return null
  const ax = verifiedInvocation(call)
  const read = frozenRead(child.admission.configuration)
  const { context } = child.admission
  if (
    ax?.origin.source !== 'model' ||
    !(read
      ? isDeepStrictEqual(ax.tool, read.tool) &&
        read.tool.toolName === outlineDefinition.toolName &&
        read.tool.revision === outlineDefinition.revision
      : browser.matchesSnapshot(ax.tool)) ||
    !isDeepStrictEqual(ax.origin.turn, context.execution) ||
    !isDeepStrictEqual(ax.origin.lineage, context.lineage)
  )
    return
  // 尚未生成 intent 时没有可核对的授权资源或卡片。
  if (!ax.intent && ax.status === 'prepared') return null
  if (
    !ax.intent ||
    ax.intent.context.hostEpoch !== context.hostEpoch ||
    !isDeepStrictEqual(ax.intent.context.principal, context.principal) ||
    !isDeepStrictEqual(ax.intent.resources, intent.resources)
  )
    return
  const card = await readToolCard(view, child.snapshot, ax)
  if (!card || card.delegation) return
  if (
    read &&
    (!ax.intent.resources[0] ||
      !matchesReadResources(
        read,
        intent.context.resources.references,
        ax.intent.resources[0],
      ) ||
      !isDeepStrictEqual(
        ax.intent.context.resources.references,
        intent.resources,
      ) ||
      !isDeepStrictEqual(ax.intent.arguments, {}))
  )
    return
  if ('output' in ax && ax.output) {
    if (!read)
      return matchesSnapshotOutput(ax.output)
        ? { status: ax.status }
        : undefined
    const outline = readPageOutline(ax.output)
    if (!outline) return
    return { status: ax.status, outline }
  }
  return { status: ax.status }
}

type Settlement = Awaited<
  ReturnType<
    NonNullable<NonNullable<PersistenceReadView['delegations']>['settlement']>
  >
>

function matchesSettlement(
  edge: PersistedLocalDelegation,
  parent: ToolInvocationSnapshot,
  rootSeq: number,
  child: TurnSnapshot,
  settled: Settlement,
) {
  const output = 'output' in parent ? parent.output : null
  if (!settled) return !output && parent.status !== 'succeeded'
  const event = DelegationSettledEventSchema.safeParse(settled)
  if (!event.success || !parent.intent) return false
  const { payload, seq } = event.data
  if (
    seq <= edge.parentSeq ||
    seq > rootSeq ||
    settled.profileId !== parent.intent.context.principal.profileId ||
    settled.threadId !== edge.parent.threadId ||
    settled.turnId !== edge.parent.turnId ||
    settled.itemId !== edge.parentItemId ||
    payload.invocationId !== edge.parentInvocationId ||
    !isDeepStrictEqual(payload.delegation, edge.reference) ||
    payload.status !== child.turn.status ||
    payload.childThroughSeq !== child.throughSeq ||
    !isDeepStrictEqual(payload.error, child.turn.error)
  )
    return false
  if (!output) return true
  // 按原预算重建委派工具封装，区分正常裁剪和串用另一份结算结果。
  return (
    isDeepStrictEqual(
      output,
      boundedDelegateAgentOutput(payload, parent.intent.limits),
    ) &&
    (parent.status !== 'succeeded' || child.turn.status === 'completed')
  )
}

// 旧实例仅作证据核对。控制命令继续通过原 Host 和当前注册表校验。
function originalDelegate(
  admission: PersistedTurnAdmission,
  delegate: Delegate,
) {
  const read = frozenRead(admission.configuration)
  if (!read) return delegate
  if (
    read.delegate.toolName !== delegate.reference.toolName ||
    read.delegate.revision !== delegate.reference.revision
  )
    return
  return {
    reference: read.delegate,
    matches: (ref: typeof read.delegate) =>
      isDeepStrictEqual(ref, read.delegate),
  }
}

function confirmedResult(
  ax: Awaited<ReturnType<typeof readAxStatus>>,
  settled: Settlement,
  child: Child,
  lastSeq: number,
) {
  if (!settled || ax?.status !== 'succeeded') return {}
  if (!ax.outline) return { summaryAfterSeq: Math.max(settled.seq, lastSeq) }
  return {
    extraction: {
      ...ax.outline,
      settledSeq: settled.seq,
      childThroughSeq: child.snapshot.throughSeq,
    },
  }
}

/** 正文与委派详情共用同一份原根、原审批、父子及工具证据。 */
export async function readBrowserEvidence(
  view: PersistenceReadView,
  { snapshot, admission }: Original,
  browser: Browser,
  delegate: Delegate,
): Promise<RuntimeResult<Evidence>> {
  const { threadId, turnId } = snapshot.turn
  const { delegations, toolInvocations } = view
  if (!delegations?.settlement || !toolInvocations.readTask)
    return {
      ok: false,
      error: {
        message: '存储不支持读取原网页委派',
        data: {
          code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
          retryable: false,
        },
      },
    }
  const calls = await toolInvocations.readTask(threadId, turnId)
  const edges = await delegations.children(threadId, turnId)
  if (calls.length > 1 || edges.length > 1) return staleThread()
  const [call] = calls
  const [edge] = edges
  const empty = { ok: true as const, value: { delegation: null } }
  if (!call) return edge ? staleThread() : empty
  const parent = verifiedInvocation(call)
  if (!parent) return staleThread()
  const approval = await view.toolApprovals.read(parent.invocationId)
  if (!approval)
    return edge || parent.authorization || call.claimed ? staleThread() : empty
  const proof = originalDelegate(admission, delegate)
  if (!proof) return staleThread()
  const intent = originalBrowserIntent(parent, approval, admission, proof)
  if (
    intent?.resources.length !== 1 ||
    intent.resources[0]?.namespace !== BROWSER_TAB_NAMESPACE ||
    !(await matchesApproval(view, snapshot, parent, approval))
  )
    return staleThread()
  const card = await readToolCard(view, snapshot, parent)
  if (!card || !isDeepStrictEqual(card.delegation, edge?.reference))
    return staleThread()
  const { decision } = approval
  const status = parent.status
  const record = {
    approval: decision?.decision ?? approval.closed ?? ('pending' as const),
    status,
  }
  if (!edge) {
    if (
      status === 'succeeded' ||
      ('output' in parent && parent.output?.delegation)
    )
      return staleThread()
    return { ok: true, value: { delegation: { ...record, child: null } } }
  }
  if (
    !call.claimed ||
    call.claimedRevision !== edge.authorizationRevision ||
    !approval.consumption ||
    decision?.decision !== 'approve_once' ||
    !isDeepStrictEqual(edge.parent, admission.context.execution) ||
    edge.parentInvocationId !== parent.invocationId ||
    edge.parentItemId !== card.itemId ||
    edge.reference.targetAgentId !== 'browser' ||
    edge.parentSeq <= decision.decidedSeq ||
    edge.parentSeq >= card.lastSeq
  )
    return staleThread()
  const child = await readChild(view, admission, edge)
  if (!child) return staleThread()
  const settled = await delegations.settlement(edge)
  const ax = await readAxStatus(view, child, intent, browser)
  const axStatus = ax?.status ?? null
  if (
    ax === undefined ||
    !matchesSettlement(
      edge,
      parent,
      snapshot.throughSeq,
      child.snapshot,
      settled,
    )
  )
    return staleThread()
  return {
    ok: true,
    value: {
      childThreadId: child.snapshot.turn.threadId,
      delegation: {
        ...record,
        child: {
          status: child.snapshot.turn.status,
          throughSeq: child.snapshot.throughSeq,
          settled: !!settled,
          axStatus,
        },
      },
      ...(status === 'succeeded' &&
        confirmedResult(ax, settled, child, card.lastSeq)),
    },
  }
}
