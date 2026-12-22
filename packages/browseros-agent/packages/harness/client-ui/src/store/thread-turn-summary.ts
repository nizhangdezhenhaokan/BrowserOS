import type { BrowserTurnResultReadResult } from '@browseros/harness-protocol/app/browser-turn'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { ReadTaskResult } from './task-progress'

export type ThreadSummary = NonNullable<BrowserTurnResultReadResult['summary']>
export type ThreadSummaryReader = ReadTaskResult<ThreadSummary | null>
export type InstalledHistory = {
  items: readonly ThreadItem[]
  throughSeq: number
}

/** 独立结果与固定窗口只做证据比对。用完成序号匹配，不把同文、同轮或同一页当作同一条消息。 */
export function matchThreadSummary(
  summary: ThreadSummary,
  history?: InstalledHistory,
) {
  if (!history || summary.itemSeq > history.throughSeq)
    return { kind: 'separate' } as const
  const item = history.items.find(
    (row) => row.itemId === summary.itemId || row.lastSeq === summary.itemSeq,
  )
  if (!item) return { kind: 'separate' } as const
  if (
    item.threadId !== summary.threadId ||
    item.turnId !== summary.turnId ||
    item.itemId !== summary.itemId ||
    item.lastSeq !== summary.itemSeq ||
    item.createdSeq <= summary.acceptedSeq ||
    item.createdSeq > item.lastSeq ||
    item.payload.type !== 'assistant_message' ||
    item.payload.status !== 'completed' ||
    item.payload.text !== summary.text
  )
    return { kind: 'invalid' } as const
  return { kind: 'linked', key: item.createdSeq } as const
}
