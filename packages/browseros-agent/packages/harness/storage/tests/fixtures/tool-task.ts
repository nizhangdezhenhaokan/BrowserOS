import type { ToolExecutionLimits } from '@browseros/harness-core-api/ports/tool-executor'
import type { WorkflowToolSubmit } from '@browseros/harness-protocol/domain/workflow'
import type { CoreBootstrap } from '../../../boot/src/core-bootstrap'
import { TOOL_TASK_CAPABILITIES } from '../../../core/src/drivers/tool-task-driver'
import { caller, requireSuccess } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'

const toolTaskLimits: ToolExecutionLimits = {
  maxArgumentsBytes: 64,
  maxResultBytes: 1024,
  maxModelContentBytes: 256,
  maxArtifacts: 0,
  maxResourceEffects: 0,
}

export function toolTaskFixture(
  path: string,
  hostEpoch: string,
  tool?: Parameters<typeof loopFixture>[6],
) {
  const model = modelFixture()
  const fixture = loopFixture(
    path,
    model,
    true,
    undefined,
    hostEpoch,
    'static',
    tool,
  )
  const { core, tools } = fixture.options
  if (!tools?.notifyApproval)
    throw new Error('工具测试要求真实 Executor 与审批服务')
  const toolReference = fixture.tool.registry.find(
    fixture.tool.definition.scopeId,
    fixture.tool.definition.toolName,
  )?.reference
  if (!toolReference) throw new Error('工具测试需要实际注册')
  const driver = {
    kind: 'tool-task',
    capabilities: TOOL_TASK_CAPABILITIES,
  } as const
  const options = {
    ...fixture.options,
    core: {
      ...core,
      resolveBinding: (async (request) => {
        const result = await core.resolveBinding(request)
        if (!result.ok) return result
        return { ok: true, value: { ...result.value, driver } }
      }) satisfies typeof core.resolveBinding,
      resolveAdmissionPlan: (async (request, signal) => {
        const result = await core.resolveAdmissionPlan(request, signal)
        if (!result.ok) return result
        const { configuration } = result.value
        return {
          ok: true,
          value: {
            ...result.value,
            configuration: { ...configuration, driver },
          },
        }
      }) satisfies typeof core.resolveAdmissionPlan,
    },
    tools: { ...tools, toolTaskLimits },
  }
  return { options, values: fixture.values, model, toolReference }
}

export function toolTasks(boot: CoreBootstrap) {
  if (!boot.toolTasks) throw new Error('工具任务未装配')
  return boot.toolTasks
}

export async function createToolThread(boot: CoreBootstrap, host: string) {
  return requireSuccess(await boot.facade.createThread(caller(host), {})).thread
    .threadId
}

export function toolWorkflowRequest(
  threadId: string,
  tool: WorkflowToolSubmit['definition']['node']['tool'],
  args = 2,
): WorkflowToolSubmit {
  return {
    threadId,
    requestId: 'original-workflow-tool',
    definition: {
      workflowId: 'tool-flow',
      revision: 'v1',
      node: {
        nodeId: 'read-node',
        kind: 'tool-task',
        tool,
        arguments: args,
        budget: { maxToolCalls: 1, maxModelAttempts: 0 },
      },
    },
  }
}

export async function waitForValue<T>(
  read: () => T | undefined | Promise<T | undefined>,
) {
  const deadlineAt = performance.now() + 4_000
  do {
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(5)
  } while (performance.now() < deadlineAt)
  throw new Error('测试未观察到已提交的目标状态')
}
