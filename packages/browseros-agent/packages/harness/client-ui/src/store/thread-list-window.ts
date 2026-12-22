import {
  isDirectoryThread,
  type Thread,
} from '@browseros/harness-protocol/app/thread'
import type {
  ThreadDirectoryReader,
  ThreadDirectoryScope,
  ThreadLocator,
  ThreadReadOptions,
} from './thread-list'
import { ThreadDirectoryError } from './thread-read-error'

export function sameDirectoryScope(
  left: ThreadDirectoryScope,
  right: ThreadDirectoryScope,
) {
  return (
    left.hostEpoch === right.hostEpoch &&
    left.profileId === right.profileId &&
    left.subjectId === right.subjectId
  )
}

// SQLite 同毫秒按 UTF-8 BINARY 排序。不要用按本机语言或 UTF-16 单元排序的比较器。
function after(a: string, b: string) {
  const left = a[Symbol.iterator]()
  for (const char of b) {
    const prev = left.next()
    if (prev.done) return true
    if (prev.value !== char)
      return (prev.value.codePointAt(0) ?? 0) < (char.codePointAt(0) ?? 0)
  }
  return false
}

/** 每轮刷新从首页独立构建。目录游标仅表示当前位置，不能移植到新一轮。 */
export function createDirectoryWindow(
  archived: boolean,
  expected?: ThreadDirectoryScope,
) {
  let scope = expected
  let cursor: string | null = null
  let items: readonly Thread[] = []
  const rows = new Map<string, Thread>()
  const cursors = new Set<string>()
  let pages = 0
  return {
    archived,
    get items() {
      return items
    },
    get hasMore() {
      return cursor !== null
    },
    get pages() {
      return pages
    },
    get scope() {
      return scope
    },
    async load(
      source: Pick<ThreadDirectoryReader, 'page'>,
      options: ThreadReadOptions,
      obsolete: () => boolean,
    ) {
      const page = await source.page(
        {
          archived,
          ...(scope && { scope }),
          ...(cursor !== null && { cursor }),
        },
        options,
      )
      options.signal.throwIfAborted()
      if (scope && !sameDirectoryScope(scope, page.scope))
        throw new ThreadDirectoryError('changed')
      // 在途页之前已收到目录失效。原页既不能安装，也不能推进游标。
      if (obsolete()) return
      if (page.nextCursor !== null && cursors.has(page.nextCursor))
        throw new ThreadDirectoryError('invalid')
      let last = items.at(-1)
      const seen = new Set<string>()
      for (const row of page.items) {
        if (
          !isDirectoryThread(row) ||
          row.archived !== archived ||
          row.profileId !== page.scope.profileId ||
          rows.has(row.threadId) ||
          seen.has(row.threadId) ||
          (last &&
            (row.updatedAt > last.updatedAt ||
              (row.updatedAt === last.updatedAt &&
                !after(last.threadId, row.threadId))))
        )
          throw new ThreadDirectoryError('invalid')
        seen.add(row.threadId)
        last = row
      }
      scope = page.scope
      cursor = page.nextCursor
      if (cursor !== null) cursors.add(cursor)
      for (const row of page.items) rows.set(row.threadId, row)
      items = [...items, ...page.items]
      pages++
    },
    // 原选择可能移到后页。仍按原身份点查，不扫描目录寻找同名替代项。
    restore(target: ThreadLocator): ThreadLocator {
      if (
        !scope ||
        !sameDirectoryScope(scope, target.scope) ||
        target.archived !== archived
      )
        throw new ThreadDirectoryError('changed')
      const listed = rows.get(target.threadId)
      if (!listed) return target
      if (
        listed.createdAt !== target.createdAt ||
        listed.driver !== target.driver ||
        listed.agentDefinitionId !== target.agentDefinitionId ||
        listed.updatedAt < target.updatedAt
      )
        throw new ThreadDirectoryError('invalid')
      return { ...target, updatedAt: listed.updatedAt }
    },
  }
}
export type DirectoryWindow = ReturnType<typeof createDirectoryWindow>

export function sameRows(a: DirectoryWindow, b: DirectoryWindow) {
  return (
    a.hasMore === b.hasMore &&
    a.items.length === b.items.length &&
    a.items.every((row, index) => {
      const other = b.items[index]
      return (
        row.threadId === other?.threadId &&
        row.updatedAt === other.updatedAt &&
        row.title === other.title &&
        row.agentDefinitionId === other.agentDefinitionId &&
        row.createdAt === other.createdAt &&
        row.driver === other.driver
      )
    })
  )
}
