import { isDeepStrictEqual } from 'node:util'
import { turnTextDigest } from '@browseros/harness-core/runtime/text-digest'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import { JobCommandError } from '@browseros/harness-jobs/api'
import {
  isQueuedWorkflow,
  type SignedWorkflowLocate,
  type SignedWorkflowSubmit,
  type WorkflowChoice,
} from '@browseros/harness-protocol/app/workflow'
import {
  type WorkflowDefinition,
  WorkflowDefinitionSchema,
  type WorkflowRequest,
  workflowNodes,
} from '@browseros/harness-protocol/domain/workflow'
import { backgroundThread } from './background-control'

function input(text: string) {
  return { type: 'text' as const, text }
}
/** 运行时只替换业务文本。工具、依赖、条件和第二根地址均由 Host 固定。 */
function graph(
  choice: WorkflowChoice,
  text: string,
  side: string,
  reference?: ToolRegistrationReference,
) {
  const agent = {
    kind: 'agent',
    nodeId: 'summary',
    input: [input('请概括下一段文字，只返回摘要。'), input(text)],
  }
  if (choice === 'summary' || choice === 'queued-summary')
    return { node: agent }
  const inputFrom = { nodeId: agent.nodeId, field: 'assistantText' }
  if (choice === 'review' || choice === 'queued-review')
    return {
      nodes: [
        agent,
        {
          kind: 'agent',
          nodeId: 'review',
          input: [input('请核对并精炼前一节点的摘要。')],
          inputFrom,
        },
      ],
    }
  if (!reference)
    throw new JobCommandError('PERMISSION_DENIED', '本地统计用途未授权')
  const tool = { kind: 'tool-task', nodeId: 'measure', tool: reference }
  if (choice === 'measure') return { node: { ...tool, arguments: { text } } }
  if (choice === 'measure-report')
    return {
      nodes: [
        { ...tool, arguments: { text } },
        {
          kind: 'agent',
          nodeId: 'report',
          threadId: side,
          input: [input('用一句话说明这份文本长度统计。')],
          inputFrom: { nodeId: tool.nodeId, field: 'toolModelContent' },
        },
      ],
    }
  if (choice === 'conditional')
    return {
      nodes: [
        {
          ...agent,
          input: [
            input(
              '只判断下一段文字是否为需要处理的任务。仅输出“处理”或“跳过”，不要标点。',
            ),
            input(text),
          ],
        },
        {
          ...tool,
          threadId: side,
          arguments: {},
          inputFrom,
          when: { field: 'assistantText', operator: 'equals', value: '处理' },
        },
      ],
    }
  return {
    nodes: [agent, { ...tool, threadId: side, arguments: {}, inputFrom }],
  }
}

export function materialize(
  input: SignedWorkflowSubmit,
  tool?: ToolRegistrationReference,
): WorkflowRequest {
  const { choice, revision, requestId, text } = input
  const threadId = backgroundThread(
    isQueuedWorkflow(choice) ? 'parent' : 'flow',
    revision,
    requestId,
  )
  const shape = graph(
    choice,
    text,
    backgroundThread('side', revision, requestId),
    tool,
  )
  const parsed = WorkflowDefinitionSchema.parse({
    workflowId: choice,
    revision,
    ...shape,
  })
  // 现有定义含业务输入，不能用同一版本覆盖另一份图。模板版本与规范实例版本分别绑定。
  const definition = {
    ...parsed,
    revision: turnTextDigest(JSON.stringify(parsed)),
  }
  return { threadId, requestId, definition }
}

export function matchesDefinition(
  request: Pick<WorkflowRequest, 'threadId' | 'definition'>,
  expected: SignedWorkflowLocate,
) {
  const { definition } = request
  const [node, next] = workflowNodes(definition)
  const text =
    node.kind === 'agent' ? node.input.at(-1)?.text : toolText(node.arguments)
  if (
    !text ||
    turnTextDigest(text) !== expected.textDigest ||
    expected.choice !== definition.workflowId
  )
    return false
  const tool =
    node.kind === 'tool-task'
      ? node.tool
      : next?.kind === 'tool-task'
        ? next.tool
        : undefined
  const actual = materialize({ ...expected, text }, tool)
  return (
    request.threadId === actual.threadId &&
    isDeepStrictEqual(actual.definition, definition)
  )
}
function toolText(value: unknown) {
  if (
    value &&
    typeof value === 'object' &&
    'text' in value &&
    typeof value.text === 'string'
  )
    return value.text
  return null
}
export function queuedDefinition(value: WorkflowDefinition) {
  if ('node' in value && value.node.kind === 'agent')
    return {
      workflowId: value.workflowId,
      revision: value.revision,
      node: value.node,
    }
  if (
    'nodes' in value &&
    value.nodes[0].kind === 'agent' &&
    value.nodes[1].kind === 'agent' &&
    value.nodes[1].inputFrom.field === 'assistantText'
  )
    return {
      workflowId: value.workflowId,
      revision: value.revision,
      nodes: [
        value.nodes[0],
        {
          ...value.nodes[1],
          inputFrom: {
            nodeId: value.nodes[0].nodeId,
            field: 'assistantText' as const,
          },
        },
      ] as const,
    }
  throw new JobCommandError('CAPABILITY_UNSUPPORTED', '父任务只接纳 Agent 节点')
}
