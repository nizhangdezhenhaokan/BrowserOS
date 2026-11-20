import { describe, expect, it } from 'bun:test'
import {
  conversationTitle,
  historyDateGroup,
  historyList,
  historyTimestamp,
} from './history-list'

const now = new Date(2026, 8, 8, 12)
const row = (id: string, date: Date, text = id) => ({
  id,
  lastMessagedAt: date.getTime(),
  lastUserMessage: text,
})

describe('local history navigation', () => {
  it('prefers a custom title for display and search, preserving the original snippet', () => {
    const conversation = {
      ...row('renamed', now, 'original question'),
      title: '财务审核',
    }
    expect(
      conversationTitle(conversation.lastUserMessage, conversation.title),
    ).toBe('财务审核')
    expect(historyList([conversation], '财务', 6, now).total).toBe(1)
    expect(historyList([conversation], 'original', 6, now).total).toBe(0)
    expect(conversation.lastUserMessage).toBe('original question')
  })
  it('sorts recent first, caps the combined groups, and searches older rows before capping', () => {
    const conversations = [
      row('old', new Date(2026, 8, 1), 'Weekend trip'),
      row('yesterday', new Date(2026, 8, 7, 20)),
      row('today', new Date(2026, 8, 8, 11)),
    ]
    expect(historyList(conversations, '', 2, now)).toEqual({
      groups: [
        { label: '今天', conversations: [conversations[2]] },
        { label: '昨天', conversations: [conversations[1]] },
      ],
      hasMore: true,
      total: 3,
    })
    const result = historyList(conversations, ' WEEKEND ', 2, now)
    expect(result.groups[0]).toEqual({
      label: '2026-09',
      conversations: [conversations[0]],
    })
    expect(result.hasMore).toBe(false)
    expect(conversations[0]?.id).toBe('old')
  })

  it('groups messages by local calendar days across midnight', () => {
    const midnight = new Date(2026, 8, 8, 0, 0)
    expect(
      historyDateGroup(new Date(2026, 8, 7, 23, 59).getTime(), midnight),
    ).toBe('昨天')
    expect(
      historyDateGroup(new Date(2026, 8, 6, 23, 59).getTime(), midnight),
    ).toBe('近七天')
  })

  it('uses local calendar days across DST and year boundaries', () => {
    const january = new Date(2027, 0, 1, 1)
    expect(historyDateGroup(new Date(2026, 11, 31, 2).getTime(), january)).toBe(
      '昨天',
    )
    const afterSpringChange = new Date(2026, 2, 9, 0, 10)
    expect(
      historyDateGroup(new Date(2026, 2, 8, 0, 1).getTime(), afterSpringChange),
    ).toBe('昨天')
  })

  it('includes the preceding six calendar days in the week and groups older records by month', () => {
    expect(historyDateGroup(new Date(2026, 8, 2, 0, 0).getTime(), now)).toBe(
      '近七天',
    )
    expect(historyDateGroup(new Date(2026, 8, 1, 23, 59).getTime(), now)).toBe(
      '2026-09',
    )
    expect(historyDateGroup(new Date(2026, 7, 31).getTime(), now)).toBe(
      '2026-08',
    )
    expect(
      historyDateGroup(new Date(2026, 7, 30).getTime(), new Date(2026, 8, 3)),
    ).toBe('近七天')
  })

  it('groups all older days by year and month, preserving descending order and pagination', () => {
    const conversations = [
      row('last-year', new Date(2025, 8, 8)),
      row('august', new Date(2026, 7, 25)),
      row('last-week', new Date(2026, 8, 1)),
      row('recent', new Date(2026, 8, 4)),
      row('yesterday', new Date(2026, 8, 7, 23, 59)),
      row('today', now),
    ]
    const result = historyList(conversations, '', 5, now)
    expect(
      result.groups.map((group) => ({
        label: group.label,
        ids: group.conversations.map((item) => item.id),
      })),
    ).toEqual([
      { label: '今天', ids: ['today'] },
      { label: '昨天', ids: ['yesterday'] },
      { label: '近七天', ids: ['recent'] },
      { label: '2026-09', ids: ['last-week'] },
      { label: '2026-08', ids: ['august'] },
    ])
    expect(result.hasMore).toBe(true)
    expect(historyList(conversations, '', 6, now).groups.at(-1)?.label).toBe(
      '2025-09',
    )
  })

  it('moves a conversation from today through recent groups and then into its month', () => {
    const conversation = row('end-of-month', new Date(2026, 8, 30, 23, 59))
    expect(
      historyList([conversation], '', 30, new Date(2026, 8, 30, 23, 59))
        .groups[0]?.label,
    ).toBe('今天')
    expect(
      historyList([conversation], '', 30, new Date(2026, 9, 1, 0, 0)).groups[0]
        ?.label,
    ).toBe('昨天')
    expect(
      historyList([conversation], '', 30, new Date(2026, 9, 2)).groups[0]
        ?.label,
    ).toBe('近七天')
    expect(
      historyList([conversation], '', 30, new Date(2026, 9, 7)).groups[0]
        ?.label,
    ).toBe('2026-09')
  })

  it('moves a continued conversation into Today without duplicating its id', () => {
    const before = [
      row('trip', new Date(2026, 8, 7)),
      row('email', new Date(2026, 8, 8, 9)),
    ]
    const after = before.map((item) =>
      item.id === 'trip' ? row('trip', now, 'Make it a three-day trip') : item,
    )
    const result = historyList(after, '', 6, now)
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0]?.conversations.map((item) => item.id)).toEqual([
      'trip',
      'email',
    ])
    expect(result.groups[0]?.conversations[0]?.lastUserMessage).toBe(
      'Make it a three-day trip',
    )
  })

  it('handles untitled, empty and unmatched histories', () => {
    expect(conversationTitle('  ')).toBe('未命名对话')
    expect(historyList([], '', 6, now)).toEqual({
      groups: [],
      total: 0,
      hasMore: false,
    })
    expect(historyList([row('1', now)], 'missing', 6, now).total).toBe(0)
    expect(historyList([row('1', now, '')], '未命名', 6, now).total).toBe(1)
  })

  it('formats recent timestamps without negative ages', () => {
    expect(historyTimestamp(now.getTime() + 1000, now)).toBe('刚刚')
    expect(historyTimestamp(now.getTime() - 60_000, now)).toBe('1 分钟前')
    expect(historyTimestamp(now.getTime() - 120_000, now)).toBe('2 分钟前')
    expect(historyTimestamp(now.getTime() - 3_600_000, now)).toBe('1 小时前')
  })
})
