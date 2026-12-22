/** 提取 DeepSeek RiskConfirmation 的受控勾选与确认。MIT 来源见 vendor/deepseek-harness。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import {
  type AdmissionDismissAction,
  AdmissionDismissConfirmation,
  useAdmissionDismissFocus,
} from './AdmissionDismissConfirmation'

/** 只向视图提供展示序号和绑定动作。重读、重连等辅助动作没有移除入口。 */
export type BrowserAdmissionChecks = {
  readonly busy: boolean
  readonly notice: string
  readonly actions: readonly {
    key: string
    purpose?: 'page_outline'
    label: string
    check: () => void
    requestDismiss?: () => void
  }[]
  readonly confirmation?:
    | (AdmissionDismissAction & { purpose?: 'page_outline' })
    | undefined
}

export function BrowserAdmissionActions({
  recovery,
  disabled = false,
}: {
  recovery: BrowserAdmissionChecks
  disabled?: boolean
}) {
  const { actions, confirmation } = recovery
  const busy = disabled || recovery.busy
  const list = useAdmissionDismissFocus(confirmation?.key)
  if (confirmation) {
    const name = confirmation.purpose ? '页面提纲' : '网页摘要'
    return (
      <AdmissionDismissConfirmation
        busy={busy}
        confirmation={{
          ...confirmation,
          title:
            confirmation.key === '0'
              ? `移除本页的${name}记录？`
              : `移除${name} #${confirmation.key} 的待核对记录？`,
        }}
      />
    )
  }
  if (!actions.length) return null
  return (
    <div ref={list} className="browser-admission-actions">
      {actions.map(({ key, label, purpose, check, requestDismiss }) => (
        <div className="browser-admission-row" key={key}>
          <Button variant="outline" size="sm" disabled={busy} onClick={check}>
            {label}
          </Button>
          {requestDismiss && (
            <Button
              variant="ghost"
              size="sm"
              data-dismiss-order={key}
              disabled={busy}
              aria-label={
                actions.length > 1
                  ? `移除${purpose ? '页面提纲' : '网页摘要'} #${key} 的待核对记录`
                  : undefined
              }
              onClick={requestDismiss}
            >
              移除待核对记录
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}
