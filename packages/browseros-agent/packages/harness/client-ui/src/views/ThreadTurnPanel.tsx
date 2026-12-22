import {
  matchesThreadTurn,
  type ThreadTurnView,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { formatRunDuration } from '@deepseek-ai/dsh-client-ui-conversation/message-chrome'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { type ReactElement, useId, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { ThreadTurns } from '../store/thread-turn'
import type { ThreadTurnDelegation } from '../store/thread-turn-delegation'
import type {
  InstalledHistory,
  ThreadSummaryReader,
} from '../store/thread-turn-summary'
import type { ThreadWorkspace } from '../store/thread-workspace'
import { AgentExecutionPanel } from './AgentExecutionPanel'
import { BrowserOutlinePanel } from './BrowserOutlinePanel'
import { BrowserTurnApprovalPanel } from './BrowserTurnApprovalPanel'
import { BrowserTurnDelegationPanel } from './BrowserTurnDelegationPanel'
import { BrowserTurnSummaryPanel } from './BrowserTurnSummaryPanel'
import { DiagnosticsPanel } from './DiagnosticsPanel'
import { ThreadExpertTaskPanel } from './ThreadExpertTaskPanel'
import { TurnInterruptPanel } from './TurnInterruptPanel'
import { turnLabels } from './turn-labels'
import { WorkspaceReadPreviewPanel } from './WorkspaceReadPreviewPanel'

const time = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})
function timestamp(value: number) {
  return Number.isFinite(new Date(value).getTime())
    ? time.format(value)
    : '时间未知'
}
const descriptions: Partial<Record<TurnStatus, string>> = {
  completed: '执行已完成',
  waiting_remote: '等待远端',
  interrupted: '异常中断',
}
const problems = {
  changed: '会话身份已变化',
  denied: '无执行状态读取权限',
  unsupported: '服务不支持执行状态',
  stale: '原执行不可用',
  invalid: '原执行核对失败',
  retry: '暂时无法核对',
}

function elapsed(ms: number) {
  // 本地执行常短于一秒。长任务沿用上游整秒与分钟的格式。
  if (ms < 1000) return `${ms} 毫秒`
  return formatRunDuration(ms, (key, params) =>
    key === 'duration.minutes'
      ? `${params?.minutes}分${params?.seconds}秒`
      : `${params?.seconds}秒`,
  )
}

function Timing({ value }: { value: ThreadTurnView }) {
  const { createdAt, startedAt, completedAt } = value
  // TurnTailNodeView 只以有起止依据的区间计算时长，不用重挂时钟补足缺失时间。
  const ms =
    startedAt === null || completedAt === null
      ? null
      : Math.max(0, completedAt - startedAt)
  return (
    <>
      <span>接纳于 {timestamp(createdAt)}</span>
      {startedAt !== null && <span>开始于 {timestamp(startedAt)}</span>}
      {completedAt !== null && <span>结束于 {timestamp(completedAt)}</span>}
      {ms !== null && <span>执行时长 {elapsed(ms)}</span>}
      <span>
        接纳序号 {value.acceptedSeq} · 当前核验水位 {value.throughSeq}
      </span>
      {value.status === 'completed' && (
        <span>本地执行已完成。摘要正文和远端任务状态由各自的回执确认。</span>
      )}
    </>
  )
}

type Props = {
  source: ThreadTurns
  threadId: string
  history?: InstalledHistory | undefined
}
type RowProps = Props & {
  turnId: string
  throughSeq: number
  label?: string
}

/** 执行状态局部降级，公开正文保留自己的错误边界。 */
export function ThreadTurnRow(props: RowProps) {
  return (
    <SlotErrorBoundary
      key={props.turnId}
      fallback={<p role="alert">暂时无法显示执行状态。</p>}
    >
      <TurnRow {...props} />
    </SlotErrorBoundary>
  )
}

function Delegation({
  detail,
  source,
  turnId,
  expanded,
  summary,
  summaryOpen,
  history,
}: {
  detail: ThreadTurnDelegation
  source: ThreadTurns
  turnId: string
  expanded: boolean
  summary?: ThreadSummaryReader | undefined
  summaryOpen: boolean
  history?: InstalledHistory | undefined
}) {
  const available = useSyncExternalStore(detail.subscribe, detail.getSnapshot)
  if (!available) return null
  return (
    <>
      <SlotErrorBoundary
        fallback={<span role="alert">委派状态暂不可用。</span>}
      >
        <BrowserTurnDelegationPanel
          read={detail.read}
          outline={detail.outline !== undefined}
          watch={
            summary && detail.outline !== undefined ? undefined : detail.watch
          }
          expanded={expanded}
          onExpanded={(value) => source.showDelegation(turnId, value)}
          canRefreshProgress={false}
        />
      </SlotErrorBoundary>
      {summary && detail.outline !== undefined ? (
        detail.outline ? (
          <SlotErrorBoundary
            fallback={<span role="alert">提纲暂不可用。</span>}
          >
            <BrowserOutlinePanel
              watch={detail.outline}
              expanded={summaryOpen}
              onExpanded={(v) => source.showSummary(turnId, v)}
            />
          </SlotErrorBoundary>
        ) : (
          <span>当前连接无法观察提纲读取授权。</span>
        )
      ) : (
        summary && (
          <SlotErrorBoundary
            fallback={<span role="alert">摘要暂不可用。</span>}
          >
            <BrowserTurnSummaryPanel
              readSummary={summary}
              history={history}
              expanded={summaryOpen}
              onExpanded={(v) => source.showSummary(turnId, v)}
            />
          </SlotErrorBoundary>
        )
      )}
    </>
  )
}

function WorkspacePreview({
  workspace,
  source,
  turnId,
  expanded,
}: {
  workspace: ThreadWorkspace
  source: ThreadTurns
  turnId: string
  expanded: boolean
}) {
  const available = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
  )
  if (!available) return null
  return (
    <WorkspaceReadPreviewPanel
      readPreview={workspace.read}
      expanded={expanded}
      onExpanded={(open) => source.showPreview(turnId, open)}
    />
  )
}
function inspectionTarget(value: ThreadTurnView, history?: InstalledHistory) {
  const { threadId, turnId, acceptedSeq } = value
  return {
    threadId,
    execution: { turnId, acceptedSeq },
    ...(history &&
      history.throughSeq >= acceptedSeq && { throughSeq: history.throughSeq }),
  }
}

function readLabel(loading?: boolean) {
  return loading ? '正在核对' : '查看状态'
}
function TurnRow({
  source,
  threadId,
  turnId,
  throughSeq,
  label = '本轮执行',
  history,
}: RowProps) {
  const targetLabelId = useId()
  const {
    threadId: current,
    inspection,
    entries,
    references,
    execution,
    interrupt,
    approval,
    delegation,
    summary,
    workspace,
    expert,
  } = useSyncExternalStore(source.subscribe, source.getSnapshot)
  if (current !== threadId) return null
  const entry = entries.get(turnId)
  const open = references.open?.turnId === turnId
  // 同一 ID 还可能出现在更早的固定页上。只复用在该页水位内已接纳的执行。
  const loading = entry?.loading
  const bound =
    entry?.value &&
    matchesThreadTurn({ threadId, turnId, throughSeq }, entry.value)
  const value = bound ? entry?.value : undefined
  const issue = entry?.value && !bound && !loading ? 'invalid' : entry?.issue
  const status = value?.status
  const text = status
    ? (descriptions[status] ?? turnLabels[status][1])
    : issue
      ? problems[issue]
      : readLabel(loading)
  return (
    <div
      className="thread-turn"
      data-turn-id={turnId}
      data-turn-state={status ?? issue}
      aria-busy={!!loading}
    >
      <DisclosureRow
        title={`${label} · ${text}`}
        titleClassName="thread-turn-title"
        icon={
          status ? (
            <StateDot state={turnLabels[status][0]} />
          ) : entry ? (
            <StateDot state={issue ? 'error' : 'ongoing'} />
          ) : (
            <span aria-hidden="true">›</span>
          )
        }
        open={open}
        expandable
        expandOnRowClick
        onToggle={() => source.toggle({ turnId, throughSeq })}
      >
        <div className="thread-turn-info" aria-live="polite">
          <span id={targetLabelId}>
            执行 ID <bdi>{turnId}</bdi>
          </span>
          {entry?.confirming && <span>已收到取消回复，正在核对原执行…</span>}
          {value && <Timing value={value} />}
          {open && value && approval && (
            <BrowserTurnApprovalPanel
              approval={approval}
              targetLabelId={targetLabelId}
            />
          )}
          {open && value && interrupt && (
            <TurnInterruptPanel
              kind={workspace ? 'workspace' : 'browser'}
              interrupt={interrupt}
              targetLabelId={targetLabelId}
            />
          )}
          {open && value && (
            <DiagnosticsPanel
              reader={inspection}
              target={inspectionTarget(value, history)}
            />
          )}
          {open && value && execution && (
            <SlotErrorBoundary
              fallback={<span role="alert">原执行配置暂不可用。</span>}
            >
              <AgentExecutionPanel
                read={execution}
                expanded={!!references.open?.executionOpen}
                onExpanded={(expanded) =>
                  source.showExecution(turnId, expanded)
                }
              />
            </SlotErrorBoundary>
          )}
          {open && value && expert && (
            <SlotErrorBoundary
              fallback={<span role="alert">专家任务暂不可用。</span>}
            >
              <ThreadExpertTaskPanel source={expert} />
            </SlotErrorBoundary>
          )}
          {open && status === 'completed' && workspace && (
            <SlotErrorBoundary
              fallback={<span role="alert">工作区结果暂不可用。</span>}
            >
              <WorkspacePreview
                workspace={workspace}
                source={source}
                turnId={turnId}
                expanded={!!references.open?.previewOpen}
              />
            </SlotErrorBoundary>
          )}
          {open && value && delegation && (
            <SlotErrorBoundary
              fallback={<span role="alert">委派详情暂时无法显示。</span>}
            >
              <Delegation
                detail={delegation}
                source={source}
                turnId={turnId}
                expanded={!!references.open?.delegationOpen}
                summary={status === 'completed' ? summary : undefined}
                history={history}
                summaryOpen={!!references.open?.summaryOpen}
              />
            </SlotErrorBoundary>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={!!loading}
            onClick={() => source.refresh(turnId)}
          >
            {loading ? '正在核对…' : '刷新执行状态'}
          </Button>
        </div>
      </DisclosureRow>
    </div>
  )
}

/** 历史中已经有对应条目时在该轮末项展示一次。未翻到该页时也能恢复原定位。 */
export function ThreadTurnPanel({
  source,
  threadId,
  inline,
  history,
  snapshotSeq,
}: Props & { inline?: ReadonlyMap<string, string>; snapshotSeq?: number }) {
  const {
    references: { last, prior, open },
    threadId: activeThread,
    inspection,
    locating,
    entries,
  } = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const rows = new Map<string, ReactElement>()
  for (const [ref, label] of [
    [last, '最近执行'],
    [prior, '上一轮'],
    [open, '所选执行'],
  ] as const) {
    if (!ref || inline?.has(ref.turnId) || rows.has(ref.turnId)) continue
    rows.set(
      ref.turnId,
      <ThreadTurnRow
        key={ref.turnId}
        source={source}
        threadId={threadId}
        {...ref}
        history={history}
        label={label}
      />,
    )
  }
  const earlier = open && entries.get(open.turnId)?.value?.acceptedSeq
  async function locate(button: HTMLButtonElement, older: boolean) {
    const id = await source.locate(older, history?.throughSeq)
    if (
      !history ||
      !id ||
      !button.isConnected ||
      source.getSnapshot().references.open?.turnId !== id
    )
      return
    // 只有用户显式定位时才滚动到原行。刷新、恢复和水位提示均保留阅读位置。
    const area = button.closest('.history-messages')
    const row = Array.from(
      area?.querySelectorAll<HTMLElement>('.thread-turn') ?? [],
    ).find((node) => node.dataset.turnId === id)
    row
      ?.querySelector<HTMLElement>('[data-disclosure-row]')
      ?.focus({ preventScroll: true })
    row?.scrollIntoView?.({ block: 'nearest' })
  }
  return rows.size || locating ? (
    <div className="thread-turns">
      {inspection &&
        activeThread === threadId &&
        snapshotSeq !== undefined &&
        snapshotSeq > 0 && (
          <DiagnosticsPanel
            reader={inspection}
            target={{ threadId, throughSeq: snapshotSeq }}
          />
        )}
      {[...rows.values()]}
      {locating && (
        <div className="thread-turn-locate">
          <Button
            size="sm"
            variant="outline"
            disabled={locating === 'loading'}
            onClick={(event) => void locate(event.currentTarget, false)}
          >
            {history ? '定位快照内执行' : '定位最近执行'}
          </Button>
          {earlier && earlier > 1 && (
            <Button
              size="sm"
              variant="outline"
              disabled={locating === 'loading'}
              onClick={(event) => void locate(event.currentTarget, true)}
            >
              查找更早执行
            </Button>
          )}
          {locating !== 'ready' && (
            <span role="status">
              {
                {
                  loading: '正在核对原接纳…',
                  empty: '此范围暂无可见执行。',
                  unsupported: '当前服务不支持定位，可从历史记录选择执行。',
                  unavailable: '暂时无法定位，请重试。',
                }[locating]
              }
            </span>
          )}
        </div>
      )}
    </div>
  ) : null
}
