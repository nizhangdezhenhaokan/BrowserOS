import {
  type HistoryReadResult,
  HistoryReadResultSchema,
} from '@browseros/harness-protocol/app/history'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import { ThreadDirectoryError, type ThreadHistoryTarget } from './thread-list'

/** 水位、游标链和已验 Item 属于同一个窗口。换版在未发布的独立窗口中构建。 */
export function historyWindow({
  throughSeq,
  scope,
  snapshot,
}: ThreadHistoryTarget) {
  const cursors = new Set<string>()
  const ids = new Set<string>()
  let items: readonly ThreadItem[] = []
  let cursor: string | undefined
  let pages = 0
  return {
    throughSeq,
    get items() {
      return items
    },
    get cursor() {
      return cursor
    },
    get pages() {
      return pages
    },
    accept(result: HistoryReadResult) {
      const page = HistoryReadResultSchema.safeParse(result).data
      if (
        !page ||
        page.profileId !== scope.profileId ||
        page.threadId !== snapshot.thread.threadId ||
        page.throughSeq !== throughSeq ||
        (page.nextCursor !== null && cursors.has(page.nextCursor)) ||
        (page.items[0]?.createdSeq ?? Infinity) <=
          (items.at(-1)?.createdSeq ?? 0) ||
        page.items.some((item) => ids.has(item.itemId))
      )
        throw new ThreadDirectoryError('invalid')
      for (const item of page.items) ids.add(item.itemId)
      cursor = page.nextCursor ?? undefined
      if (cursor !== undefined) cursors.add(cursor)
      items = [...items, ...page.items]
      pages++
    },
  }
}
