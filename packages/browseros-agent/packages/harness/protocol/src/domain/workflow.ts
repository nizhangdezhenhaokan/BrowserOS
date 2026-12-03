import { z } from 'zod'
import { TurnBudgetLimitsSchema, TurnInputSchema } from '../app/turn'
import { JsonValueSchema } from '../rpc/schema'
import type { JsonObject } from '../rpc/types'

const workflowIdentity = z
  .string()
  .min(1)
  .max(128)
  .refine((id) => !id.includes('\0') && !/[\uD800-\uDFFF]/u.test(id))

const definitionIdentity = {
  workflowId: workflowIdentity,
  revision: workflowIdentity,
}
const agentNode = z.strictObject({
  nodeId: workflowIdentity,
  kind: z.literal('agent'),
  input: TurnInputSchema,
  budget: TurnBudgetLimitsSchema.exactOptional(),
  priority: z.int().min(0).max(100).exactOptional(),
})
const inputFrom = z.strictObject({
  nodeId: workflowIdentity,
  field: z.literal('assistantText'),
})
const nextAgentNode = agentNode.extend({ inputFrom })
const workflowThreadId = z.string().min(1).max(256)
const agentFromToolNode = agentNode.extend({
  threadId: workflowThreadId,
  inputFrom: z.strictObject({
    nodeId: workflowIdentity,
    field: z.literal('toolModelContent'),
  }),
})
const toolNode = z.strictObject({
  nodeId: workflowIdentity,
  kind: z.literal('tool-task'),
  tool: z.strictObject({
    registrationId: z.string().min(1),
    revision: z.string().min(1),
    toolName: z.string().min(1),
  }),
  arguments: JsonValueSchema,
  budget: TurnBudgetLimitsSchema.exactOptional(),
})
const nextToolNode = toolNode.extend({
  threadId: workflowThreadId,
  inputFrom,
  when: z
    .strictObject({
      field: z.literal('assistantText'),
      operator: z.literal('equals'),
      value: z.string(),
    })
    .exactOptional(),
  /** 固定字段由前序助手文本填充，其余工具参数来自版本化定义。 */
  arguments: JsonValueSchema.transform(
    (value, context): JsonObject | typeof z.NEVER => {
      if (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !Object.hasOwn(value, 'assistantText')
      )
        return value
      context.addIssue({
        code: 'custom',
        message: '工具绑定需要 JSON 对象，assistantText 由前序节点提供',
      })
      return z.NEVER
    },
  ),
})

function withPriority<T extends { priority?: number }>(node: T) {
  return { ...node, priority: node.priority ?? 0 }
}

export const WorkflowSingleAgentDefinitionSchema = z
  .strictObject({ ...definitionIdentity, node: agentNode })
  .transform(({ node, ...definition }) => ({
    ...definition,
    node: withPriority(node),
  }))

export const WorkflowSequentialAgentDefinitionSchema = z
  .strictObject({
    ...definitionIdentity,
    nodes: z.tuple([agentNode, nextAgentNode]),
  })
  .refine(
    ({ nodes: [first, next] }) =>
      first.nodeId !== next.nodeId && next.inputFrom.nodeId === first.nodeId,
    { path: ['nodes'], message: '第二节点必须引用不同身份的第一节点' },
  )
  .transform(({ nodes: [first, next], ...definition }) => ({
    ...definition,
    nodes: [withPriority(first), withPriority(next)] as const,
  }))

export const WorkflowDefinitionSchema = JsonValueSchema.pipe(
  z.union([
    z
      .strictObject({
        ...definitionIdentity,
        nodes: z.tuple([toolNode, agentFromToolNode]),
      })
      .refine(
        ({ nodes: [first, next] }) =>
          first.nodeId !== next.nodeId &&
          next.inputFrom.nodeId === first.nodeId,
        { path: ['nodes'], message: '第二节点必须引用不同身份的第一节点' },
      )
      .transform(({ nodes: [first, next], ...definition }, context) => {
        try {
          const tool = JSON.parse(JSON.stringify(first)) as typeof first
          return { ...definition, nodes: [tool, withPriority(next)] as const }
        } catch {
          context.addIssue({
            code: 'custom',
            message: '工具节点定义无法持久化为 JSON',
          })
          return z.NEVER
        }
      }),
    z
      .strictObject({ ...definitionIdentity, node: toolNode })
      .transform((definition, context) => {
        try {
          // 按 SQLite JSON 表示核对同一请求，包括 -0 和无原型 JSON 对象。
          return JSON.parse(JSON.stringify(definition)) as typeof definition
        } catch {
          context.addIssue({
            code: 'custom',
            message: '工具节点定义无法持久化为 JSON',
          })
          return z.NEVER
        }
      }),
    WorkflowSingleAgentDefinitionSchema,
    WorkflowSequentialAgentDefinitionSchema,
    z
      .strictObject({
        ...definitionIdentity,
        nodes: z.tuple([agentNode, nextToolNode]),
      })
      .refine(
        ({ nodes: [first, next] }) =>
          first.nodeId !== next.nodeId &&
          next.inputFrom.nodeId === first.nodeId,
        { path: ['nodes'], message: '第二节点必须引用不同身份的第一节点' },
      )
      .transform(({ nodes: [first, next], ...definition }, context) => {
        try {
          const tail = JSON.parse(JSON.stringify(next)) as typeof next
          return { ...definition, nodes: [withPriority(first), tail] as const }
        } catch {
          context.addIssue({
            code: 'custom',
            message: '工具节点定义无法持久化为 JSON',
          })
          return z.NEVER
        }
      }),
  ]),
)

export const WorkflowRunTargetSchema = JsonValueSchema.pipe(
  z.strictObject({
    workflowRunId: workflowIdentity,
    threadId: workflowThreadId,
  }),
)

export const WorkflowSubmitSchema = JsonValueSchema.pipe(
  z
    .strictObject({
      requestId: workflowIdentity,
      threadId: WorkflowRunTargetSchema.out.shape.threadId,
      definition: WorkflowDefinitionSchema,
    })
    .refine(
      ({ threadId, definition }) =>
        !(
          'nodes' in definition &&
          'threadId' in definition.nodes[1] &&
          definition.nodes[1].threadId === threadId
        ),
      {
        path: ['definition', 'nodes', 1, 'threadId'],
        message: '混合节点需要独立的执行 Thread',
      },
    ),
)

export type WorkflowRunTarget = Readonly<
  z.infer<typeof WorkflowRunTargetSchema>
>
export type WorkflowRequest = z.output<typeof WorkflowSubmitSchema>
export type WorkflowDefinition = WorkflowRequest['definition']
export type WorkflowAgentNode = Omit<z.output<typeof agentNode>, 'priority'> & {
  readonly priority: number
}
export type WorkflowNextAgentNode = WorkflowAgentNode & {
  readonly inputFrom: {
    readonly nodeId: string
    readonly field: 'assistantText'
  }
}
export type WorkflowToolNode = z.output<typeof toolNode>
export type WorkflowNextToolNode = z.output<typeof nextToolNode>
export type WorkflowAgentFromToolNode = z.output<typeof agentFromToolNode> & {
  readonly priority: number
}

export function workflowNodes(
  definition: WorkflowDefinition,
): readonly [
  WorkflowAgentNode | WorkflowToolNode,
  (WorkflowNextAgentNode | WorkflowNextToolNode | WorkflowAgentFromToolNode)?,
] {
  return 'nodes' in definition ? definition.nodes : [definition.node]
}

type WithOptionalPriority<T> = Omit<T, 'priority'> & {
  readonly priority?: number
}
type SubmitDefinitionIdentity = Pick<
  WorkflowDefinition,
  'workflowId' | 'revision'
>
export type WorkflowSingleSubmit = Omit<WorkflowRequest, 'definition'> & {
  readonly definition: SubmitDefinitionIdentity & {
    readonly node: WithOptionalPriority<WorkflowAgentNode>
  }
}
export type WorkflowSequentialSubmit = Omit<WorkflowRequest, 'definition'> & {
  readonly definition: SubmitDefinitionIdentity & {
    readonly nodes: readonly [
      WithOptionalPriority<WorkflowAgentNode>,
      WithOptionalPriority<WorkflowNextAgentNode> | WorkflowNextToolNode,
    ]
  }
}
export type WorkflowSequentialAgentSubmit = Omit<
  WorkflowRequest,
  'definition'
> & {
  readonly definition: SubmitDefinitionIdentity & {
    readonly nodes: readonly [
      WithOptionalPriority<WorkflowAgentNode>,
      WithOptionalPriority<WorkflowNextAgentNode>,
    ]
  }
}
export type WorkflowToolSubmit = Omit<WorkflowRequest, 'definition'> & {
  readonly definition: SubmitDefinitionIdentity & {
    readonly node: WorkflowToolNode
  }
}
export type WorkflowToolAgentSubmit = Omit<WorkflowRequest, 'definition'> & {
  readonly definition: SubmitDefinitionIdentity & {
    readonly nodes: readonly [
      WorkflowToolNode,
      WithOptionalPriority<WorkflowAgentFromToolNode>,
    ]
  }
}
export type WorkflowSubmit =
  | WorkflowSingleSubmit
  | WorkflowSequentialSubmit
  | WorkflowToolSubmit
  | WorkflowToolAgentSubmit
export type WorkflowStatus =
  | 'queued'
  | 'running'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface WorkflowReceipt extends WorkflowRunTarget {
  readonly workflowId: string
  readonly revision: string
  readonly createdAt: string
  readonly nodeId: string
  /** ToolTask 节点直接关联 Core Turn。 */
  readonly jobId: string | null
}

export interface WorkflowRunSnapshot extends WorkflowReceipt {
  readonly profileId: string
  readonly status: WorkflowStatus
  readonly node: WorkflowBoundNodeSnapshot | WorkflowToolNodeSnapshot
  /** 顺序定义按执行顺序返回两个节点。node 仍指向第一节点。 */
  readonly nodes?: readonly [
    WorkflowBoundNodeSnapshot | WorkflowToolNodeSnapshot,
    WorkflowNodeSnapshot | WorkflowToolNodeSnapshot,
  ]
}

export interface WorkflowInputCheckpoint {
  readonly jobSeq: number
  readonly turnId: string
  readonly itemId: string
  readonly itemSeq: number
}

export interface WorkflowToolOutputCheckpoint {
  readonly turnId: string
  readonly invocationId: string
  readonly invocationRevision: string
}

export interface WorkflowNodeSnapshot {
  readonly nodeId: string
  readonly kind: 'agent'
  readonly status: WorkflowStatus | 'waiting' | 'skipped'
  readonly jobId: string | null
  readonly jobSeq: number | null
  readonly turnId: string | null
  readonly failureCode: string | null
  /** 独立于 Workflow 根 Thread 的 Agent 执行目标。 */
  readonly threadId?: string
}

export interface WorkflowBoundNodeSnapshot extends WorkflowNodeSnapshot {
  readonly status: WorkflowStatus
  readonly jobId: string
  readonly jobSeq: number
  readonly inputCheckpoint?: WorkflowInputCheckpoint
  readonly toolOutputCheckpoint?: WorkflowToolOutputCheckpoint
}

export interface WorkflowToolNodeSnapshot {
  readonly nodeId: string
  readonly kind: 'tool-task'
  readonly status: WorkflowStatus | 'waiting' | 'skipped'
  readonly threadId: string
  readonly jobId: null
  readonly jobSeq: null
  readonly turnId: string | null
  readonly failureCode: string | null
  readonly inputCheckpoint?: WorkflowInputCheckpoint
  readonly conditionResult?: WorkflowConditionResult
}

export type WorkflowConditionResult = 'matched' | 'not_matched'
