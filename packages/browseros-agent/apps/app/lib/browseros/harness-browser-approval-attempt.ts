import {
  type ApprovalTarget,
  ApprovalTargetSchema,
  matchesApprovalTarget,
} from '@browseros/harness-protocol/app/approval'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import {
  harnessReceiptBindingSchema,
  sameHarnessReceiptBinding,
  watchSessionRecords,
  withSessionLock,
} from './harness-session-receipt'

const key = 'session:harness.browser.approval-attempts'
// 只记原接纳和查证目标。没有网页、理由、决定、授权或可重放的答复。
const attemptSchema = harnessReceiptBindingSchema.extend({
  ...ApprovalTargetSchema.shape,
  acceptedSeq: z.int().positive(),
  attemptId: z.uuid(),
})
export type BrowserApprovalAttempt = z.infer<typeof attemptSchema>

function sameTarget(a: BrowserApprovalAttempt, b: BrowserApprovalAttempt) {
  return (
    sameHarnessReceiptBinding(a, b) &&
    a.acceptedSeq === b.acceptedSeq &&
    matchesApprovalTarget(a, b)
  )
}

async function readAttempts() {
  const raw = await storage.getItem<unknown>(key)
  const entries = z.array(z.unknown()).nullish().parse(raw) ?? []
  const result: BrowserApprovalAttempt[] = []
  for (const entry of entries) {
    const parsed = attemptSchema.safeParse(entry)
    if (
      parsed.success &&
      !result.some(
        (item) =>
          item.attemptId === parsed.data.attemptId ||
          sameTarget(item, parsed.data),
      )
    )
      result.push(parsed.data)
  }
  return result
}

/** 跨页只锁会话记录的比较与写入。网络等待期间不占锁。 */
export function reserveBrowserApprovalAttempt(
  { hostEpoch, profileId, subjectId, receipt }: BrowserTurnTarget,
  { approvalId, invocationId, threadId, turnId }: ApprovalTarget,
  signal: AbortSignal,
) {
  if (threadId !== receipt.threadId || turnId !== receipt.turnId) return
  const candidate = attemptSchema.parse({
    hostEpoch,
    profileId,
    subjectId,
    threadId,
    turnId,
    approvalId,
    invocationId,
    acceptedSeq: receipt.acceptedSeq,
    attemptId: crypto.randomUUID(),
  })
  return withSessionLock(
    key,
    async () => {
      const entries = await readAttempts()
      signal.throwIfAborted()
      const existing = entries.find((item) => sameTarget(item, candidate))
      if (existing) return { created: false, attempt: existing }
      await storage.setItem(key, [candidate, ...entries])
      return { created: true, attempt: candidate }
    },
    signal,
  )
}

export function clearBrowserApprovalAttempt(attempt: BrowserApprovalAttempt) {
  return withSessionLock(key, async () => {
    const entries = await readAttempts()
    const remaining = entries.filter(
      (item) =>
        item.attemptId !== attempt.attemptId || !sameTarget(item, attempt),
    )
    if (remaining.length !== entries.length)
      await storage.setItem(key, remaining)
  })
}

export function watchBrowserApprovalAttempts(
  onChange: (entries: readonly BrowserApprovalAttempt[]) => void,
) {
  return watchSessionRecords(
    key,
    () => readAttempts().catch(() => undefined),
    (entries) => {
      if (entries !== undefined) onChange(entries)
    },
  )
}
