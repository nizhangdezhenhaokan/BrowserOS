import type { TurnStatus } from '@browseros/harness-protocol/app/turn'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useMemo } from 'react'
import { createBrowserTurnDelegation } from '../store/browser-turn-delegation'
import type { BrowserDelegation } from '../store/browser-turn-progress'
import type { ReadTaskResult, WatchTaskDetail } from '../store/task-progress'
import { approval, type Label, tool } from './invocation-labels'
import { useTaskDetail } from './useTaskDetail'

const task: Record<TurnStatus, Label> = {
  created: ['ongoing', '已接纳'],
  running: ['ongoing', '运行中'],
  waiting_approval: ['warning', '等待审批'],
  waiting_remote: ['ongoing', '等待响应'],
  cancelling: ['ongoing', '正在取消'],
  completed: ['done', '已完成'],
  failed: ['error', '失败'],
  cancelled: ['warning', '已取消'],
  interrupted: ['warning', '已中断'],
}

function Fact({ name, label }: { name: string; label: Label | null }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>
        {label && <StateDot state={label[0]} />}
        {label?.[1] ?? '暂无记录'}
      </dd>
    </>
  )
}

function Details({ delegation }: { delegation: BrowserDelegation }) {
  if (!delegation) return <MessageText text="暂未查到可核对的 Browser 委派。" />
  const { child } = delegation
  return (
    <>
      <dl>
        <Fact name="原审批" label={approval[delegation.approval]} />
        <Fact name="委派调用" label={tool[delegation.status]} />
        <Fact name="Browser 子任务" label={child ? task[child.status] : null} />
        <Fact
          name="原生 AX 快照"
          label={child?.axStatus ? tool[child.axStatus] : null}
        />
      </dl>
      {child && (
        <MessageText
          text={
            child.settled
              ? '根任务已记录子任务结果。'
              : '根任务尚未记录子任务结果。'
          }
        />
      )}
    </>
  )
}

/** 提取 ToolRow 的整行展开、键盘和状态展示。刷新位于展开区，独立于行开关。 */
export function BrowserTurnDelegationPanel({
  read,
  watch,
  canRefreshProgress,
  outline = false,
  expanded,
  onExpanded,
}: {
  read: ReadTaskResult<BrowserDelegation>
  watch: WatchTaskDetail<BrowserDelegation> | undefined
  canRefreshProgress: boolean
  outline?: boolean
  expanded?: boolean
  onExpanded?: (value: boolean) => void
}) {
  const source = useMemo(
    () => createBrowserTurnDelegation(read, watch),
    [read, watch],
  )
  const view = useTaskDetail(source, expanded)
  const loading = view.state === 'loading' || view.state === 'reconnecting'
  const unavailable = view.state === 'unavailable'
  return (
    <DisclosureRow
      className="browser-turn-delegation"
      icon={<span className="browser-turn-chevron" aria-hidden="true" />}
      title="Browser 委派详情"
      open={view.state !== 'closed'}
      expandable
      expandOnRowClick
      onToggle={() => {
        const opening = source.getSnapshot().state === 'closed'
        source.toggle()
        onExpanded?.(opening)
      }}
    >
      <section
        aria-label={outline ? '页面提纲委派详情' : '网页摘要委派详情'}
        aria-busy={loading}
        aria-live="polite"
      >
        <div>
          {view.state === 'loading' && <MessageText text="正在核对委派记录…" />}
          {view.state === 'reconnecting' && (
            <MessageText text="连接已断开，正在重新核对原委派…" />
          )}
          {unavailable && <MessageText text="暂时无法核对原任务的委派记录。" />}
          {view.state === 'ready' && (
            <>
              {view.mode === 'watching' && <MessageText text="正在自动更新" />}
              {view.mode === 'manual' && (
                <MessageText text="当前仅支持手动刷新" />
              )}
              <Details delegation={view.detail} />
              {watch && view.mode === 'ended' && canRefreshProgress && (
                <MessageText
                  text={
                    outline
                      ? '点击上方「刷新」核对提纲进度。'
                      : '点击上方「刷新」核对网页摘要进度。'
                  }
                />
              )}
            </>
          )}
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={source.refresh}
          aria-label={unavailable ? '重试查询网页委派详情' : '刷新网页委派详情'}
        >
          {unavailable ? '重试' : '刷新'}
        </Button>
      </section>
    </DisclosureRow>
  )
}
