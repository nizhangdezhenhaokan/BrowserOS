import type { TurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  StateDot,
  type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { BrowserTurnProgressSource } from '../store/browser-turn-progress'
import { AgentExecutionPanel } from './AgentExecutionPanel'
import { BrowserOutlinePanel } from './BrowserOutlinePanel'
import { BrowserTurnDelegationPanel } from './BrowserTurnDelegationPanel'
import { BrowserTurnSummaryPanel } from './BrowserTurnSummaryPanel'
import { turnLabels } from './turn-labels'

const labels: Record<
  TurnStatus | 'loading' | 'unavailable' | 'disconnected' | 'reconnecting',
  [StateDotState, string]
> = {
  ...turnLabels,
  loading: ['ongoing', '查询中'],
  unavailable: ['error', '暂时无法查询'],
  disconnected: ['error', '连接已断开'],
  reconnecting: ['ongoing', '正在重连'],
}

export function BrowserTurnProgress({
  progress,
}: {
  progress: BrowserTurnProgressSource
}) {
  const current = useSyncExternalStore(progress.subscribe, progress.getSnapshot)
  if (current.state === 'hidden') return null
  const outline = current.presentation?.outline
  const extracting = current.presentation?.purpose === 'page_outline'
  const name = extracting ? '页面提纲' : '网页摘要'
  if (current.state === 'available')
    return (
      <div className="browser-turn-progress">
        <button
          type="button"
          title={
            extracting
              ? '查看原提纲任务及审批与结算记录。'
              : '查看原任务进度和待审批委派，结束后可读取摘要。'
          }
          onClick={current.view}
        >
          查看上次{name}
        </button>
      </div>
    )

  const mode = current.state === 'status' ? current.mode : undefined
  const status =
    mode === 'reconnecting'
      ? 'reconnecting'
      : current.state === 'status'
        ? current.status
        : current.state
  // 沿用上游 sessionStatuses 的展示顺序。保留根 Turn 的实际状态。
  const pending = current.state === 'status' && current.waitingForApproval
  const [state, description] = labels[pending ? 'waiting_approval' : status]
  return (
    <div className="browser-turn-progress" data-state={status} data-mode={mode}>
      <span
        role="status"
        aria-atomic="true"
        title={
          mode === 'watching'
            ? `正在自动更新${name}进度`
            : pending
              ? `请核对原${name}委派，处理后刷新进度。`
              : undefined
        }
      >
        <StateDot state={state} />
        {name} · {description}
      </span>
      {mode === 'manual' && <span>仅手动刷新</span>}
      {current.state === 'status' && current.refresh && (
        <button
          type="button"
          aria-label={`刷新${name}进度`}
          onClick={current.refresh}
        >
          刷新
        </button>
      )}
      {'retry' in current && (
        <button
          type="button"
          aria-label={`重试查询${name}进度`}
          onClick={current.retry}
        >
          重试
        </button>
      )}
      {current.state === 'status' &&
        current.status === 'completed' &&
        outline && (
          <SlotErrorBoundary
            fallback={<span role="alert">提纲暂不可用。</span>}
          >
            <BrowserOutlinePanel watch={outline} />
          </SlotErrorBoundary>
        )}
      {current.state === 'status' &&
        current.status === 'completed' &&
        !extracting &&
        current.readResult && (
          <BrowserTurnSummaryPanel readSummary={current.readResult} />
        )}
      <button
        type="button"
        aria-label={`收起${name}进度`}
        onClick={current.dismiss}
      >
        收起
      </button>
      {current.state === 'status' && current.readExecution && (
        <SlotErrorBoundary
          fallback={<span role="alert">原执行配置暂不可用。</span>}
        >
          <AgentExecutionPanel read={current.readExecution} />
        </SlotErrorBoundary>
      )}
      {current.state === 'status' && current.readDetail && (
        <BrowserTurnDelegationPanel
          read={current.readDetail}
          outline={extracting}
          watch={current.watchDetail}
          canRefreshProgress={!!current.refresh && mode !== 'watching'}
        />
      )}
    </div>
  )
}
