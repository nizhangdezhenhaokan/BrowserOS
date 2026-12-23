import type { ServerConversationSummary } from './conversations.hooks'

export const HISTORY_PAGE_SIZE = 30

export function conversationTitle(
  lastUserMessage: string,
  title?: string,
): string {
  return title?.trim() || lastUserMessage.trim() || '未命名对话'
}

/** 按本地日历分为今天、昨天、近七天，更早的记录按年月分组。 */
export function historyDateGroup(timestamp: number, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (timestamp >= today.getTime()) return '今天'
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  if (timestamp >= yesterday.getTime()) return '昨天'
  // 近七天包含今天和前六个自然日；今天、昨天优先单列，避免重复。
  const weekStart = new Date(today)
  weekStart.setDate(weekStart.getDate() - 6)
  if (timestamp >= weekStart.getTime()) return '近七天'
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

export function historyTimestamp(timestamp: number, now: Date): string {
  if (historyDateGroup(timestamp, now) === '今天') {
    const minutes = Math.max(
      0,
      Math.floor((now.getTime() - timestamp) / 60_000),
    )
    if (minutes < 1) return '刚刚'
    if (minutes < 60) return `${minutes} 分钟前`
    const hours = Math.floor(minutes / 60)
    return `${hours} 小时前`
  }
  // 行内时间仍按本地日期判断，与列表的年月分组相互独立。
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  yesterday.setDate(yesterday.getDate() - 1)
  return new Date(timestamp).toLocaleString(
    undefined,
    timestamp >= yesterday.getTime()
      ? { hour: 'numeric', minute: '2-digit' }
      : {
          month: 'short',
          day: 'numeric',
          ...(new Date(timestamp).getFullYear() !== now.getFullYear()
            ? { year: 'numeric' as const }
            : {}),
        },
  )
}

/** Search all locally stored summaries before limiting the visible rows. */
export function historyList(
  conversations: ServerConversationSummary[],
  search: string,
  limit: number,
  now: Date,
) {
  const query = search.trim().toLocaleLowerCase()
  const matching = conversations
    .filter((item) =>
      conversationTitle(item.lastUserMessage, item.title)
        .toLocaleLowerCase()
        .includes(query),
    )
    .sort(
      (a, b) => b.lastMessagedAt - a.lastMessagedAt || a.id.localeCompare(b.id),
    )
  const groups: {
    label: string
    conversations: ServerConversationSummary[]
  }[] = []
  for (const conversation of matching.slice(0, limit)) {
    const label = historyDateGroup(conversation.lastMessagedAt, now)
    let group = groups.at(-1)
    if (group?.label !== label) {
      group = { label, conversations: [] }
      groups.push(group)
    }
    group.conversations.push(conversation)
  }
  return { groups, hasMore: matching.length > limit, total: matching.length }
}
