import type { PluginEntry } from '@browseros/harness-protocol/app/plugins'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useState } from 'react'
import type { PluginPanelSource } from '../store/plugin-directory'
import { ExpertRiskConfirmation } from './ExpertRiskButton'

export function PluginControls({
  source,
  item,
  locked,
}: {
  source: PluginPanelSource
  item: PluginEntry
  locked: boolean
}) {
  const [choice, open] = useState<{
    trigger: HTMLButtonElement
    item: PluginEntry
  }>()
  const trigger = choice?.item === item ? choice.trigger : undefined
  const close = () => open(undefined)
  const action = item.enabled ? '停用' : '启用'
  const effect =
    item.side === 'host'
      ? item.enabled
        ? '立即阻止新派发，已进入浏览器的调用按原任务收尾。'
        : '依赖浏览器服务。启用后仍需独立执行授权、选页和审批。'
      : '只改变随包视图。现有任务继续由 Host 管理。'
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-haspopup="dialog"
        disabled={locked}
        onClick={(event) => open({ trigger: event.currentTarget, item })}
      >
        {action}插件
      </Button>
      {trigger && !locked && (
        <ExpertRiskConfirmation
          trigger={trigger}
          copy={{
            title: item.enabled ? '停用可信插件' : '启用可信插件',
            description: `${item.displayName} · ${item.side === 'host' ? 'Host 能力' : 'Client 视图'} · 版本 ${item.version}。${effect}`,
            acknowledgeLabel:
              '我已核对原插件和版本，了解此操作影响当前身份的所有面板。',
            confirmLabel: `确认${action}`,
          }}
          cancel={close}
          confirm={() => {
            close()
            void source.toggle(item)
          }}
        />
      )}
    </>
  )
}
export function PluginReceiptCheck({
  source,
  id,
  locked,
  dismiss,
}: {
  source: PluginPanelSource
  id: string
  locked: boolean
  dismiss: boolean
}) {
  const [trigger, open] = useState<HTMLButtonElement>()
  const close = () => open(undefined)
  if (id === 'blocked')
    return <p role="status">本地回执不可用，已阻止新的设置变更。</p>
  return (
    <>
      <p role="status">有一项设置待核对。不会自动重发。</p>
      <Button
        size="sm"
        variant="outline"
        disabled={locked}
        onClick={() => void source.check(id)}
      >
        核对插件回执
      </Button>
      {dismiss && (
        <Button
          size="sm"
          variant="outline"
          disabled={locked}
          onClick={(event) => open(event.currentTarget)}
        >
          移除本地待核对记录
        </Button>
      )}
      {dismiss && trigger && !locked && (
        <ExpertRiskConfirmation
          trigger={trigger}
          copy={{
            title: '移除本地待核对记录',
            description:
              '再次查询仍无回执时，将从所有面板移除这条本地记录。原操作可能仍会生效。',
            acknowledgeLabel: '我会先检查设置，不会据此判断原操作失败。',
            confirmLabel: '确认移除',
          }}
          cancel={close}
          confirm={() => {
            close()
            void source.check(id, true)
          }}
        />
      )}
    </>
  )
}
