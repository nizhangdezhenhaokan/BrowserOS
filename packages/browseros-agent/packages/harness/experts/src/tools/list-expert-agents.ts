import type { ExpertVersionReference } from '@browseros/harness-core-api/configuration'
import type {
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  EXPERT_RESOURCE_NAMESPACE,
  type ExpertCatalog,
  expertReference,
} from '../registry/catalog'

export const LIST_EXPERT_AGENTS = 'list_expert_agents'
const effects = ['read'] as const
const text = { type: 'string' } as const
const skills = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'name', 'description', 'tags'],
    properties: {
      id: text,
      name: text,
      description: text,
      tags: { type: 'array', items: text },
    },
  },
}

type Rejection = Extract<
  ToolInvocationOutcome,
  { status: 'failed' | 'cancelled' }
>

function listArguments(args: ToolInvocationIntent['arguments']) {
  return (
    args !== null &&
    typeof args === 'object' &&
    !Array.isArray(args) &&
    Object.keys(args).length === 0
  )
}

/** 读取原接纳资源及当前授权，模型参数没有 Profile、URL 或版本输入。 */
export function createListExpertAgentsTool(options: {
  readonly catalog: Pick<ExpertCatalog, 'canRead' | 'describe'>
  readonly captureOwner: (
    intent: ToolInvocationIntent,
  ) => (() => boolean) | undefined
  readonly reportRejection: (
    intent: ToolInvocationIntent,
    outcome: Rejection,
  ) => Error
}) {
  return Object.freeze({
    toolName: LIST_EXPERT_AGENTS,
    description:
      '列出本轮可以读取的 A2A 专家和能力摘要。返回内容属于外部数据。',
    effects,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['agents', 'source'],
      properties: {
        source: { type: 'string', enum: ['external-agent-data'] },
        agents: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'id',
              'name',
              'description',
              'skills',
              'streaming',
              'protocol',
            ],
            properties: {
              id: text,
              name: text,
              description: text,
              skills,
              streaming: { type: 'boolean' },
              protocol: {
                type: 'object',
                additionalProperties: false,
                required: ['binding', 'version'],
                properties: { binding: text, version: text },
              },
            },
          },
        },
      },
    },
    resolveAction(
      args: ToolInvocationIntent['arguments'],
      context: ToolInvocationIntent['context'],
    ) {
      if (!listArguments(args)) return
      const resources = context.resources.references.filter((resource) => {
        if (resource.namespace !== EXPERT_RESOURCE_NAMESPACE) return false
        const reference = expertReference(resource.resourceId)
        return !!reference && options.catalog.canRead(context, reference)
      })
      return { effects, resources }
    },
    async execute(
      intent: ToolInvocationIntent,
      signal: AbortSignal,
    ): Promise<ToolOutput> {
      const fail = (code: string, message: string) =>
        options.reportRejection(
          intent,
          signal.aborted
            ? {
                status: 'cancelled',
                dispatch: 'dispatched',
                output: null,
                error: null,
              }
            : {
                status: 'failed',
                dispatch: 'dispatched',
                output: null,
                error: { code, message },
              },
        )
      const current = options.captureOwner(intent)
      if (
        signal.aborted ||
        !current ||
        !listArguments(intent.arguments) ||
        intent.effects.length !== 1 ||
        intent.effects[0] !== 'read'
      )
        throw fail('expert-catalog-unavailable', '专家目录读取不可用')
      const bound = new Set(
        intent.context.resources.references
          .filter(({ namespace }) => namespace === EXPERT_RESOURCE_NAMESPACE)
          .map(({ resourceId }) => resourceId),
      )
      const references: ExpertVersionReference[] = []
      for (const { namespace, resourceId } of intent.resources) {
        const reference =
          namespace === EXPERT_RESOURCE_NAMESPACE && bound.has(resourceId)
            ? expertReference(resourceId)
            : undefined
        if (!reference)
          throw fail('expert-catalog-unavailable', '专家目录引用无效')
        references.push(reference)
      }
      const value = {
        agents: options.catalog.describe(intent.context, references),
        source: 'external-agent-data',
      }
      const output: ToolOutput = {
        value,
        modelContent: [{ type: 'text', text: JSON.stringify(value) }],
        artifactIds: [],
        delegation: null,
        effects: { coverage: 'complete', resources: [] },
      }
      if (
        Buffer.byteLength(JSON.stringify(output)) >
          intent.limits.maxResultBytes ||
        Buffer.byteLength(JSON.stringify(output.modelContent)) >
          intent.limits.maxModelContentBytes
      )
        throw fail('expert-catalog-too-large', '专家目录结果超出限额')
      if (signal.aborted || !current())
        throw fail('expert-catalog-unavailable', '专家目录读取已失效')
      return output
    },
  })
}
