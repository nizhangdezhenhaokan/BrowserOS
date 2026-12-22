import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  BrowserApprovalCheck,
  BrowserApprovalPrompt,
} from '@browseros/harness-client-ui/browser-progress'
import {
  type ApprovalDecision,
  type ApprovalRespondResult,
  type ApprovalTarget,
  matchesApprovalTarget,
  type PendingApproval,
  samePendingApproval,
} from '@browseros/harness-protocol/app/approval'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import {
  type BrowserApprovalAttempt,
  clearBrowserApprovalAttempt,
  reserveBrowserApprovalAttempt,
} from './harness-browser-approval-attempt'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import {
  type BrowserTurnClient,
  prepareHarnessBrowserApproval,
  readHarnessBrowserTurnStatus,
  withOriginalBrowserConnection,
} from './harness-browser-turn'
import {
  type HarnessReceiptBinding,
  sameHarnessReceiptBinding,
} from './harness-session-receipt'

type ApprovalConnection = <T>(
  target: HarnessReceiptBinding,
  lifetime: AbortSignal,
  request: (
    client: Pick<
      BrowserTurnClient,
      'readApproval' | 'respondApproval' | 'readApprovalReceipt'
    >,
    signal: AbortSignal,
  ) => Promise<T>,
) => Promise<T>

/** 进度可用原观察连接或本人短连接。历史必须提供本页当前代的连接。 */
export type BrowserApprovalAccess = {
  readonly current?: BrowserTurnTarget
  readonly borrow?: ApprovalConnection
  readonly recorded?: (receipt: ApprovalRespondResult) => void
}

type Recorded = { status: 'recorded'; receipt: ApprovalRespondResult }
export type BrowserApprovalOutcome =
  | Recorded
  | { status: 'rejected'; message: string }
  | {
      status: 'unconfirmed'
      attempt: BrowserApprovalAttempt
      decision?: ApprovalDecision
    }

/** 只有明确的业务拒绝可结束原审批答复尝试。 */
function approvalRejection(error: unknown) {
  if (!(error instanceof JsonRpcResponseError)) return
  const parsed = HarnessErrorDataSchema.safeParse(error.data)
  if (!parsed.success) return
  switch (parsed.data.code) {
    case HARNESS_ERROR_CODES.APPROVAL_EXPIRED:
    case HARNESS_ERROR_CODES.STALE_RESOURCE:
      return '原审批或标签页授予已失效。'
    case HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT:
      return '原审批已有其他决定。'
    case HARNESS_ERROR_CODES.HOST_UNAVAILABLE:
    case HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED:
    case HARNESS_ERROR_CODES.PERMISSION_DENIED:
      return '当前 Harness 无法接纳这次审批答复。'
  }
}

function rejected(message: string): BrowserApprovalOutcome {
  return { status: 'rejected', message }
}

/** 设置、进度和历史共用。只回答用户已经看过的那次委派，刷新和恢复都不能代为答复。 */
export async function respondToBrowserApproval(
  saved: BrowserTurnTarget,
  pending: PendingApproval,
  throughSeq: number,
  decision: ApprovalDecision,
  lifetime: AbortSignal,
  { borrow = withOriginalBrowserConnection }: BrowserApprovalAccess = {},
  eligible?: AbortSignal,
): Promise<BrowserApprovalOutcome> {
  const request = prepareHarnessBrowserApproval(pending, decision)
  if (
    pending.profileId !== saved.profileId ||
    pending.threadId !== saved.receipt.threadId ||
    pending.turnId !== saved.receipt.turnId ||
    Date.now() >= pending.expiresAt
  )
    return rejected('原审批已失效。请重新查看任务状态。')

  let reserved: BrowserApprovalAttempt | undefined
  let sent = false
  try {
    const result = await borrow<BrowserApprovalOutcome>(
      saved,
      lifetime,
      async (client, signal) => {
        // 换轮或停止可撤去尚未发出的答复，已发出的决定仍归原审批结算。
        const beforeSend = eligible
          ? AbortSignal.any([signal, eligible])
          : signal
        beforeSend.throwIfAborted()
        const entry = await reserveBrowserApprovalAttempt(
          saved,
          request,
          beforeSend,
        )
        if (!entry) return rejected('无法登记本次审批，请检查扩展会话。')
        if (!entry.created)
          return { status: 'unconfirmed', attempt: entry.attempt }
        reserved = entry.attempt
        beforeSend.throwIfAborted()

        // 另一页可能在本页展示期间已经处理。按原接纳重查，不能改答新的待审批项。
        const { snapshot, pendingApproval } =
          await readHarnessBrowserTurnStatus(client, saved, beforeSend)
        if (
          snapshot.throughSeq < throughSeq ||
          !pendingApproval ||
          !samePendingApproval(pendingApproval, pending) ||
          Date.now() >= pending.expiresAt
        )
          return rejected('原审批已处理或已失效，请刷新任务状态。')
        beforeSend.throwIfAborted()
        sent = true
        const receipt = await client.respondApproval(request, signal)
        if (
          !matchesApprovalTarget(receipt, request) ||
          receipt.decision !== decision ||
          receipt.decidedSeq <= snapshot.throughSeq
        )
          throw new Error('Unexpected Browser approval receipt')
        return { status: 'recorded', receipt }
      },
    )
    if (reserved) await clearBrowserApprovalAttempt(reserved)
    return result
  } catch (error) {
    const message = approvalRejection(error)
    if (reserved && sent && !message)
      return { status: 'unconfirmed', attempt: reserved, decision }
    if (reserved) await clearBrowserApprovalAttempt(reserved)
    return rejected(message ?? '审批答复提交前未成功。请重新查看任务状态。')
  }
}

/** 可在根任务结束或 Tab 授予撤回后查证。只发送原四个标识，不发送决定。 */
export async function checkBrowserApprovalReceipt(
  attempt: BrowserApprovalAttempt,
  lifetime: AbortSignal,
  current?: BrowserTurnTarget,
  borrow: ApprovalConnection = withOriginalBrowserConnection,
) {
  // 恢复的记录是独立对象。必须核实完整的原接纳后才可借用正在观察的签名连接。
  const original =
    current && matchesBrowserApprovalAdmission(attempt, current)
      ? current
      : attempt
  const receipt = await borrow(original, lifetime, async (client, signal) => {
    const { receipt } = await client.readApprovalReceipt(attempt, signal)
    signal.throwIfAborted()
    if (
      receipt &&
      (!matchesApprovalTarget(receipt, attempt) ||
        receipt.decidedSeq <= attempt.acceptedSeq)
    )
      throw new Error('Unexpected Browser approval receipt')
    return receipt
  })
  if (receipt) await clearBrowserApprovalAttempt(attempt)
  return receipt
}

export function matchesBrowserApprovalAdmission(
  attempt: BrowserApprovalAttempt,
  current: BrowserTurnTarget,
) {
  return (
    sameHarnessReceiptBinding(attempt, current) &&
    current.receipt.threadId === attempt.threadId &&
    current.receipt.turnId === attempt.turnId &&
    current.receipt.acceptedSeq === attempt.acceptedSeq
  )
}

function approvalKey(
  { threadId, turnId, approvalId, invocationId }: ApprovalTarget,
  acceptedSeq: number,
) {
  return JSON.stringify([
    threadId,
    turnId,
    acceptedSeq,
    approvalId,
    invocationId,
  ])
}

export function browserApprovalCheck(
  attempt: BrowserApprovalAttempt,
  access: BrowserApprovalAccess,
): BrowserApprovalCheck {
  return {
    key: approvalKey(attempt, attempt.acceptedSeq),
    attemptId: attempt.attemptId,
    turnId: attempt.turnId,
    async check(signal) {
      const receipt = await checkBrowserApprovalReceipt(
        attempt,
        signal,
        access.current,
        access.borrow,
      )
      if (receipt && !signal.aborted) access.recorded?.(receipt)
      return receipt
    },
  }
}

export function browserApprovalPrompt(
  saved: BrowserTurnTarget,
  pendingApproval: PendingApproval,
  throughSeq: number,
  access: BrowserApprovalAccess,
  eligible?: AbortSignal,
): BrowserApprovalPrompt {
  const { reason, argumentsSummary, resourceScopeSummary, expiresAt, turnId } =
    pendingApproval
  return {
    key: approvalKey(pendingApproval, saved.receipt.acceptedSeq),
    ...(saved.purpose && { purpose: saved.purpose }),
    reason,
    argumentsSummary,
    resourceScopeSummary,
    expiresAt,
    turnId,
    async respond(decision, signal) {
      const result = await respondToBrowserApproval(
        saved,
        pendingApproval,
        throughSeq,
        decision,
        signal,
        access,
        eligible,
      )
      if (result.status === 'recorded' && !signal.aborted)
        access.recorded?.(result.receipt)
      return result.status === 'unconfirmed'
        ? {
            status: 'unconfirmed',
            recovery: browserApprovalCheck(result.attempt, access),
          }
        : result
    },
  }
}
