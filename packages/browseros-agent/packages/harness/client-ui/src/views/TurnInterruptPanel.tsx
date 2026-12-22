/** 提取 DeepSeek InputBar 的独立停止键和鼠标焦点保持。MIT 来源见 vendor/deepseek-harness。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useId, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { TurnInterruptSource } from '../store/turn-interrupt'

type Props = {
  interrupt: TurnInterruptSource
  kind: 'browser' | 'workspace'
  /** 单项详情可引用同一行已经显示的完整执行 ID。 */
  targetLabelId?: string
}

export function TurnInterruptPanel(props: Props) {
  return (
    <SlotErrorBoundary
      fallback={
        <div role="alert">
          {props.kind === 'workspace'
            ? '无法显示读取控制，请在原设置页处理。'
            : '无法显示网页摘要控制，请重新打开侧栏。'}
        </div>
      }
    >
      <InterruptControls {...props} />
    </SlotErrorBoundary>
  )
}

function InterruptControls({ interrupt, kind, targetLabelId }: Props) {
  const describe = (statusId: string) =>
    targetLabelId ? `${statusId} ${targetLabelId}` : statusId
  const browser = kind === 'browser'
  const id = useId()
  const { action, checks, busy, notice } = useSyncExternalStore(
    interrupt.subscribe,
    interrupt.getSnapshot,
  )
  if (!action && !checks.length && !notice) return null
  const outline = browser && !!(action ?? checks[0] ?? notice)?.purpose
  const label = outline ? '页面提纲' : browser ? '网页摘要' : '工作区读取'
  const cancel = outline
    ? '取消本次提纲提取'
    : browser
      ? '取消本次摘要'
      : '取消本次读取'
  return (
    <section
      className={
        browser
          ? 'turn-interrupt browser-turn-interrupt'
          : 'turn-interrupt workspace-task-interrupt'
      }
      aria-label={`${label}控制`}
      aria-busy={busy}
    >
      {notice &&
        notice.key !== action?.key &&
        !checks.some((item) => item.key === notice.key) && (
          <div role="status" aria-atomic="true">
            {notice.text}
            {!targetLabelId && <small>原任务　{notice.turnId}</small>}
          </div>
        )}
      {action && (
        <div className="turn-interrupt-row" key={action.key}>
          <div role="status" id={id} aria-atomic="true">
            {notice?.key === action.key
              ? notice.text
              : action.checkedAttemptId
                ? '原任务仍在运行'
                : label}
            {!targetLabelId && <small>原任务　{action.turnId}</small>}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-describedby={describe(id)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => interrupt.interrupt(action)}
            icon={
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                <rect
                  x="3"
                  y="3"
                  width="10"
                  height="10"
                  rx="3"
                  fill="currentColor"
                />
              </svg>
            }
          >
            {action.checkedAttemptId ? `再次${cancel}` : cancel}
          </Button>
        </div>
      )}
      {checks.map((item) => (
        <div className="turn-interrupt-row" key={item.attemptId}>
          <div role="status" id={`${id}-${item.attemptId}`} aria-atomic="true">
            {notice?.key === item.key ? notice.text : '取消结果未确认'}
            {!targetLabelId && <small>原任务　{item.turnId}</small>}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-describedby={describe(`${id}-${item.attemptId}`)}
            onClick={() => interrupt.verify(item)}
          >
            核对原任务状态
          </Button>
        </div>
      ))}
    </section>
  )
}
