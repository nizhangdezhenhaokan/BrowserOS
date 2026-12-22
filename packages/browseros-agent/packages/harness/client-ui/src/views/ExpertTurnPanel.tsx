import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { useState, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import { describeExpertTurn, local } from '../store/expert-task'
import type { ExpertTaskSnapshot, ExpertTurnSource } from '../store/expert-turn'
import { AdmissionDismissConfirmation } from './AdmissionDismissConfirmation'
import { ApprovalFlow } from './ApprovalFlow'
import {
  ExpertResultPanel,
  type ExpertResultRenderers,
} from './ExpertResultPanel'
import { ExpertTaskCancelPanel } from './ExpertTaskCancelPanel'

function ReceiptDetails({ view }: { view: ExpertTurnView }) {
  const [open, toggle] = useState(false)
  return (
    <DisclosureRow
      icon={<span className="browser-turn-chevron" aria-hidden="true" />}
      title="原任务与回执"
      open={open}
      expandable
      expandOnRowClick
      onToggle={() => toggle((value) => !value)}
    >
      <div className="expert-receipt-details">
        <MessageText text={`专家版本 · ${view.expertRevision}`} />
        <MessageText text={`本地执行 · ${view.turnId}`} />
        <MessageText text={`原请求 · ${view.clientRequestId}`} />
        <span>
          接纳序号 {view.acceptedSeq} · {local[view.status]}
        </span>
        {view.decision && (
          <span>
            {view.decision.decision === 'reject' ? '已拒绝' : '已批准一次'} ·
            决定序号 {view.decision.decidedSeq}
          </span>
        )}
        {view.reply?.kind === 'task' && (
          <MessageText text={`本地任务句柄 · ${view.reply.taskId}`} />
        )}
      </div>
    </DisclosureRow>
  )
}
const notices = {
  hidden: '',
  loading: '正在核对原任务…',
  reconnecting: '正在重新核对原请求…',
  error: '暂时无法核对原任务，请检查连接。',
  missing: '尚未查到原请求的接纳回执。',
  stale: '原专家版本或任务权限已失效。',
}

function checkLabel({ phase, task }: ExpertTaskSnapshot) {
  if (task.attempt === 'cancel') return '核对取消接纳回执'
  if (task.attempt === 'cancel-approval') return '核对取消审批回执'
  if (task.attempt === 'query') return '核对查询回执'
  if (phase.state === 'ready')
    return phase.view.reply?.kind === 'unconfirmed'
      ? '核对首次执行回执'
      : '核对原任务'
  if (task.attempt === 'approval') return '核对审批回执'
  if (task.attempt === 'interrupt') return '核对停止回执'
  return task.accepted ? '核对原任务' : '核对接纳回执'
}

type PanelProps = {
  source: ExpertTurnSource
  renderers?: ExpertResultRenderers | undefined
}

function Task({
  source,
  shown,
  renderers,
}: PanelProps & {
  shown: ExpertTaskSnapshot
}) {
  const { phase, task, busy } = shown
  const [dismiss, confirm] = useState<boolean | null>(null)
  const view = phase.state === 'ready' ? phase.view : undefined
  const terminal = view && isTerminalTurnStatus(view.status)
  const pending = view?.pending
  const loading = phase.state === 'loading' || phase.state === 'reconnecting'
  const cancelAttempt =
    task.attempt === 'cancel' || task.attempt === 'cancel-approval'
  const remote =
    phase.state === 'ready' && phase.remote !== 'unavailable'
      ? phase.remote
      : undefined
  const cancellation = remote?.cancellation?.receipt
  const canStop =
    task.accepted &&
    !cancelAttempt &&
    phase.state !== 'stale' &&
    !loading &&
    !terminal &&
    view?.status !== 'cancelling'
  const canDismiss =
    (terminal && cancellation?.outcome !== 'active') ||
    phase.state === 'missing' ||
    phase.state === 'stale'
  const unknown =
    !terminal ||
    view?.reply?.kind === 'unconfirmed' ||
    cancelAttempt ||
    cancellation?.outcome === 'unconfirmed'
  return (
    <section
      className="expert-turn-panel"
      aria-label="专家任务"
      aria-busy={busy || loading}
    >
      <div className="expert-turn-heading">
        <strong>专家任务{view && <bdi> · {view.expertId}</bdi>}</strong>
        <span role="status">
          {phase.state === 'ready'
            ? describeExpertTurn(phase.view)
            : notices[phase.state]}
        </span>
      </div>
      {view?.decision?.decision === 'approve_once' &&
        !view.reply &&
        !terminal && <span>批准一次已记录，正在等候首次执行回执。</span>}
      {shown.notice && phase.state !== 'ready' && (
        <p role="status">{shown.notice}</p>
      )}
      {pending && task.attempt === 'approval' && (
        <small>上次答复未确认，原任务仍待审批。不会自动答复。</small>
      )}
      {canStop && task.attempt === 'interrupt' && view && (
        <small>上次停止请求未确认，原任务仍在执行。</small>
      )}
      {pending && view.approvalText && (
        <SlotErrorBoundary
          key={pending.approvalId}
          fallback={<p role="alert">无法显示审批，请重新核对。</p>}
        >
          <ApprovalFlow
            label="专家任务审批详情"
            prompt={pending}
            busy={busy || Date.now() >= pending.expiresAt}
            answer={(decision) => void source.answer(shown, decision)}
          >
            <div className="expert-approval-text">
              <strong>将发送的原文</strong>
              <MessageText text={view.approvalText} />
            </div>
          </ApprovalFlow>
        </SlotErrorBoundary>
      )}
      {view?.reply?.kind === 'unconfirmed' ? (
        <p>无法确认外部专家是否已收到原文。核对只读取原调用，不会重新发送。</p>
      ) : (
        view?.reply && (
          <SlotErrorBoundary fallback={<p>无法展示专家结果。</p>}>
            <ExpertResultPanel source={source.result} renderers={renderers} />
          </SlotErrorBoundary>
        )
      )}
      {view && <ReceiptDetails view={view} />}
      <SlotErrorBoundary
        fallback={<p role="alert">无法显示远端取消，请核对原任务。</p>}
      >
        <ExpertTaskCancelPanel shown={shown} source={source} />
      </SlotErrorBoundary>
      {canStop && <small>停止仅作用于本地执行，无法撤回已发送的消息。</small>}
      {canDismiss && dismiss !== null ? (
        <AdmissionDismissConfirmation
          busy={busy}
          confirmation={{
            title: '移除此设备上的专家任务记录？',
            ...((cancelAttempt || cancellation?.outcome === 'unconfirmed') && {
              detail:
                '移除仅清理本地记录，不会取消远端任务，也不会撤回已发出的请求。',
            }),
            key: task.key,
            acknowledged: dismiss,
            acknowledge: confirm,
            cancel: () => confirm(null),
            confirm: () => void source.dismiss(shown),
          }}
        />
      ) : (
        <div className="expert-turn-actions">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || loading}
            onClick={() => source.check(shown)}
          >
            {checkLabel(shown)}
          </Button>
          {canStop && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void source.stop(shown)}
            >
              停止本地执行
            </Button>
          )}
          {canDismiss && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                unknown ? confirm(false) : void source.dismiss(shown)
              }
            >
              移除本地记录
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

export function ExpertTurnPanel({ source, renderers }: PanelProps) {
  const shown = useSyncExternalStore(source.subscribe, source.getSnapshot)
  return shown ? (
    <Task
      key={shown.task.key}
      shown={shown}
      source={source}
      renderers={renderers}
    />
  ) : null
}
