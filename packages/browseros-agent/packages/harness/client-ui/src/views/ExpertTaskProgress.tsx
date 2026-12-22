import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useSyncExternalStore } from 'react'
import type { ExpertTaskProgressSource } from '../store/expert-turn'

/** 正文只交给结果区，进度贡献仅展示状态并允许显式刷新。 */
export function ExpertTaskProgress({
  source,
}: {
  source: Omit<ExpertTaskProgressSource, 'refreshTask'> &
    Partial<Pick<ExpertTaskProgressSource, 'refreshTask'>>
}) {
  const current = useSyncExternalStore(source.subscribe, source.getSnapshot)
  if (!current) return null
  if (current.unavailable)
    return (
      <div className="expert-task-progress" role="status">
        暂时无法读取远端进度，请核对原任务。
      </div>
    )
  const { dot, label, pending, notice, terminal } = current
  return (
    <section
      className="expert-task-progress"
      aria-label="远端专家任务进度"
      data-state={current.state}
      aria-busy={pending}
    >
      <div className="expert-turn-heading">
        <span role="status" aria-atomic="true">
          <StateDot state={dot} />
          远端任务 · {label}
        </span>
        {!terminal && current.canRefresh && source.refreshTask && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void source.refreshTask?.(current)}
          >
            刷新远端任务
          </Button>
        )}
      </div>
      {notice && <small role="status">{notice}</small>}
    </section>
  )
}
