/** 提取 DeepSeek RiskConfirmation 的受控勾选与确认。MIT 来源见 vendor/deepseek-harness。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useEffect, useId, useRef } from 'react'

export type AdmissionDismissAction = {
  readonly key: string
  readonly acknowledged: boolean
  readonly acknowledge: (value: boolean) => void
  readonly cancel: () => void
  readonly confirm: () => void
}

export type AdmissionDismissPrompt = AdmissionDismissAction & {
  readonly title: string
  readonly detail?: string | undefined
}

/** 只在所属面板内找回原按钮，卸载时不改变 Shell 焦点。 */
export function useAdmissionDismissFocus(selected: string | undefined) {
  const list = useRef<HTMLDivElement>(null)
  const previous = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!selected && previous.current) {
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>(
        '[data-dismiss-order]',
      )
      Array.from(buttons ?? [])
        .find((button) => button.dataset.dismissOrder === previous.current)
        ?.focus()
    }
    previous.current = selected
  }, [selected])
  return list
}

/** 确认内容由原入口提供，不接收完整请求、连接或授予。 */
export function AdmissionDismissConfirmation({
  confirmation,
  busy = false,
}: {
  confirmation: AdmissionDismissPrompt
  busy?: boolean
}) {
  const description = useId()
  const checkbox = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (confirmation.key) checkbox.current?.focus()
  }, [confirmation.key])
  return (
    <fieldset
      className="admission-dismiss-confirmation"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || busy)
          return
        event.preventDefault()
        event.stopPropagation()
        confirmation.cancel()
      }}
    >
      <legend>{confirmation.title}</legend>
      {confirmation.detail && (
        <bdi title={confirmation.detail}>{confirmation.detail}</bdi>
      )}
      <p id={description}>已接纳的任务仍会继续，再次提交可能重复执行。</p>
      <label>
        <input
          ref={checkbox}
          type="checkbox"
          checked={confirmation.acknowledged}
          aria-describedby={description}
          disabled={busy}
          onChange={(event) =>
            confirmation.acknowledge(event.currentTarget.checked)
          }
        />
        我知道移除后无法在此核对原回执
      </label>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={confirmation.cancel}
      >
        取消
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || !confirmation.acknowledged}
        onClick={confirmation.confirm}
      >
        确认移除
      </Button>
    </fieldset>
  )
}
