import type { AgentExecutionInfo } from '@browseros/harness-protocol/app/agent-execution'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { Fragment, useMemo } from 'react'
import {
  type AgentExecutionReader,
  createAgentExecution,
} from '../store/agent-execution'
import { useTaskDetail } from './useTaskDetail'

const capabilities = {
  interrupt: '中断',
  resume: '恢复会话',
  steer: '调整输入',
  approvalBridge: '审批桥接',
} as const
const context = {
  full: '完整可见',
  partial: '部分可见',
  opaque: '不可见',
} as const
function Configuration({ info }: { info: AgentExecutionInfo }) {
  const {
    driver,
    preset,
    acpRevision,
    agentDefinitionId,
    agentRevision,
    capabilities: matrix,
  } = info
  return (
    <>
      <Pill>
        <StateDot state="done" />
        {driver === 'acp'
          ? 'ACP'
          : driver === 'native-loop'
            ? 'Native Loop'
            : '工具任务'}{' '}
        · 原接纳
      </Pill>
      <dl>
        <dt>Agent</dt>
        <dd>
          <bdi>
            {agentDefinitionId} · {agentRevision}
          </bdi>
        </dd>
        <dt>Preset</dt>
        <dd>
          {preset ? (
            <bdi>
              {preset.presetId} · {preset.revision}
            </bdi>
          ) : (
            '未绑定'
          )}
        </dd>
        {acpRevision && (
          <>
            <dt>ACP 版本</dt>
            <dd>
              <bdi>{acpRevision}</bdi>
            </dd>
          </>
        )}
        {Object.entries(capabilities).map(([key, label]) => (
          <Fragment key={key}>
            <dt>{label}</dt>
            <dd>
              {matrix[key as keyof typeof capabilities] ? '驱动支持' : '不支持'}
            </dd>
          </Fragment>
        ))}
        <dt>驱动上下文</dt>
        <dd>{context[matrix.contextInspection]}</dd>
      </dl>
      <MessageText
        text={
          driver === 'acp'
            ? '当前仅可查看。此入口未获 ACP 停止授权，重新连接只核对原执行。'
            : '驱动能力仅供核对。可用操作以本轮已授权的审批和停止入口为准。'
        }
      />
    </>
  )
}

export function AgentExecutionPanel({
  read,
  expanded,
  onExpanded,
}: {
  read: AgentExecutionReader
  expanded?: boolean
  onExpanded?: (open: boolean) => void
}) {
  const source = useMemo(() => createAgentExecution(read), [read])
  const view = useTaskDetail(source, expanded)
  const busy = view.state === 'loading'
  return (
    <DisclosureRow
      title="驱动与配置"
      className="agent-execution"
      icon={<span className="browser-turn-chevron" aria-hidden="true" />}
      open={view.state !== 'closed'}
      expandable
      expandOnRowClick
      onToggle={() => {
        const next = source.getSnapshot().state === 'closed'
        source.toggle()
        onExpanded?.(next)
      }}
    >
      <section
        aria-label="原执行驱动与配置"
        aria-live="polite"
        aria-busy={busy}
      >
        {busy ? (
          <MessageText text="正在核对原接纳…" />
        ) : view.state === 'ready' ? (
          <Configuration info={view.detail} />
        ) : (
          <MessageText text="无法读取原执行配置。请检查查看权限和服务版本。" />
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={source.refresh}
        >
          重新核对配置
        </Button>
      </section>
    </DisclosureRow>
  )
}
