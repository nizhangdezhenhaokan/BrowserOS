import {
  EXPERT_TURN_AGENT,
  ExpertTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { memo, useState } from 'react'
import { approval, type Label, tool } from './invocation-labels'

const expertInput = ExpertTurnStartParamsSchema.pick({
  expertId: true,
  expertRevision: true,
  text: true,
})

// 只拆开 Core 的 expertTurnRequest 固定编码。普通会话、旧格式或附加字段仍按原文字面展示。
function originalExpertMessage(text: string) {
  try {
    const result = expertInput.safeParse(JSON.parse(text))
    if (result.success && JSON.stringify(result.data) === text)
      return result.data
  } catch {
    return
  }
}

/** 只展示公共投影。审批、工具和引用不连接执行入口，压缩记录不覆盖之前的对话。 */
function record(
  payload: Exclude<
    ThreadItem['payload'],
    { type: 'user_message' | 'assistant_message' }
  >,
): {
  title: string
  label?: Label
  lines: (string | undefined)[]
} {
  switch (payload.type) {
    case 'tool_call':
      return {
        title: `工具调用 · ${payload.toolName}`,
        label: tool[payload.status],
        lines: [
          payload.argumentsSummary,
          payload.resultSummary ?? undefined,
          payload.error?.message,
          payload.delegation && '原调用包含子委派',
          payload.artifactIds.length
            ? `关联 ${payload.artifactIds.length} 个产物`
            : undefined,
        ],
      }
    case 'approval': {
      const { request, resolution } = payload
      const state =
        payload.status === 'decided' ? resolution?.decision : payload.status
      return {
        title: `审批记录 · ${request.toolName}`,
        ...(state && { label: approval[state] }),
        lines: [
          request.reason,
          request.argumentsSummary,
          request.resourceScopeSummary,
        ],
      }
    }
    case 'context_compaction':
      return {
        title: '上下文压缩',
        lines: [
          `事件范围 ${payload.fromSeq}–${payload.throughSeq}`,
          `投影版本 ${payload.projectorVersion}`,
          payload.summary || '没有公开压缩说明。',
        ],
      }
    case 'expert_task_reference':
      return {
        title: '专家任务引用',
        lines: [
          payload.label,
          `${payload.expertId} · 原版本 ${payload.expertRevision}`,
        ],
      }
    case 'artifact_reference':
      return {
        title: '产物引用',
        lines: [payload.label, '历史引用仅作标识，不授予下载权限。'],
      }
  }
}

export const ThreadHistoryItem = memo(function ThreadHistoryItem({
  item,
  agentDefinitionId,
}: {
  item: ThreadItem
  agentDefinitionId: string
}) {
  const [open, setOpen] = useState(false)
  const { payload } = item
  if (payload.type === 'user_message') {
    const text = payload.content.map((part) => part.text).join('')
    const expert =
      agentDefinitionId === EXPERT_TURN_AGENT && payload.content.length === 1
        ? originalExpertMessage(text)
        : undefined
    return (
      <div className="history-user">
        <strong>用户</strong>
        {expert && (
          <small>
            {expert.expertId} · 原版本 {expert.expertRevision}
          </small>
        )}
        <MessageText text={expert?.text ?? text} />
      </div>
    )
  }
  if (payload.type === 'assistant_message') {
    return (
      <div className="history-assistant">
        <strong>助手</strong>
        {payload.status !== 'completed' && (
          <small>
            {payload.status === 'interrupted' ? '已中断' : '快照时尚未完成'}
          </small>
        )}
        <MessageText text={payload.text || '暂无文本'} />
      </div>
    )
  }
  const { title, label, lines } = record(payload)
  const text = lines.filter(Boolean).join('\n')
  return (
    <DisclosureRow
      className="history-record"
      titleClassName="history-record-title"
      icon={
        label ? (
          <StateDot state={label[0]} />
        ) : (
          <span aria-hidden="true">›</span>
        )
      }
      title={label ? `${title} · ${label[1]}` : title}
      open={open}
      expandable={!!text}
      expandOnRowClick
      onToggle={() => setOpen((value) => !value)}
    >
      <MessageText text={text} />
    </DisclosureRow>
  )
})
