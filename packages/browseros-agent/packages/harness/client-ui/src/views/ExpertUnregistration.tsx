import type {
  AgentExpertRegistration,
  AgentExpertSetting,
} from '@browseros/harness-protocol/app/agent'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import type { ExpertRemovalStatus } from '../store/expert-unregistration'
import { ExpertRiskButton } from './ExpertRiskButton'

export function ExpertRemovalButton({
  item,
  registration,
  disabled,
  remove,
}: {
  item: AgentExpertSetting
  registration: AgentExpertRegistration
  disabled: boolean
  remove: (
    item: AgentExpertSetting,
    registration: AgentExpertRegistration,
  ) => void
}) {
  const { expertId, configRevision } = registration
  return (
    <ExpertRiskButton
      item={item}
      registration={registration}
      disabled={disabled}
      submit={remove}
      copy={{
        title: '移除专家注册',
        label: '移除',
        description: `将从当前个人资料中移除专家 ${expertId}（配置版本 ${configRevision}），并清除这次注册的启停设置。已有任务不会取消，历史回执会保留。`,
        acknowledgeLabel:
          '我了解移除后需要在设置页重新验证并注册，才能再次使用。',
        confirmLabel: '确认移除',
      }}
    />
  )
}

const messages = {
  stale: '原注册或配置已变更，请核对当前目录后重新选择。',
  failed: '移除请求未提交。请重新核对专家后再试。',
  unsupported: '当前连接无法移除专家注册。',
  'storage-unavailable':
    '无法安全保存或核对移除请求。请稍后刷新，其他管理操作仍可使用。',
  released: '已结束本次核对。已提交的移除请求仍可能完成。',
}

export function ExpertRemovalNotice({
  status,
  busy,
  check,
}: {
  status: ExpertRemovalStatus
  busy: boolean
  check: (release: boolean) => void
}) {
  if (status.state !== 'removed' && status.state !== 'pending')
    return <p role="status">{messages[status.state]}</p>
  const { expertId, configRevision } =
    status.state === 'removed' ? status.expert : status.original.request
  return (
    <div className="agent-removal-notice" role="status">
      <bdi>{expertId}</bdi> <Pill>版本 {configRevision}</Pill>
      {status.state === 'removed' ? (
        <p>已确认移除原注册。当前状态以最新目录为准。</p>
      ) : (
        <>
          <p>
            {status.missing
              ? '暂未查到原移除回执。结束核对不会撤销已提交的请求。'
              : '移除结果尚未确认，请核对原请求。'}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => check(false)}
          >
            核对移除回执
          </Button>
          {status.missing && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => check(true)}
            >
              结束核对
            </Button>
          )}
        </>
      )}
    </div>
  )
}
