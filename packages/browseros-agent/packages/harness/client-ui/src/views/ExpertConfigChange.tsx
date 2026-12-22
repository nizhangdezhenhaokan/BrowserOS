import type {
  AgentExpertConfigCandidate,
  AgentExpertSetting,
} from '@browseros/harness-protocol/app/agent'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import type { ExpertConfigChangeStatus } from '../store/expert-config-change'
import { ExpertRiskButton } from './ExpertRiskButton'

export function ExpertConfigChangeButton({
  item,
  candidate,
  disabled,
  change,
}: {
  item: AgentExpertSetting
  candidate: AgentExpertConfigCandidate
  disabled: boolean
  change: (
    item: AgentExpertSetting,
    candidate: AgentExpertConfigCandidate,
  ) => void
}) {
  const { expertId, configRevision, targetConfigRevision } = candidate
  return (
    <ExpertRiskButton
      item={item}
      registration={candidate}
      disabled={disabled || !item.enabled}
      submit={change}
      copy={{
        title: '切换专家配置',
        label: '切换配置',
        description: `将当前个人资料中的专家 ${expertId} 从版本 ${configRevision} 切换至 ${targetConfigRevision}。主机会访问新配置的服务端点验证专家信息。验证通过后，后续请求可能发送到不同的服务。已有任务不会改投新端点或被取消。`,
        acknowledgeLabel:
          '我了解服务端点和认证方式可能改变，并同意验证和切换至该版本。',
        confirmLabel: '确认切换',
      }}
    />
  )
}

const messages = {
  stale: '原注册、配置或批次已变更。请核对最新版本，重新打开确认窗口。',
  failed: '未能验证或切换配置。请核对当前版本后重试。',
  unsupported: '当前连接无法切换专家配置。',
  'storage-unavailable': '无法安全保存或核对换版请求。请稍后刷新。',
  released: '已结束本次核对。已提交的换版请求仍可能完成。',
}

export function ExpertConfigChangeNotice({
  status,
  busy,
  check,
}: {
  status: ExpertConfigChangeStatus
  busy: boolean
  check: (release: boolean) => void
}) {
  if (status.state !== 'changed' && status.state !== 'pending')
    return <p role="status">{messages[status.state]}</p>
  const { expertId, configRevision, targetConfigRevision } =
    status.state === 'changed' ? status.expert : status.original.request
  return (
    <div className="agent-config-notice" role="status">
      <bdi>{expertId}</bdi>
      <Pill>
        {configRevision} → {targetConfigRevision}
      </Pill>
      {status.state === 'changed' ? (
        <p>
          {status.current
            ? '已确认切换配置。可用状态以当前目录为准。'
            : '已核对历史换版回执。当前注册未使用该版本。'}
        </p>
      ) : (
        <>
          <p>
            {status.missing
              ? '暂未查到原换版回执。结束核对不会撤销已提交的请求。'
              : '配置换版结果尚未确认，请核对原请求。'}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => check(false)}
          >
            核对换版回执
          </Button>
          {status.missing && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => check(true)}
            >
              结束换版核对
            </Button>
          )}
        </>
      )}
    </div>
  )
}
