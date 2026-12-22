/** 提取 DeepSeek ApprovalPanel 的按请求重挂、独立滚动区和一次性答复。MIT 来源见 vendor/deepseek-harness。 */

import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { BrowserApprovalSource } from '../store/browser-turn-approval'
import { ApprovalFlow } from './ApprovalFlow'

export function BrowserTurnApprovalPanel({
  approval,
  targetLabelId,
}: {
  targetLabelId?: string
  approval: BrowserApprovalSource
}) {
  const { prompt, checks, busy, notice } = useSyncExternalStore(
    approval.subscribe,
    approval.getSnapshot,
  )
  if (!prompt && !checks.length && !notice) return null
  const label = prompt?.purpose ? '页面提纲' : '网页摘要'
  return (
    <section
      className="browser-turn-approval"
      aria-label={`${label}审批`}
      aria-busy={busy}
    >
      {prompt && (
        <SlotErrorBoundary
          key={prompt.key}
          fallback={<div role="alert">无法显示审批，请在原设置页处理。</div>}
        >
          <ApprovalFlow
            label={`${label}审批详情`}
            prompt={prompt}
            {...(targetLabelId && { targetLabelId })}
            busy={busy}
            answer={(decision) => approval.answer(prompt, decision)}
          />
        </SlotErrorBoundary>
      )}
      {notice && !checks.some((item) => item.key === notice.key) && (
        <div className="browser-approval-notice">
          <div role="status" aria-atomic="true">
            {notice.text}
            {!targetLabelId && <small>原任务　{notice.turnId}</small>}
          </div>
          {!busy && (
            <Button
              size="sm"
              onClick={approval.dismissNotice}
              aria-label="关闭审批提示"
            >
              关闭
            </Button>
          )}
        </div>
      )}
      {checks.length > 0 && (
        <ul className="browser-approval-checks">
          {checks.map((item) => (
            <li key={item.key}>
              <div role="status" aria-atomic="true">
                {notice?.key === item.key ? notice.text : '审批待核对'}
                {!targetLabelId && <small>原任务　{item.turnId}</small>}
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-describedby={targetLabelId}
                onClick={() => approval.verify(item)}
              >
                核对审批回执
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
