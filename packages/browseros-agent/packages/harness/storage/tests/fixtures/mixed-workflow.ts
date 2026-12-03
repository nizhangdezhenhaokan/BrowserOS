import type { ToolExecutionLimits } from '@browseros/harness-core-api/ports/tool-executor'
import type {
  WorkflowSequentialSubmit,
  WorkflowToolAgentSubmit,
} from '@browseros/harness-protocol/domain/workflow'
import type { CoreBootstrap } from '../../../boot/src/core-bootstrap'
import { TOOL_TASK_CAPABILITIES } from '../../../core/src/drivers/tool-task-driver'
import { caller, requireSuccess } from './core-sqlite-harness'
import { jobOptions } from './job-options'
import { loopFixture, modelFixture } from './native-loop'

const toolAgent = 'workflow-tool-agent'
export const assistantText = '核对这条输出 { "原文": true }'
const limits: ToolExecutionLimits = {
  maxArgumentsBytes: 512,
  maxResultBytes: 1024,
  maxModelContentBytes: 256,
  maxArtifacts: 0,
  maxResourceEffects: 0,
}

export function mixedWorkflowFixture(
  path: string,
  host: string,
  modelOptions: Parameters<typeof modelFixture>[0] = {
    finalStep: 1,
    finalText: () => assistantText,
  },
  execute?: NonNullable<Parameters<typeof loopFixture>[6]>['execute'],
  stableRegistration = false,
) {
  const model = modelFixture(modelOptions)
  const calls: unknown[] = []
  const fixture = loopFixture(path, model, false, undefined, host, 'static', {
    ...(stableRegistration && { stableKey: 'mixed-workflow-read' }),
    inputSchema: {
      oneOf: [
        { type: 'integer' },
        {
          type: 'object',
          properties: {
            assistantText: { type: 'string' },
            mode: { type: 'string', const: 'read' },
          },
          required: ['assistantText', 'mode'],
          additionalProperties: false,
        },
      ],
    },
    async execute(intent, signal) {
      calls.push(intent.arguments)
      if (execute) return execute(intent, signal)
      return {
        value: 7,
        modelContent: [],
        artifactIds: [],
        delegation: null,
        effects: { coverage: 'complete', resources: [] },
      }
    },
  })
  const { core, tools } = fixture.options
  if (!tools) throw new Error('混合节点测试需要统一 Executor')
  const descriptor = fixture.tool.registry.find(
    fixture.tool.definition.scopeId,
    fixture.tool.definition.toolName,
  )
  if (!descriptor) throw new Error('缺少测试工具注册')
  const driver = {
    kind: 'tool-task',
    capabilities: TOOL_TASK_CAPABILITIES,
  } as const
  const options = {
    ...fixture.options,
    jobs: jobOptions(host),
    tools: { ...tools, toolTaskLimits: limits },
    core: {
      ...core,
      resolveBinding: (async (request) =>
        request.agentDefinitionId === toolAgent
          ? { ok: true, value: { agentDefinitionId: toolAgent, driver } }
          : core.resolveBinding(request)) satisfies typeof core.resolveBinding,
      resolveAdmissionPlan: (async (request, signal) => {
        const result = await core.resolveAdmissionPlan(request, signal)
        if (!result.ok || request.thread.thread.driver !== 'tool-task')
          return result
        return {
          ok: true,
          value: {
            ...result.value,
            configuration: {
              ...result.value.configuration,
              driver,
              agent: {
                ...result.value.configuration.agent,
                agentDefinitionId: toolAgent,
              },
            },
          },
        }
      }) satisfies typeof core.resolveAdmissionPlan,
    },
  }
  return { options, calls, model, reference: descriptor.reference }
}

export async function mixedWorkflowRequest(
  boot: CoreBootstrap,
  host: string,
  tool: ReturnType<typeof mixedWorkflowFixture>['reference'],
): Promise<WorkflowSequentialSubmit> {
  const who = caller(host)
  const source = requireSuccess(await boot.facade.createThread(who, {})).thread
  const target = requireSuccess(
    await boot.facade.createThread(who, { agentDefinitionId: toolAgent }),
  ).thread
  return {
    requestId: 'original-mixed',
    threadId: source.threadId,
    definition: {
      workflowId: 'agent-tool-flow',
      revision: 'v1',
      nodes: [
        {
          nodeId: 'first',
          kind: 'agent',
          input: [{ type: 'text', text: '形成待核对文本' }],
        },
        {
          nodeId: 'second',
          kind: 'tool-task',
          threadId: target.threadId,
          tool,
          arguments: { mode: 'read' },
          inputFrom: { nodeId: 'first', field: 'assistantText' },
          budget: { maxToolCalls: 1, maxModelAttempts: 0 },
        },
      ],
    },
  }
}

export function mixedToolNode(request: WorkflowSequentialSubmit) {
  const node = request.definition.nodes[1]
  if (node.kind !== 'tool-task') throw new Error('缺少后续工具节点')
  return node
}

export function withAssistantCondition(
  request: WorkflowSequentialSubmit,
  value: string,
): WorkflowSequentialSubmit {
  const tool = mixedToolNode(request)
  return {
    ...request,
    definition: {
      ...request.definition,
      nodes: [
        request.definition.nodes[0],
        {
          ...tool,
          when: { field: 'assistantText', operator: 'equals', value },
        },
      ],
    },
  }
}

export async function toolAgentWorkflowRequest(
  boot: CoreBootstrap,
  host: string,
  tool: ReturnType<typeof mixedWorkflowFixture>['reference'],
): Promise<WorkflowToolAgentSubmit> {
  const who = caller(host)
  const source = requireSuccess(
    await boot.facade.createThread(who, { agentDefinitionId: toolAgent }),
  ).thread
  const destination = requireSuccess(
    await boot.facade.createThread(who, {}),
  ).thread
  return {
    threadId: source.threadId,
    requestId: 'original-tool-agent',
    definition: {
      workflowId: 'tool-agent-flow',
      revision: 'v1',
      nodes: [
        { nodeId: 'read', kind: 'tool-task', tool, arguments: 2 },
        {
          nodeId: 'review',
          kind: 'agent',
          threadId: destination.threadId,
          input: [{ type: 'text', text: '核对工具提供的数据' }],
          inputFrom: { nodeId: 'read', field: 'toolModelContent' },
        },
      ],
    },
  }
}

export const toolAgentModelContent = [
  { type: 'text', text: '原工具返回 { "可见": true }' },
  { type: 'text', text: '' },
  { type: 'text', text: '第二条观测' },
] as const
