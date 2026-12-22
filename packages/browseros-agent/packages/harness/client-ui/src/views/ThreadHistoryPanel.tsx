import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import {
  createThreadHistory,
  type ThreadHistoryReader,
} from '../store/thread-history'
import type { ThreadDirectory, ThreadHistoryTarget } from '../store/thread-list'
import { ChatSubmitPanel } from './ChatSubmitPanel'
import { restorePosition, scrollPosition } from './history-scroll'
import { ThreadHistoryItem } from './ThreadHistoryItem'
import { ThreadTurnPanel, ThreadTurnRow } from './ThreadTurnPanel'

const followThreshold = 24 + 1 // ChatView 的底部阈值，含像素取整余量。
const problem = {
  denied: '没有读取这段历史对话的权限。',
  unsupported: '当前服务不支持历史对话。',
  changed: '会话身份已变化。',
  invalid: '历史记录与原快照不匹配。',
  stale: '原会话已不可用。',
  load: '暂时无法读取历史对话。',
  more: '未能读取下一页。可重试，或刷新以读取新快照。',
  sync: '未能核对最新历史，已保留原快照。请刷新重试。',
  offline: '历史连接不可用，自动更新已暂停。请刷新重连。',
}

export function ThreadHistoryPanel({
  directory,
  reader,
  target,
  focusBack,
  onBack,
}: {
  directory: ThreadDirectory
  reader: ThreadHistoryReader
  target: ThreadHistoryTarget
  focusBack: boolean
  onBack: () => void
}) {
  const source = useMemo(
    () =>
      createThreadHistory(
        reader,
        target,
        directory.historyUnavailable,
        directory.historyInstalled,
        directory.turns,
      ),
    [directory, reader, target],
  )
  const {
    items,
    issue,
    loading,
    hasMore,
    reconnecting,
    mode,
    position,
    latest: snapshot,
    throughSeq,
  } = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const panel = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const anchor = useRef<ReturnType<typeof scrollPosition>>(null)
  useLayoutEffect(() => {
    if (focusBack)
      panel.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [focusBack])
  const observedTop = useRef(0)
  const installed = useRef(items)
  useLayoutEffect(() => {
    const el = list.current
    if (
      (loading && position !== 'follow') ||
      !el ||
      (installed.current === items && !anchor.current)
    )
      return
    // ChatView 的跟随归属只在读者移动或新内容安装时交接，状态提示不改变滚动位置。
    if (anchor.current) restorePosition(el, anchor.current)
    else if (installed.current !== items) {
      if (position === 'follow') el.scrollTop = el.scrollHeight
      if (position === 'start') el.scrollTop = 0
    }
    anchor.current = null
    installed.current = items
    const { scrollHeight = 0, scrollTop = 0, clientHeight = 0 } = el
    observedTop.current = scrollTop
    source.follow(scrollHeight - scrollTop - clientHeight <= followThreshold)
  }, [loading, items, position, source])
  function rememberPosition() {
    const el = list.current
    if (el) anchor.current = scrollPosition(el, el)
  }
  // 同轮多个公开 Item 只在最后一项给出展开入口，不按列表长度发请求。
  const tails = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of items) if (item.turnId) map.set(item.turnId, item.itemId)
    return map
  }, [items])
  const updated = snapshot.throughSeq > throughSeq
  const refresh = reader.observe ? source.refresh : directory.refreshHistory
  return (
    <section
      ref={panel}
      className="thread-directory thread-history"
      aria-label="原生历史对话"
    >
      <div className="thread-toolbar">
        <Button size="sm" variant="outline" onClick={onBack}>
          返回目录
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-label={
            updated && reader.observe ? '查看更新的历史对话' : '刷新历史对话'
          }
          disabled={loading}
          onClick={refresh}
        >
          {updated && reader.observe ? '查看更新' : '刷新'}
        </Button>
      </div>
      <header>
        <strong title={snapshot.thread.title}>
          <bdi>
            {snapshot.thread.title.trim() ||
              (source.chat ? '普通对话' : '原生会话')}
          </bdi>
        </strong>
        <small aria-live="polite">
          只读快照 {throughSeq}
          {reconnecting
            ? ' · 正在重新连接'
            : mode === 'watching'
              ? ' · 自动更新'
              : mode === 'manual'
                ? ' · 手动刷新'
                : ''}
          {updated &&
            (reader.observe ? ' · 有新记录' : ' · 有更新，刷新后查看')}
        </small>
      </header>
      <div
        ref={list}
        className="history-messages"
        onScroll={() => {
          const el = list.current
          if (!el) return
          const floor = Math.max(0, el.scrollHeight - el.clientHeight)
          const movedByReader =
            Math.abs(el.scrollTop - Math.min(observedTop.current, floor)) > 0.5
          if (movedByReader)
            source.follow(floor - el.scrollTop <= followThreshold)
          observedTop.current = el.scrollTop
          if (anchor.current) rememberPosition()
        }}
        aria-busy={loading}
      >
        <ThreadTurnPanel
          source={directory.turns}
          threadId={snapshot.thread.threadId}
          snapshotSeq={throughSeq}
          inline={tails}
          history={{ items, throughSeq }}
        />
        {items.map((item) => (
          <article
            key={item.itemId}
            tabIndex={-1}
            data-chat-anchor-key={item.createdSeq}
            data-item-kind={item.payload.type}
          >
            <SlotErrorBoundary
              fallback={<p role="alert">此条记录暂时无法展示。</p>}
            >
              <ThreadHistoryItem
                item={item}
                agentDefinitionId={snapshot.thread.agentDefinitionId}
              />
            </SlotErrorBoundary>
            {item.turnId && tails.get(item.turnId) === item.itemId && (
              <ThreadTurnRow
                source={directory.turns}
                threadId={item.threadId}
                turnId={item.turnId}
                throughSeq={throughSeq}
                history={{ items, throughSeq }}
              />
            )}
          </article>
        ))}
        {!loading && !issue && !items.length && (
          <p>{source.chat ? '此对话还没有消息。' : '此快照暂无对话记录。'}</p>
        )}
        {loading && (!items.length || hasMore || reconnecting) && (
          <div role="status">
            <StateDot state="ongoing" />{' '}
            {reconnecting ? '连接已断开，正在核对原快照…' : '正在读取历史对话…'}
          </div>
        )}
        {issue && (
          <p role="alert">
            <StateDot state="error" /> {problem[issue]}
          </p>
        )}
        {((hasMore && issue !== 'offline') || issue === 'load') && (
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => {
              rememberPosition()
              source.more()
            }}
          >
            {issue === 'load'
              ? '重试读取'
              : issue === 'more'
                ? '重试下一页'
                : '加载更多记录'}
          </Button>
        )}
      </div>
      {source.chat && issue !== 'denied' && issue !== 'unsupported' && (
        <SlotErrorBoundary
          fallback={<p role="alert">暂时无法发送原生消息。</p>}
        >
          <ChatSubmitPanel source={source.chat} />
        </SlotErrorBoundary>
      )}
    </section>
  )
}
