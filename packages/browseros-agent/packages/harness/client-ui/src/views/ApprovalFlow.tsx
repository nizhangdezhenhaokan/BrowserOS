/** 从 DeepSeek ApprovalPanel 提取单次审批。原任务、正文和决定由 Shell 绑定。 */
import type {
  ApprovalDecision,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { type ReactNode, useId } from 'react'
export function ApprovalFlow({
  prompt,
  busy,
  answer,
  label,
  turnLabel = '原任务',
  targetLabelId,
  children,
}: {
  label: string
  turnLabel?: string
  targetLabelId?: string
  children?: ReactNode
  prompt: Pick<
    PendingApproval,
    | 'reason'
    | 'argumentsSummary'
    | 'resourceScopeSummary'
    | 'expiresAt'
    | 'turnId'
  >
  busy: boolean
  answer: (decision: ApprovalDecision) => void
}) {
  const details = useId()
  const describedBy = targetLabelId ? `${details} ${targetLabelId}` : details
  return (
    <div className="browser-approval-flow">
      <section
        className="browser-approval-details"
        id={details}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 详情内无其他焦点，需允许键盘滚动至完整资源范围。
        tabIndex={0}
        aria-label={label}
      >
        <strong>{prompt.reason}</strong>
        {prompt.argumentsSummary && <div>操作　{prompt.argumentsSummary}</div>}
        <div>资源范围　{prompt.resourceScopeSummary}</div>
        {children}
        <div>有效期至　{new Date(prompt.expiresAt).toLocaleString()}</div>
        {!targetLabelId && (
          <small>
            {turnLabel}　{prompt.turnId}
          </small>
        )}
      </section>
      <div className="browser-approval-actions">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-describedby={describedBy}
          onClick={() => answer('reject')}
        >
          拒绝
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          aria-describedby={describedBy}
          onClick={() => answer('approve_once')}
        >
          批准一次
        </Button>
      </div>
    </div>
  )
}
