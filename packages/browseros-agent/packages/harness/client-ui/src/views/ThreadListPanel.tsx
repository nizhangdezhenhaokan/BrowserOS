import { CHAT_TURN_AGENT } from '@browseros/harness-protocol/app/chat-turn'
import { EXPERT_TURN_AGENT } from '@browseros/harness-protocol/app/expert-turn'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/input'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ThreadHistoryReader } from '../store/thread-history'
import type { ThreadDirectory } from '../store/thread-list'
import { restorePosition, scrollPosition } from './history-scroll'
import { ThreadHistoryPanel } from './ThreadHistoryPanel'
import { ThreadTurnPanel } from './ThreadTurnPanel'

const creationFailure = {
  denied: '当前身份没有新建普通对话的权限。',
  unsupported: '当前服务未启用原生文本对话。',
  unknown: '新建结果未确认。请先刷新目录核对，尚未发送消息。',
  conflict: '会话状态已变化，请刷新目录。',
}
const problem = {
  changed: '会话身份已变化，原列表已清除。请刷新。',
  denied: '当前窗口没有读取原生会话的权限。',
  unsupported: '当前服务不支持原生会话目录。',
  invalid: '会话信息不匹配，原列表已清除。请刷新。',
  stale: '原会话已不可用，请刷新列表。',
  load: '暂时无法读取原生会话，请刷新。',
  more: '未能加载下一页。可以重试或刷新列表。',
  select: '暂时无法核对会话，请重新选择。',
  sync: '暂时无法核对最新目录，已保留原列表。请刷新重试。',
  offline: '目录连接不可用，自动更新已暂停。请刷新重连。',
}

function agent(row: Thread) {
  switch (row.agentDefinitionId) {
    case 'native-workspace-read':
      return '工作区读取'
    case CHAT_TURN_AGENT:
      return '普通对话'
    case EXPERT_TURN_AGENT:
      return '专家任务'
    case 'orchestrator':
      return '主智能体'
    default:
      return row.agentDefinitionId
  }
}

const title = (row: Thread) =>
  row.title.trim() || `${agent(row)} · ${row.threadId.slice(-8)}`

const time = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function updated(value: number) {
  return Number.isFinite(new Date(value).getTime())
    ? time.format(value)
    : '时间未知'
}

function Details({ snapshot }: { snapshot: ThreadSnapshot }) {
  const { thread, activeTurnId, throughSeq } = snapshot
  return (
    <section
      className="thread-details"
      tabIndex={-1}
      aria-label="已选原生会话"
      aria-live="polite"
    >
      <strong title={title(thread)}>
        <bdi>{title(thread)}</bdi>
      </strong>
      <span>
        {activeTurnId !== null ? (
          <>
            <StateDot state="ongoing" /> 有活动任务
          </>
        ) : (
          '暂无活动任务'
        )}
        {' · '}
        {thread.archived ? '已归档' : '未归档'} · 快照版本 {throughSeq}
      </span>
      <small>
        <bdi>{agent(thread)}</bdi> · {thread.driver} ·{' '}
        {updated(thread.updatedAt)}
      </small>
      <small>
        会话 ID <bdi>{thread.threadId}</bdi>
      </small>
    </section>
  )
}

type DirectoryView = ReturnType<ThreadDirectory['getSnapshot']>
function DirectoryStatus({
  source,
  state,
  update,
}: {
  source: ThreadDirectory
  state: DirectoryView
  update: () => void
}) {
  const { phase, issue, pending, mode, updated, reconnecting } = state
  if (reconnecting || phase === 'loading' || pending) {
    return (
      <div role="status">
        <StateDot state="ongoing" />{' '}
        {reconnecting
          ? '连接已断开，正在重新核对…'
          : pending
            ? '正在核对原会话…'
            : '正在读取会话目录…'}
      </div>
    )
  }
  if (issue && issue !== 'more')
    return (
      <p role="alert">
        <StateDot state="error" /> {problem[issue]}
      </p>
    )
  if (!source.observable) return null
  return (
    <div className="thread-directory-status" aria-live="polite">
      <small>
        {updated
          ? '会话列表有更新'
          : mode === 'watching'
            ? '自动更新'
            : '手动刷新'}
      </small>
      {updated && (
        <Button
          size="sm"
          variant="outline"
          disabled={phase !== 'ready'}
          onClick={update}
        >
          查看更新
        </Button>
      )}
    </div>
  )
}

function DirectoryPaging({
  source,
  state,
  empty,
  needle,
}: {
  source: ThreadDirectory
  state: DirectoryView
  empty: boolean
  needle: string
}) {
  const { phase, issue, archived, hasMore } = state
  return (
    <>
      {!issue && phase === 'ready' && empty && (
        <p>
          {needle
            ? '已加载的标题中没有匹配项'
            : hasMore
              ? '本页没有可见会话'
              : archived
                ? '暂无归档会话'
                : '暂无原生会话'}
        </p>
      )}
      {issue === 'more' && (
        <p role="alert">
          <StateDot state="error" /> {problem.more}
        </p>
      )}
      {hasMore && !state.updated && issue !== 'sync' && issue !== 'offline' && (
        <Button
          size="sm"
          variant="outline"
          disabled={phase !== 'ready'}
          onClick={() => source.more()}
        >
          {phase === 'more'
            ? '正在加载…'
            : issue === 'more'
              ? '重试下一页'
              : '加载更多'}
        </Button>
      )}
    </>
  )
}

export function ThreadListPanel({
  source,
  history,
}: {
  source: ThreadDirectory
  history?: ThreadHistoryReader
}) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const { archived, items, selected, issue, phase, pending } = state
  const [query, setQuery] = useState('')
  const directory = useRef<HTMLElement>(null)
  const anchor = useRef<ReturnType<typeof scrollPosition>>(null)
  const selectedId = selected?.thread.threadId
  useLayoutEffect(() => {
    const panel = directory.current
    if (!panel || state.history || phase !== 'ready') return
    if (anchor.current && items.length) restorePosition(panel, anchor.current)
    anchor.current = null
    source.follow((panel.scrollTop ?? 0) <= 25)
  }, [items, phase, source, state.history])
  const [focus, setFocus] = useState<'history' | 'directory' | null>(null)
  useLayoutEffect(() => {
    if (focus === 'directory' && phase === 'ready') {
      directory.current
        ?.querySelector<HTMLButtonElement>('.history-open')
        ?.focus({ preventScroll: true })
      setFocus(null)
    }
  }, [focus, phase])
  useLayoutEffect(() => {
    const panel = directory.current
    if (
      !panel ||
      !issue ||
      issue === 'more' ||
      issue === 'sync' ||
      issue === 'offline'
    )
      return
    if (issue !== 'select') setQuery('')
    panel.scrollTop = 0
  }, [issue])
  useLayoutEffect(() => {
    const panel = directory.current
    if (!panel || !selectedId) return
    // 从长列表末尾选中时，把快照带回可视区域。重挂、自动恢复不抢焦点。
    panel.scrollTop = 0
    const details = panel.querySelector<HTMLElement>('.thread-details')
    if (
      !details ||
      panel.querySelector('li button[aria-pressed="true"]') !==
        document.activeElement
    )
      return
    details.focus({ preventScroll: true })
    // 窄屏长 ID 会把执行状态挤出首屏。只在用户主动选择后滚动，保留置顶提示下的标题。
    if (panel.clientHeight > 0) {
      const box = panel.getBoundingClientRect()
      const bottom = (
        panel.querySelector('.history-open') ?? details
      ).getBoundingClientRect().bottom
      const sticky =
        panel.querySelector('.thread-directory-status')?.clientHeight ?? 0
      const limit = details.getBoundingClientRect().top - box.top - sticky - 8
      panel.scrollTop = Math.max(0, Math.min(limit, bottom - box.bottom + 8))
    }
  }, [selectedId])
  if (history && state.history) {
    return (
      <ThreadHistoryPanel
        directory={source}
        reader={history}
        target={state.history}
        focusBack={focus === 'history'}
        onBack={() => {
          setFocus('directory')
          source.closeHistory()
        }}
      />
    )
  }
  const needle = query.trim().toLowerCase()
  const rows = needle
    ? items.filter((row) =>
        title(
          row.threadId === selected?.thread.threadId ? selected.thread : row,
        )
          .toLowerCase()
          .includes(needle),
      )
    : items
  return (
    <section
      ref={directory}
      className="thread-directory"
      aria-label="原生会话目录"
      aria-busy={phase !== 'ready'}
      onScroll={(event) => {
        const el = event.currentTarget
        source.follow(el.scrollTop <= 25)
        if (anchor.current) anchor.current = scrollPosition(el, el)
      }}
    >
      <div className="thread-toolbar">
        {([false, true] as const).map((value) => (
          <Pill
            key={String(value)}
            active={archived === value}
            aria-pressed={archived === value}
            onClick={() => {
              if (archived === value) return
              setQuery('')
              source.archive(value)
            }}
          >
            {value ? '已归档' : '最近'}
          </Pill>
        ))}
        {history && !archived && source.canCreateChat() && (
          <Button
            size="sm"
            variant="primary"
            disabled={phase !== 'ready' || !!issue}
            onClick={() => {
              setQuery('')
              setFocus('history')
              source.createChat()
            }}
          >
            {phase === 'creating' ? '新建中…' : '新建原生对话'}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          aria-label="刷新原生会话"
          disabled={phase !== 'ready'}
          onClick={() => source.refresh()}
        >
          刷新
        </Button>
      </div>
      {state.chatIssue && (
        <p role="alert">{creationFailure[state.chatIssue]}</p>
      )}
      <Input
        type="search"
        aria-label="筛选已加载的会话标题"
        placeholder="筛选已加载的标题"
        value={query}
        onInput={(event) => setQuery(event.currentTarget.value)}
      />
      <DirectoryStatus
        source={source}
        state={state}
        update={() => {
          const el = directory.current
          if (el) anchor.current = scrollPosition(el, el)
          source.update()
        }}
      />
      {selected && <Details snapshot={selected} />}
      {selected && (
        <ThreadTurnPanel
          source={source.turns}
          threadId={selected.thread.threadId}
          snapshotSeq={selected.throughSeq}
        />
      )}

      {history &&
        selected &&
        selected.throughSeq > 0 &&
        issue !== 'offline' && (
          <Button
            className="history-open"
            size="sm"
            disabled={phase !== 'ready'}
            onClick={() => {
              const el = directory.current
              if (el) anchor.current = scrollPosition(el, el)
              setFocus('history')
              source.openHistory()
            }}
          >
            {selected.thread.agentDefinitionId === CHAT_TURN_AGENT && !archived
              ? '打开普通对话'
              : '查看历史对话'}
          </Button>
        )}
      <ul aria-label="原生会话列表">
        {rows.map((row) => {
          const current = row.threadId === selected?.thread.threadId
          const item = current && selected ? selected.thread : row
          return (
            <li key={row.threadId} data-chat-anchor-key={row.threadId}>
              <button
                type="button"
                title={title(item)}
                aria-pressed={current}
                aria-disabled={
                  pending === row.threadId ||
                  state.reconnecting ||
                  issue === 'offline'
                }
                onClick={() => source.choose(row)}
              >
                <bdi>{title(item)}</bdi>
                <small>
                  <bdi>{agent(item)}</bdi> · {updated(item.updatedAt)}
                </small>
              </button>
            </li>
          )
        })}
      </ul>
      <DirectoryPaging
        source={source}
        state={state}
        empty={!rows.length}
        needle={needle}
      />
    </section>
  )
}
