import {
  canCancelExpertTask,
  expertTaskState,
  isTerminalExpertTask,
} from '@browseros/harness-protocol/app/expert-task'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useState } from 'react'
import { describeExpertCancellation } from '../store/expert-task'
import type { ExpertTaskSnapshot, ExpertTurnSource } from '../store/expert-turn'
import { ApprovalFlow } from './ApprovalFlow'
import { ExpertRiskConfirmation } from './ExpertRiskButton'

/** InputBar 的独立停止动作只在 Shell 出现。风险确认和原工具审批分别绑定当前快照。 */
export function ExpertTaskCancelPanel({
  shown,
  source,
}: {
  shown: ExpertTaskSnapshot
  source: ExpertTurnSource
}) {
  const [choice, choose] = useState<{
    trigger: HTMLButtonElement
    shown: ExpertTaskSnapshot
  }>()
  const { phase, busy, task } = shown
  if (
    phase.state !== 'ready' ||
    phase.view.reply?.kind !== 'task' ||
    phase.view.decision?.decision !== 'approve_once' ||
    !isTerminalTurnStatus(phase.view.status)
  )
    return null
  const remote = phase.remote
  const waiting =
    task.attempt === 'cancel' || task.attempt === 'cancel-approval'
  if (
    !remote ||
    remote === 'unavailable' ||
    !remote.cancellation ||
    remote.taskId !== phase.view.reply.taskId
  )
    return waiting ? (
      <small role="status">暂时无法核对原取消请求，不会重复发送。</small>
    ) : null
  const { receipt, canRefresh } = remote.cancellation
  const initial = phase.view.reply.state
  const terminal = isTerminalExpertTask(expertTaskState(remote, initial))
  const canRequest = canCancelExpertTask(remote, initial)
  const pending = receipt?.pending
  if (!receipt && !canRequest && !waiting) return null
  return (
    <section className="expert-task-cancellation" aria-label="远端取消">
      {waiting && (
        <small role="status">
          {task.attempt === 'cancel' ? '取消接纳' : '取消审批'}
          回执未确认，只会核对原请求。
        </small>
      )}
      {receipt && (
        <span role="status">
          {describeExpertCancellation(receipt, canRefresh, terminal)}
        </span>
      )}
      {pending && (
        <ApprovalFlow
          key={pending.approvalId}
          label="远端取消审批详情"
          turnLabel="取消执行"
          prompt={pending}
          busy={busy || !!task.attempt || Date.now() >= pending.expiresAt}
          answer={(decision) => void source.cancelTask(shown, decision)}
        >
          <small>原发送任务　{remote.turnId}</small>
        </ApprovalFlow>
      )}
      {canRequest && !waiting && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !!task.attempt}
          aria-haspopup="dialog"
          onClick={(event) => choose({ trigger: event.currentTarget, shown })}
        >
          取消远端任务
        </Button>
      )}
      {canRequest && !busy && !task.attempt && choice?.shown === shown && (
        <ExpertRiskConfirmation
          trigger={choice.trigger}
          copy={{
            title: '取消远端任务',
            description: `将请求专家 ${remote.expertId} 取消任务 ${remote.taskId}。已完成的操作无法撤回，远端可能在取消前完成任务。`,
            acknowledgeLabel: '我了解风险，继续申请取消此任务',
            confirmLabel: '申请取消',
          }}
          cancel={() => choose(undefined)}
          confirm={() => {
            choose(undefined)
            void source.cancelTask(choice.shown)
          }}
        />
      )}
    </section>
  )
}
