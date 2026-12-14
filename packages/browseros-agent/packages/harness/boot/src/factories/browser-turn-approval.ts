import { isDeepStrictEqual } from 'node:util'
import {
  authorizeBrowserTurnApprovalRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistedToolApproval,
  PersistedTurnAdmission,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationSnapshot } from '@browseros/harness-core-api/ports/tool-executor'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { BrowserTurnApprovalReadResult } from '@browseros/harness-protocol/app/browser-turn'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type {
  TurnReadParams,
  TurnSnapshot,
} from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import type { bindDelegateAgent } from './delegate-agent'

type InternalCaller = Extract<CallerContext, { type: 'internal' }>
type Delegate = ReturnType<typeof bindDelegateAgent>
type Browser = ReturnType<typeof bindBrowser>
type GuardedApproval = {
  readonly data: BrowserTurnApprovalReadResult
  readonly canDeliver: () => boolean
}

function isOriginalAdmission(
  admission: PersistedTurnAdmission | null,
  caller: InternalCaller,
  turn: TurnSnapshot['turn'],
): admission is PersistedTurnAdmission {
  return (
    !!admission?.browserGrantFingerprint &&
    admission.request.clientRequestId === turn.clientRequestId &&
    admission.receipt.threadId === turn.threadId &&
    admission.receipt.turnId === turn.turnId &&
    admission.receipt.acceptedSeq === turn.acceptedSeq &&
    admission.context.hostEpoch === caller.hostEpoch &&
    isDeepStrictEqual(admission.context.principal, caller.principal) &&
    admission.context.lineage.type === 'root' &&
    admission.configuration.agent.agentDefinitionId === 'orchestrator' &&
    admission.configuration.driver.kind === 'native-loop'
  )
}

export function originalBrowserIntent(
  invocation: ToolInvocationSnapshot | null,
  approval: PersistedToolApproval,
  admission: PersistedTurnAdmission,
  delegate: Delegate,
) {
  if (!invocation?.intent) return
  const { origin, intent } = invocation
  const { request } = approval
  if (
    origin.source === 'model' &&
    origin.lineage.type === 'root' &&
    isDeepStrictEqual(origin.turn, admission.context.execution) &&
    isDeepStrictEqual(intent.origin, origin) &&
    intent.context.hostEpoch === admission.context.hostEpoch &&
    isDeepStrictEqual(intent.context.principal, admission.context.principal) &&
    request.profileId === admission.context.principal.profileId &&
    request.toolName === delegate.reference.toolName &&
    delegate.matches(invocation.tool) &&
    delegate.matches(intent.descriptor.reference) &&
    invocation.invocationId === request.invocationId &&
    intent.invocationId === request.invocationId &&
    intent.revision === approval.intentRevision &&
    intent.argumentsDigest === request.argumentsDigest &&
    request.delegationId === undefined &&
    intent.arguments &&
    typeof intent.arguments === 'object' &&
    'agentId' in intent.arguments &&
    intent.arguments.agentId === 'browser'
  )
    return intent
}

/** 只显示与快照水位一致且仍未结清的原审批投影。 */
export function isPendingAtSnapshot(
  approval: PersistedToolApproval,
  snapshot: TurnSnapshot,
  profileId: string,
  toolName: string,
) {
  const { request, requestedSeq } = approval
  return (
    request.profileId === profileId &&
    request.threadId === snapshot.turn.threadId &&
    request.turnId === snapshot.turn.turnId &&
    request.toolName === toolName &&
    requestedSeq > snapshot.turn.acceptedSeq &&
    requestedSeq <= snapshot.throughSeq &&
    approval.decision === null &&
    approval.closed === null &&
    approval.consumption === null
  )
}

/** 读审批和答复在各自的原事务里核对同一个根接纳。 */
export async function readOriginalBrowserTurn(
  view: PersistenceReadView,
  thread: ThreadSnapshot | null,
  caller: InternalCaller,
  { threadId, turnId }: TurnReadParams,
) {
  if (
    thread?.thread.threadId !== threadId ||
    thread.thread.profileId !== caller.principal.profileId ||
    thread.thread.archived ||
    thread.thread.origin.type !== 'root' ||
    thread.thread.agentDefinitionId !== 'orchestrator' ||
    thread.thread.driver !== 'native-loop'
  )
    return
  const snapshot = await view.turns.read(threadId, turnId)
  if (
    snapshot?.turn.threadId !== threadId ||
    snapshot.turn.turnId !== turnId ||
    snapshot.turn.driver !== 'native-loop'
  )
    return
  const admission = await view.admissions.find(
    threadId,
    snapshot.turn.clientRequestId,
  )
  if (isOriginalAdmission(admission, caller, snapshot.turn))
    return { snapshot, admission, active: thread.activeTurnId === turnId }
}

function snapshotOnly(snapshot: TurnSnapshot): RuntimeResult<GuardedApproval> {
  return {
    ok: true,
    value: {
      data: { snapshot, pendingApproval: null },
      canDeliver: () => true,
    },
  }
}

/** 只按原 P48 接纳关联当前待决审批，原 Tab 失效后停止返回审批。 */
export function bindBrowserTurnApprovalRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  browser: Browser | undefined,
  delegate: Delegate | undefined,
  now: () => number,
) {
  if (!browser || !delegate) return null
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnApprovalRead,
  )

  const readOriginalApproval = async (
    view: PersistenceReadView,
    snapshot: TurnSnapshot,
    admission: PersistedTurnAdmission,
    signal: AbortSignal | undefined,
  ): Promise<RuntimeResult<GuardedApproval>> => {
    const { toolApprovals } = view
    if (!toolApprovals.pendingForTurn)
      return {
        ok: false,
        error: {
          message: '存储不支持查询当前待决审批',
          data: {
            code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
            retryable: false,
          },
        },
      }
    const { threadId, turnId } = snapshot.turn
    const { toolName } = delegate.reference
    const candidates = await toolApprovals.pendingForTurn(
      threadId,
      turnId,
      toolName,
      now(),
    )
    const [approval] = candidates
    if (candidates.length > 1) return staleThread()
    if (!approval) return snapshotOnly(snapshot)
    if (
      !isPendingAtSnapshot(
        approval,
        snapshot,
        admission.context.principal.profileId,
        toolName,
      )
    )
      return staleThread()
    const { request } = approval
    const invocation = await view.toolInvocations.read(request.invocationId)
    if (invocation?.status !== 'prepared') return snapshotOnly(snapshot)
    const intent = originalBrowserIntent(
      invocation,
      approval,
      admission,
      delegate,
    )
    if (!intent) return snapshotOnly(snapshot)
    // 审批投影有独立的 Item 身份，原工具来源通过 invocationId 核对。
    const item = await view.items.read(threadId, approval.itemId)
    if (
      item?.turnId !== turnId ||
      item.payload.type !== 'approval' ||
      item.payload.status !== 'pending' ||
      !isDeepStrictEqual(item.payload.request, request)
    )
      return staleThread()
    const grant = browser.grantFor(intent)
    if (!grant) return snapshotOnly(snapshot)
    return {
      ok: true,
      value: {
        data: { snapshot, pendingApproval: request },
        canDeliver: () =>
          !signal?.aborted &&
          now() < request.expiresAt &&
          browser.grantFor(intent) === grant,
      },
    }
  }

  return async (
    caller: InternalCaller,
    params: TurnReadParams,
    options?: RuntimeReadOptions,
  ): Promise<RuntimeResult<GuardedApproval>> => {
    const result = await read<GuardedApproval>(
      caller,
      params,
      options,
      async (view, thread) => {
        const original = await readOriginalBrowserTurn(
          view,
          thread,
          caller,
          params,
        )
        if (!original) return staleThread()
        const { snapshot, admission, active } = original

        if (!active || snapshot.turn.status !== 'running')
          return snapshotOnly(snapshot)
        return readOriginalApproval(view, snapshot, admission, options?.signal)
      },
    )
    if (!result.ok) return result
    const { data, canDeliver } = result.value.data
    if (
      data.pendingApproval &&
      (data.pendingApproval.policyRevision !==
        result.value.scope.authorization.policyRevision ||
        !canDeliver())
    )
      return snapshotOnly(data.snapshot)
    return { ok: true, value: { data, canDeliver } }
  }
}
