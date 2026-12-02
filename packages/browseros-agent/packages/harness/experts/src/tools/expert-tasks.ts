import { EXPERT_ID } from '@browseros/harness-core-api/configuration-data'
import {
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_TOOL_NAME,
  type ExpertTaskAction,
} from '@browseros/harness-core-api/ports/expert-task'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'

export { EXPERT_TASK_NAMESPACE }
export const EXPERT_TASK_TOOLS = {
  send: {
    name: EXPERT_TASK_TOOL_NAME.send,
    description:
      '向本轮获准的专家首次提交一条文本消息。使用专家目录中的 ID。返回任务句柄或即时文本。',
    effects: ['external'],
    properties: { expertId: { type: 'string' }, text: { type: 'string' } },
    required: ['expertId', 'text'],
  },
  read: {
    name: EXPERT_TASK_TOOL_NAME.read,
    description:
      '查询本 Thread 已绑定的远端专家任务。使用首次提交返回的本地 taskId。',
    effects: ['read'],
    properties: { taskId: { type: 'string' } },
    required: ['taskId'],
  },
  cancel: {
    name: EXPERT_TASK_TOOL_NAME.cancel,
    description:
      '显式请求取消本 Thread 已绑定的远端专家任务。仅在确定需要结束远端任务时使用。',
    effects: ['external'],
    properties: { taskId: { type: 'string' } },
    required: ['taskId'],
  },
} as const

export const EXPERT_TASK_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'source', 'text'],
  properties: {
    kind: { type: 'string', enum: ['task', 'message'] },
    source: { type: 'string', const: 'external-agent-data' },
    taskId: { type: 'string' },
    state: { type: 'string' },
    text: { type: 'string' },
  },
} as const

export function taskArguments(
  action: ExpertTaskAction,
  args: ToolInvocationIntent['arguments'],
) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return
  const data = args as Readonly<Record<string, unknown>>
  if (action === 'send') {
    const { expertId, text } = data
    if (
      Object.keys(data).length === 2 &&
      typeof expertId === 'string' &&
      EXPERT_ID.test(expertId) &&
      typeof text === 'string' &&
      text.trim() &&
      Buffer.byteLength(text) <= 4096
    )
      return { action, expertId, text } as const
  } else {
    const { taskId } = data
    if (
      Object.keys(data).length === 1 &&
      typeof taskId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        taskId,
      )
    )
      return { action, taskId } as const
  }
  return undefined
}
