import { isDeepStrictEqual } from 'node:util'
import { contextDigest } from '@browseros/harness-context/data'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import {
  activeToolDispatch,
  type ToolExecutorDependencies,
  toolBoundaryRejection,
} from '@browseros/harness-core/tools/tool-executor'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolInvocationIntent,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { InteractionAccess } from '@browseros/harness-interaction/api'
import { createInteractionService } from '@browseros/harness-interaction/service'
import {
  ASK_USER_QUESTION,
  offeredQuestionOption,
  QuestionPromptSchema,
  type QuestionSnapshot,
} from '@browseros/harness-protocol/domain/question'

export interface InteractionOptions extends InteractionAccess {
  readonly scopes: Pick<ScopeRegistry, 'register' | 'resolve'>
  /** Host 按固定执行授权显式开放人机提问。 */
  readonly canAsk: (context: ToolInvocationIntent['context']) => boolean
  readonly timeoutMs?: number
}

const ownerId = 'host:interaction'
const string = { type: 'string' } as const
const definition = {
  name: ASK_USER_QUESTION,
  description:
    '询问用户一个问题，提供两到三个带有不同短 ID 的选项，并等待用户选择一项。',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['question', 'options'],
    properties: {
      question: string,
      options: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['optionId', 'label'],
          properties: { optionId: string, label: string },
        },
      },
    },
  },
} as const
const outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['questionId', 'optionId', 'label'],
  properties: { questionId: string, optionId: string, label: string },
} as const

/** 复用正常 Tool Executor 核销，在实际调用中固定问答身份。 */
export function bindInteraction(
  options: InteractionOptions,
  dependencies: {
    readonly hostEpoch: string
    readonly persistence: HarnessPersistence
    readonly registry: Pick<ToolRegistry, 'register'>
    readonly now: () => number
    readonly scheduleDeadline: (at: number, onDue: () => void) => () => void
  },
) {
  const { hostEpoch, registry, now } = dependencies
  const { scopes } = options
  const timeoutMs = options.timeoutMs ?? 120_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
    throw new Error('Interaction 等待期限无效')
  const canAsk = options.canAsk.bind(options)
  const owner = createInteractionService({
    ...dependencies,
    resolveScope: options.resolveScope.bind(options),
  })
  let stopping = false
  const allowed = (context: ToolInvocationIntent['context']) =>
    !stopping &&
    context.hostEpoch === hostEpoch &&
    !context.authorization.readOnly &&
    canAsk(context) === true

  async function execute(
    intent: ToolInvocationIntent,
    signal: AbortSignal,
  ): Promise<ToolOutput> {
    const proof = activeToolDispatch(intent)
    const { origin, context } = intent
    const parsed = QuestionPromptSchema.safeParse(intent.arguments)
    if (
      !proof ||
      !parsed.success ||
      origin.source !== 'model' ||
      origin.lineage.type !== 'root' ||
      !allowed(context)
    )
      throw toolBoundaryRejection(intent, {
        status: 'failed',
        dispatch: 'dispatched',
        output: null,
        error: {
          code: 'question-unavailable',
          message: '提问参数或原执行授权无效',
        },
      })
    const { hostEpoch, principal, resources, authorization } = context
    const binding = {
      hostEpoch,
      principal,
      execution: origin.turn,
      resourceScopeId: resources.scopeId,
    }
    const live = scopes.resolve(binding)
    const current = () =>
      !!live &&
      !signal.aborted &&
      allowed(context) &&
      scopes.resolve(binding) === live &&
      activeToolDispatch(intent) === proof
    const { threadId, turnId, agentInstanceId } = origin.turn
    const createdAt = now()
    const snapshot: QuestionSnapshot = {
      questionId: crypto.randomUUID(),
      threadId,
      turnId,
      profileId: principal.profileId,
      itemId: origin.itemId,
      invocationId: intent.invocationId,
      prompt: parsed.data,
      expiresAt: proof.expiresAt,
      createdAt,
      updatedAt: createdAt,
      revision: 1,
      status: 'pending',
      answer: null,
    }
    const result = await owner.ask(
      {
        snapshot,
        hostEpoch,
        agentInstanceId,
        claimRevision: proof.snapshot.revision,
      },
      {
        hostEpoch,
        principal,
        access: 'write',
        authorization: {
          scopeId: authorization.scopeId,
          policyRevision: authorization.policyRevision,
        },
      },
      current,
      signal,
    )
    if (result.status !== 'answered')
      throw toolBoundaryRejection(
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
              error: {
                code: `question-${result.status}`,
                message:
                  result.status === 'expired' ? '问题已过期' : '问题等待已结束',
              },
            },
      )
    const selected = offeredQuestionOption(parsed.data, result.receipt.optionId)
    if (!selected || !current() || now() >= proof.expiresAt)
      throw new Error('原问答结果已无法交付')
    const value = {
      questionId: snapshot.questionId,
      optionId: selected.optionId,
      label: selected.label,
    }
    return {
      value,
      modelContent: [{ type: 'text', text: JSON.stringify(value) }],
      artifactIds: [],
      delegation: null,
      effects: { coverage: 'complete', resources: [] },
    }
  }
  // 发布问题是受 Policy 检查的显式写入，工具目录由原 Turn 装配选择。
  const effects = ['write'] as const
  const registration = registry.register(
    {
      toolName: definition.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
      outputSchema,
      ownerId,
      scopeId: ownerId,
      namespace: 'interaction',
      revision: '1',
      schemaVersion: 1,
      effects,
      requiredCapabilities: [],
      timeoutMs,
      concurrencyKey: null,
      idempotency: 'none',
    },
    { execute },
  )
  const reference = registration.descriptor.reference
  const contribution = {
    definition,
    source: {
      type: 'tool-definition' as const,
      toolName: definition.name,
      revision: reference.revision,
      digest: contextDigest(definition),
    },
  }
  return {
    service: owner.service,
    start: owner.start,
    drain: owner.drain,
    stop() {
      stopping = true
      owner.stop()
      registration.dispose()
    },
    bindTurnSetup(
      base: NativeLoopDriverDependencies['resolveTurnSetup'],
    ): NativeLoopDriverDependencies['resolveTurnSetup'] {
      return async (request, signal) => {
        const setup = await base(request, signal)
        signal.throwIfAborted()
        if (
          request.context.lineage.type !== 'root' ||
          !allowed(request.context) ||
          setup.assembly.tools.length >= setup.assembly.limits.maxTools ||
          (setup.assembly.tools.length > 0 &&
            setup.assembly.toolChoice === 'none')
        )
          return setup
        if (
          setup.toolReferences.some(
            (entry) => entry.toolName === definition.name,
          ) ||
          setup.assembly.tools.some(
            (entry) => entry.definition.name === definition.name,
          )
        )
          throw new Error('提问工具与已有贡献重名')
        return {
          ...setup,
          toolReferences: [...setup.toolReferences, reference],
          assembly: {
            ...setup.assembly,
            toolChoice: 'auto',
            tools: [...setup.assembly.tools, contribution],
          },
        }
      }
    },
    matches: (target: typeof reference) => isDeepStrictEqual(target, reference),
    resolveScope: ((context, origin) =>
      origin.source === 'model' &&
      origin.lineage.type === 'root' &&
      allowed(context)
        ? ownerId
        : undefined) satisfies ToolExecutorDependencies['resolveScope'],
    resolveAction: ((_registration, args, context) =>
      allowed(context) && QuestionPromptSchema.safeParse(args).success
        ? { effects, resources: [] }
        : undefined) satisfies ToolExecutorDependencies['resolveAction'],
  }
}
