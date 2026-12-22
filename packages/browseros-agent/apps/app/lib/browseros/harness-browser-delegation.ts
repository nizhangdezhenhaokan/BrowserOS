import { acceptsTaskSnapshot } from '@browseros/harness-client-ui/browser-progress'
import {
  type BrowserTurnDelegationReadResult,
  BrowserTurnDelegationReadResultSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import type { ToolInvocationStatus } from '@browseros/harness-protocol/app/item'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import {
  type BrowserTurnClient,
  withOriginalBrowserConnection,
} from './harness-browser-turn'

function acceptsTool(
  before: ToolInvocationStatus | null,
  next: ToolInvocationStatus | null,
) {
  if (!before || before === next) return true
  if (!next || next === 'prepared') return false
  if (before === 'prepared') return true
  if (next === 'authorized') return false
  return before === 'authorized' || before === 'dispatched'
}

/** 子流可以单独推进。父流的审批、委派关系及结算不能在同一水位被替换。 */
function follows(
  previous: BrowserTurnDelegationReadResult,
  result: BrowserTurnDelegationReadResult,
) {
  const same = previous.throughSeq === result.throughSeq
  if (previous.throughSeq > result.throughSeq) return false
  const before = previous.delegation
  const next = result.delegation
  if (!before) return !same || !next
  if (!next || !acceptsTool(before.status, next.status)) return false
  if (
    (same || before.approval !== 'pending') &&
    before.approval !== next.approval
  )
    return false
  if (
    same &&
    (before.status !== next.status ||
      before.child?.settled !== next.child?.settled)
  )
    return false
  if (!before.child) return true
  const child = next.child
  if (!child) return false
  if (
    before.child.settled &&
    (!child.settled || child.throughSeq !== before.child.throughSeq)
  )
    return false
  if (
    child.throughSeq === before.child.throughSeq &&
    child.axStatus !== before.child.axStatus
  )
    return false
  return (
    acceptsTaskSnapshot(before.child, child) &&
    acceptsTool(before.child.axStatus, child.axStatus)
  )
}

/** 手动读取和各代观察共用原接纳及两条水位，过期等待不能修改校验基线。 */
export function createBrowserDelegationReader(
  saved: BrowserTurnTarget,
  verified?: (data: BrowserTurnDelegationReadResult) => void,
) {
  let previous: BrowserTurnDelegationReadResult | undefined
  const { receipt } = saved
  return async (
    lifetime: AbortSignal,
    minThroughSeq: number | (() => number),
    active?: Pick<BrowserTurnClient, 'readDelegation'>,
  ) => {
    lifetime.throwIfAborted()
    const result = active
      ? await active.readDelegation(receipt, lifetime)
      : await withOriginalBrowserConnection(saved, lifetime, (client, signal) =>
          client.readDelegation(receipt, signal),
        )
    // 原请求等待期间可能已切到别的根执行，不能污染后来一轮核验的基线。
    lifetime.throwIfAborted()
    const current = BrowserTurnDelegationReadResultSchema.parse(result)
    if (
      (saved.purpose && saved.purpose !== current.purpose) ||
      (previous && previous.purpose !== current.purpose) ||
      current.threadId !== receipt.threadId ||
      current.turnId !== receipt.turnId ||
      current.acceptedSeq !== receipt.acceptedSeq ||
      current.throughSeq <
        (typeof minThroughSeq === 'number' ? minThroughSeq : minThroughSeq()) ||
      (previous && !follows(previous, current))
    )
      throw new Error('无法核对原网页摘要委派')
    previous = current
    verified?.(current)
    return current.delegation
  }
}
