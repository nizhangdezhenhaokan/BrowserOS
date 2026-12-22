import { createHash } from 'node:crypto'
import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
  ExecutionResourceReference,
  ExecutionResources,
} from '@browseros/harness-core-api/execution-context'
import type { DriverToolTaskInput } from '@browseros/harness-core-api/execution-driver'
import {
  EXPERT_RESOURCE_NAMESPACE,
  EXPERT_TASK_CANCEL_SCOPE,
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_NAMESPACE,
} from '@browseros/harness-core-api/ports/expert-task'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type TurnStartParams,
  TurnStartParamsSchema,
  type TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import type { WorkflowRunTarget } from '@browseros/harness-protocol/domain/workflow'
import { captureResource, freeze } from '../access/execution-data'
import { captureToolReference } from '../tools/tool-context'
import { compactToolJson, snapshotToolJson } from '../tools/tool-json'

/** 普通 ToolTask 一律只读。仅原任务管理入口能为一次待审批的取消固定这组资源。 */
export function expertCancellationTarget(
  agent: string,
  authorization: ExecutionAuthorization,
  resources: ExecutionResources,
) {
  const [task, expert, source, revision] = resources.references
  if (
    agent === EXPERT_TASK_CONTROL_AGENT &&
    authorization.scopeId === EXPERT_TASK_CANCEL_SCOPE &&
    !authorization.readOnly &&
    !resources.workspace &&
    resources.references.length === 4 &&
    task?.namespace === EXPERT_TASK_NAMESPACE &&
    expert?.namespace === EXPERT_RESOURCE_NAMESPACE &&
    source?.namespace === 'harness-a2a-source-thread' &&
    revision?.namespace === 'harness-a2a-binding' &&
    /^[a-f0-9]{64}$/u.test(revision.resourceId)
  )
    return task.resourceId
  return undefined
}

/** 仅供可信 Host，主体与注册版本都由 Host 选择。 */
export interface ToolTaskStart {
  readonly principal: ExecutionPrincipal
  readonly threadId: TurnStartParams['threadId']
  readonly clientRequestId: TurnStartParams['clientRequestId']
  readonly budget?: TurnStartParams['budget']
  readonly tool: DriverToolTaskInput['tool']
  readonly arguments: DriverToolTaskInput['arguments']
  /** 本次请求固定的工作区引用，由可信 Host 提供。 */
  readonly workspace?: ExecutionResourceReference
}

export interface ToolTaskExecution {
  readonly start: (
    task: ToolTaskStart,
    workflow?: WorkflowRunTarget,
  ) => Promise<RuntimeResult<TurnStartResult>>
  readonly interruptWorkflow: (input: {
    readonly principal: ExecutionPrincipal
    readonly workflow: WorkflowRunTarget
    readonly turnId: string
  }) => void
}

export function captureToolTask(task: ToolTaskStart) {
  const tool = Object.freeze(captureToolReference(task.tool))
  const workspace =
    task.workspace === undefined
      ? undefined
      : Object.freeze(captureResource(task.workspace))
  if (workspace && workspace.namespace !== 'workspace')
    throw new Error('工具任务需要工作区资源引用')
  const args = snapshotToolJson(task.arguments)
  if (args === undefined) throw new Error('工具任务要求有效 JSON 参数')
  const params = TurnStartParamsSchema.parse({
    threadId: task.threadId,
    clientRequestId: task.clientRequestId,
    ...(task.budget === undefined ? {} : { budget: task.budget }),
    input: [{ type: 'text', text: `工具任务：${tool.toolName}` }],
  })
  const input: DriverToolTaskInput = {
    type: 'tool-task',
    tool,
    arguments: args,
  }
  // 公开 Item 只显示工具名称。私有接纳记录用规范参数与精确注册版本核对重试。
  const digest = createHash('sha256')
  digest.update('browseros-tool-task:v1\n')
  for (const chunk of compactToolJson(args)) digest.update(chunk)
  digest.update('\n')
  for (const chunk of compactToolJson(tool)) digest.update(chunk)
  // 只有携带工作区的任务扩充摘要，保留既有任务的持久重试键。
  if (workspace) {
    digest.update('\n')
    for (const chunk of compactToolJson(workspace)) digest.update(chunk)
  }
  return {
    params: freeze(params),
    input,
    fingerprint: digest.digest('hex'),
    workspace,
  }
}
