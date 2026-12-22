/** ManualDisclosure 与 StatusDisclosure 取自 DeepSeek ui-workflow-run，MIT 来源及样式见 vendor 登记。 */
import type { WorkflowNode } from '@browseros/harness-protocol/app/workflow'
import {
  DisclosureRow,
  type DisclosureRowProps,
} from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { useState } from 'react'
import type { InspectionReader } from '../store/diagnostics'
import { DiagnosticsPanel } from './DiagnosticsPanel'
import { JobState } from './JobDetailPanel'
import { turnLabels } from './turn-labels'

type StatusDisclosureProps = Omit<
  DisclosureRowProps,
  'open' | 'expandable' | 'onToggle'
>

/* v8 ignore next -- DisclosureRow requires the callback but cannot invoke it when expandable is false. */
const forcedOpenToggle = (): void => {}

function ManualDisclosure(props: StatusDisclosureProps) {
  const [open, setOpen] = useState(false)
  return (
    <DisclosureRow
      {...props}
      open={open}
      expandable
      onToggle={() => {
        setOpen((value) => !value)
      }}
    />
  )
}

function StatusDisclosure({
  cleanCycleKey,
  requiresExpansion,
  ...props
}: StatusDisclosureProps & {
  /** Remount a clean Phase when its append-only member count changes between batched renders. */
  readonly cleanCycleKey?: number | undefined
  readonly requiresExpansion: boolean
}) {
  if (!requiresExpansion)
    return <ManualDisclosure key={cleanCycleKey} {...props} />
  return (
    <DisclosureRow
      {...props}
      open
      expandable={false}
      onToggle={forcedOpenToggle}
    />
  )
}

const tools = {
  prepared: '已准备',
  authorized: '已授权',
  dispatched: '已派发',
  succeeded: '成功结算',
  failed: '失败',
  cancelled: '已取消',
  indeterminate: '结果未知',
}
const failures = {
  'input-missing': '缺少前序输入',
  uncertain: '前序结果无法确认',
  denied: '授权已失效',
  execution: '执行失败',
}
function Evidence({ node }: { node: WorkflowNode }) {
  const { checkpoint, job, execution, invocation } = node
  return (
    <>
      <p>
        会话 {node.threadId} · 水位 {node.throughSeq}
      </p>
      {job && (
        <p>
          节点任务 {job.jobId} · 序号 {job.seq} <JobState status={job.status} />
        </p>
      )}
      {execution && (
        <p>
          原执行 {execution.turnId} · 接纳序号 {execution.acceptedSeq} ·{' '}
          {turnLabels[execution.status][1]}
        </p>
      )}
      {checkpoint && (
        <div>
          <p>依赖检查点 · 前序执行 {checkpoint.turnId}</p>
          {'jobSeq' in checkpoint ? (
            <p>
              任务序号 {checkpoint.jobSeq} · 消息 {checkpoint.itemId} · 序号{' '}
              {checkpoint.itemSeq}
            </p>
          ) : (
            <p>
              调用 {checkpoint.invocationId} · 版本{' '}
              {checkpoint.invocationRevision}
            </p>
          )}
        </div>
      )}
      {node.condition && (
        <Pill>{node.condition === 'matched' ? '条件命中' : '条件未命中'}</Pill>
      )}
      {node.kind === 'tool-task' &&
        (invocation ? (
          <div>
            <p>
              调用 {invocation.invocationId} · 版本 {invocation.revision}
            </p>
            <p>
              {invocation.claimed ? '已认领' : '未认领'} ·{' '}
              {invocation.dispatch === 'dispatched'
                ? '已派发'
                : invocation.dispatch === 'unknown'
                  ? '派发未知'
                  : '未派发'}{' '}
              · {tools[invocation.status]}
            </p>
          </div>
        ) : (
          <p>尚无工具调用记录</p>
        ))}
      {node.failure && <Pill>{failures[node.failure]}</Pill>}
    </>
  )
}
export function WorkflowNodeRow({
  node,
  order,
  inspection,
}: {
  inspection?: InspectionReader | undefined
  node: WorkflowNode
  order: number
}) {
  return (
    <li data-node={node.nodeId} data-status={node.status}>
      <StatusDisclosure
        requiresExpansion={node.status !== 'completed'}
        expandOnRowClick
        keepContentWhenOpen
        icon={<span>{order}</span>}
        title={node.kind === 'agent' ? 'Agent 节点' : '文本统计工具'}
        collapsedContent={
          node.status === 'waiting' ? (
            <Pill>等待前序</Pill>
          ) : node.status === 'skipped' ? (
            <Pill>已跳过</Pill>
          ) : (
            <JobState status={node.status} />
          )
        }
      >
        <Evidence node={node} />
        {node.execution && (
          <DiagnosticsPanel
            reader={inspection}
            target={{
              threadId: node.threadId,
              execution: {
                turnId: node.execution.turnId,
                acceptedSeq: node.execution.acceptedSeq,
              },
            }}
          />
        )}
      </StatusDisclosure>
    </li>
  )
}
