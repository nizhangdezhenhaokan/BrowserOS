import type { SkillVersionReference } from '@browseros/harness-core-api/configuration'
import { SKILL_ID_PATTERN } from '@browseros/harness-core-api/configuration-data'
import type { ExecutionResourceReference } from '@browseros/harness-core-api/execution-context'
import type {
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import { type SkillCatalog, SkillReadError } from '../registry'

export const LOAD_SKILL = 'load_skill'
export const SKILL_RESOURCE_NAMESPACE = 'harness-skill'
const effects = ['read'] as const
const resourceIdPattern = /^([^:]+):([a-f0-9]{64}):([a-f0-9]{64})$/

/** 同一个非秘密资源 ID 同时绑定目录版本、读取权和账本记录。 */
export function skillResource(
  reference: SkillVersionReference,
): ExecutionResourceReference {
  return {
    namespace: SKILL_RESOURCE_NAMESPACE,
    resourceId: `${reference.skillId}:${reference.revision}:${reference.digest}`,
  }
}

function boundSkill(
  args: ToolInvocationIntent['arguments'],
  context: ToolInvocationIntent['context'],
) {
  const id =
    args && typeof args === 'object' && 'id' in args ? args.id : undefined
  if (typeof id !== 'string' || !SKILL_ID_PATTERN.test(id)) return
  const resource = context.resources.references.find(
    (ref) =>
      ref.namespace === SKILL_RESOURCE_NAMESPACE &&
      ref.resourceId.startsWith(`${id}:`),
  )
  const match = resource && resourceIdPattern.exec(resource.resourceId)
  const revision = match?.[2]
  const digest = match?.[3]
  if (resource && revision && digest)
    return { resource, reference: { skillId: id, revision, digest } }
  return undefined
}

type Rejection = Extract<
  ToolInvocationOutcome,
  { status: 'failed' | 'cancelled' }
>

export function createLoadSkillTool(options: {
  readonly catalog: Pick<SkillCatalog, 'load'>
  readonly captureOwner: (
    intent: ToolInvocationIntent,
  ) => (() => boolean) | undefined
  readonly reportRejection: (
    intent: ToolInvocationIntent,
    outcome: Rejection,
  ) => Error
}) {
  const { catalog, captureOwner, reportRejection } = options
  return Object.freeze({
    toolName: LOAD_SKILL,
    description: '按目录中提供的 id 加载本轮可用的只读技能说明。',
    effects,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: { id: { type: 'string' } },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['skillId', 'revision', 'digest'],
      properties: {
        skillId: { type: 'string' },
        revision: { type: 'string' },
        digest: { type: 'string' },
      },
    },
    /** 根据最终参数选择接纳时已有的资源，任何字符串都不会成为文件路径。 */
    resolveAction(
      args: ToolInvocationIntent['arguments'],
      context: ToolInvocationIntent['context'],
    ) {
      const target = boundSkill(args, context)
      return target ? { effects, resources: [target.resource] } : undefined
    },
    async execute(
      intent: ToolInvocationIntent,
      signal: AbortSignal,
    ): Promise<ToolOutput> {
      try {
        const target = boundSkill(intent.arguments, intent.context)
        const current = captureOwner(intent)
        if (
          !target ||
          !current ||
          intent.effects.length !== 1 ||
          intent.effects[0] !== 'read' ||
          intent.resources.length !== 1 ||
          intent.resources[0]?.namespace !== target.resource.namespace ||
          intent.resources[0]?.resourceId !== target.resource.resourceId
        )
          throw new SkillReadError('unavailable')
        const assertOwner = () => {
          if (signal.aborted) throw new SkillReadError('cancelled')
          if (!current()) throw new SkillReadError('unavailable')
        }
        const { principal, authorization } = intent.context
        const loaded = await catalog.load(
          { principal, authorization },
          target.reference,
          assertOwner,
        )
        const output: ToolOutput = {
          value: target.reference,
          modelContent: [{ type: 'text', text: loaded.body }],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'complete', resources: [] },
        }
        // 同时满足私有完整输出与模型反馈的原执行限额。
        if (
          Buffer.byteLength(JSON.stringify(output)) >
            intent.limits.maxResultBytes ||
          Buffer.byteLength(JSON.stringify(output.modelContent)) >
            intent.limits.maxModelContentBytes
        )
          throw new SkillReadError('too-large')
        // 异步加载交还后，交付正文前复核同一个原目录项和调用。
        loaded.assertCurrent()
        return output
      } catch (error) {
        const code =
          error instanceof SkillReadError ? error.code : 'unavailable'
        throw reportRejection(
          intent,
          signal.aborted || code === 'cancelled'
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
                error: { code: `skill-${code}`, message: '技能版本无法读取' },
              },
        )
      }
    },
  })
}
