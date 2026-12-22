import type {
  AgentExpertRegistration,
  AgentExpertSetting,
} from '@browseros/harness-protocol/app/agent'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives/risk-confirmation'
import { useState } from 'react'
import { useExpertDialogFocus } from './useExpertDialogFocus'

interface Copy {
  title:
    | '启用可信插件'
    | '绑定展示'
    | '解除绑定'
    | '停用可信插件'
    | '移除专家注册'
    | '切换专家配置'
    | '取消远端任务'
    | '取消后台任务'
    | '取消工作流'
    | '移除本地待核对记录'
    | '导出诊断'
    | '导出会话日志'
  label: string
  description: string
  acknowledgeLabel: string
  confirmLabel: string
}

export function ExpertRiskConfirmation({
  trigger,
  copy,
  cancel,
  confirm,
}: {
  trigger: HTMLButtonElement
  copy: Omit<Copy, 'label'>
  cancel: () => void
  confirm: () => void
}) {
  const [checked, setChecked] = useState(false)
  useExpertDialogFocus(trigger, copy.title)
  return (
    <RiskConfirmation
      open
      title={copy.title}
      description={copy.description}
      acknowledgeLabel={copy.acknowledgeLabel}
      cancelLabel="取消"
      confirmLabel={copy.confirmLabel}
      acknowledged={checked}
      onAcknowledgedChange={setChecked}
      onCancel={cancel}
      onConfirm={() => {
        if (checked) confirm()
      }}
    />
  )
}

/** 提取 PopupSelectController 的二次确认。弹窗和勾选只对打开时的原注册、配置和启停行有效。 */
export function ExpertRiskButton<R extends AgentExpertRegistration>({
  item,
  registration,
  disabled,
  submit,
  copy,
}: {
  item: AgentExpertSetting
  registration: R
  disabled: boolean
  submit: (item: AgentExpertSetting, registration: R) => void
  copy: Copy
}) {
  const [choice, setChoice] = useState<{
    trigger: HTMLButtonElement
    registration: R
    item: AgentExpertSetting
  }>()
  const close = () => setChoice(undefined)
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-label={`${copy.title} ${item.expertId}`}
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={(event) =>
          setChoice({ trigger: event.currentTarget, registration, item })
        }
      >
        {copy.label}
      </Button>
      {!disabled &&
        choice &&
        choice.item === item &&
        choice.registration === registration && (
          <ExpertRiskConfirmation
            trigger={choice.trigger}
            copy={copy}
            cancel={close}
            confirm={() => {
              close()
              submit(choice.item, choice.registration)
            }}
          />
        )}
    </>
  )
}
