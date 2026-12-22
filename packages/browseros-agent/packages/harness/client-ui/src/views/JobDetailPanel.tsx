import type { JobProgress, JobRow } from '@browseros/harness-protocol/app/jobs'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import {
  StateDot,
  type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useState } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { InspectionReader } from '../store/diagnostics'
import type { JobEvidence } from '../store/jobs'
import { DiagnosticsPanel } from './DiagnosticsPanel'
import { failures } from './FailureCategory'
import { TaskRiskButton } from './TaskControls'

const states: Record<JobRow['status'], [string, StateDotState]> = {
  queued: ['排队中', 'warning'],
  claimed: ['已认领', 'ongoing'],
  running: ['运行中', 'ongoing'],
  cancelling: ['取消中', 'warning'],
  completed: ['已完成', 'done'],
  failed: ['失败', 'error'],
  cancelled: ['已取消', 'warning'],
  interrupted: ['中断', 'warning'],
}
export function JobState({ status }: { status: JobRow['status'] }) {
  const [label, state] = states[status]
  return (
    <span className="task-state">
      <StateDot state={state} />
      {label}
    </span>
  )
}
export function TaskTime({ at }: { at: string }) {
  return (
    <time dateTime={at}>
      {new Date(at).toLocaleString('zh-CN', { hour12: false })}
    </time>
  )
}
function Timeline({ events }: { events: JobProgress[] }) {
  return (
    <ol>
      {events.map((item) => (
        <li key={item.seq}>
          ＃{item.seq} <TaskTime at={item.updatedAt} />{' '}
          <JobState status={item.status} />
        </li>
      ))}
    </ol>
  )
}
export function JobDetailPanel({
  detail,
  inspection,
  disabled,
  cancel,
  open,
}: {
  inspection?: InspectionReader | undefined
  detail: JobEvidence
  disabled: boolean
  cancel(): void
  open?(): void
}) {
  const [expanded, setOpen] = useState(false)
  const { job, events, execution } = detail
  return (
    <article
      aria-label="后台任务详情"
      data-job-detail={job.jobId}
      data-status={job.status}
    >
      <header>
        <strong>{job.kind === 'agent' ? '后台文本' : '工作流任务'}</strong>
        <JobState status={job.status} />
        {detail.canCancel && (
          <TaskRiskButton kind="任务" disabled={disabled} onConfirm={cancel} />
        )}
      </header>
      <p>任务 {job.jobId}</p>
      <p>根会话 {job.threadId}</p>
      <p>
        优先级 {job.priority} · 最近变更 <TaskTime at={job.updatedAt} />
      </p>
      {job.deadlineAt !== null && (
        <p>期限 {new Date(job.deadlineAt).toLocaleString('zh-CN')}</p>
      )}
      {job.failure && <Pill>{failures[job.failure]}</Pill>}
      {execution && (
        <DiagnosticsPanel
          reader={inspection}
          target={{
            threadId: job.threadId,
            execution: {
              turnId: execution.turnId,
              acceptedSeq: execution.acceptedSeq,
            },
          }}
        />
      )}
      {execution ? (
        <p>
          原执行 {execution.turnId} · 接纳序号 {execution.acceptedSeq} · 状态{' '}
          {execution.status}
        </p>
      ) : job.kind === 'workflow' ? (
        <p>工作流 {job.workflowRunId ?? '尚未接纳'}</p>
      ) : (
        <p>尚无关联执行</p>
      )}
      {open && (
        <Button variant="outline" size="sm" onClick={open}>
          查看原工作流
        </Button>
      )}
      {job.status === 'cancelling' && <p>等待原执行实际退出。</p>}
      <SlotErrorBoundary fallback={<p>进度记录暂时无法显示。</p>}>
        {detail.canReadEvents && (
          <DisclosureRow
            open={expanded}
            onToggle={() => setOpen((v) => !v)}
            title={`任务进度 · ${job.seq} 条`}
            icon={<span aria-hidden>›</span>}
            expandable
            expandOnRowClick
          >
            {detail.truncated && <p>只列出最近 64 条。</p>}
            <Timeline events={events} />
          </DisclosureRow>
        )}
      </SlotErrorBoundary>
    </article>
  )
}
