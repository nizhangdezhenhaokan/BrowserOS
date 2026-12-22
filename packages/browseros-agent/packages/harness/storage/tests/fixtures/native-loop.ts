/** 源码联调和编译验收共用真实装配与可控模型、工具。 */

import type { DriverExecutionRequest } from '@browseros/harness-core-api/execution-driver'
import type {
  ModelEvent,
  ModelGenerationSettings,
  ModelPrepareRequest,
  ModelRequestSnapshot,
  ModelResult,
  ModelService,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import type { ToolDescriptor } from '@browseros/harness-core-api/ports/tool-executor'
import type { CoreBootstrapOptions } from '../../../boot/src/core-bootstrap'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import { createVerifyDispatchClaim } from '../../../boot/src/factories/verify-dispatch-claim'
import { contextDigest } from '../../../context/src/data'
import {
  CONTEXT_ASSEMBLY_REVISION,
  createContextService,
} from '../../../context/src/service'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import {
  createNativeLoopDriver,
  type NativeLoopDriverDependencies,
} from '../../../core/src/drivers/native-loop-driver'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import {
  createToolRegistry,
  type ToolImplementation,
  type ToolRegistrationDefinition,
} from '../../../core/src/tools/tool-registry'
import {
  checkSqliteStartup,
  coreOptions,
  scope,
  sqliteOptions,
} from './core-sqlite-harness'

const defaultDefinition = {
  name: 'echo-count',
  description: '返回原计数',
  inputSchema: { type: 'integer' },
} as const
const usage = {
  inputTokens: 30,
  outputTokens: 10,
  cacheReadInputTokens: null,
  reasoningOutputTokens: null,
} as const

export function reply(
  step: number,
  argumentsText = String(step),
  toolName: string = defaultDefinition.name,
  finalStep = 3,
): Extract<ModelResult, { status: 'completed' }> {
  const text = { type: 'text', text: `第 ${step} 步` } as const
  return {
    status: 'completed',
    finishReason: step < finalStep ? 'tool-calls' : 'stop',
    response: {
      role: 'assistant',
      content:
        step < finalStep
          ? [
              { type: 'reasoning', text: '内部推理' },
              text,
              {
                type: 'tool-call',
                modelCallId: `proposal-${step}`,
                toolName,
                argumentsText,
              },
            ]
          : [text],
    },
    usage,
    providerRequestId: null,
    error: null,
  }
}

export function modelFixture(
  options: {
    readonly onExecute?: (
      snapshot: ModelRequestSnapshot,
      prepare: ModelPrepareRequest,
    ) => void
    readonly finished?: Promise<void>
    readonly onFirstText?: () => void
    readonly firstTextGate?: Promise<void>
    readonly lastText?: string
    readonly finalText?: (request: ModelPrepareRequest) => string | undefined
    readonly argumentsText?: (
      step: number,
      request: ModelPrepareRequest,
    ) => string
    // Windows 独立 Host 以同一模型夹具验证原生与出站工具。
    readonly toolName?:
      | string
      | ((step: number, request: ModelPrepareRequest) => string)
    readonly finalStep?: number | ((request: ModelPrepareRequest) => number)
    readonly beforeStep?: (
      step: number,
      request: ModelPrepareRequest,
    ) => Promise<void> | undefined
  } = {},
) {
  const requests: ModelRequestSnapshot[] = []
  const prepare: ModelService['prepare'] = async (request) => {
    const execute: PreparedModelCall['execute'] = (snapshot) => {
      requests.push(snapshot)
      options.onExecute?.(snapshot, request)
      const { purpose } = snapshot.call
      if (purpose.type !== 'step') throw new Error('测试期待普通模型步骤')
      const base = reply(
        purpose.step,
        options.argumentsText?.(purpose.step, request),
        typeof options.toolName === 'function'
          ? options.toolName(purpose.step, request)
          : options.toolName,
        typeof options.finalStep === 'function'
          ? options.finalStep(request)
          : options.finalStep,
      )
      const finalText = options.finalText?.(request)
      const result =
        finalText !== undefined
          ? {
              ...base,
              response: {
                role: 'assistant' as const,
                content: [{ type: 'text' as const, text: finalText }],
              },
            }
          : options.lastText && purpose.step === 3
            ? ({
                ...base,
                response: {
                  role: 'assistant',
                  content: [
                    { type: 'text', text: options.lastText.slice(0, 2) },
                    { type: 'text', text: options.lastText.slice(2) },
                  ],
                },
              } as const)
            : base
      return {
        events: (async function* (): AsyncGenerator<ModelEvent> {
          await options.beforeStep?.(purpose.step, request)
          for (const [index, part] of result.response.content.entries()) {
            if (
              options.firstTextGate &&
              purpose.step === 1 &&
              part.type === 'text'
            ) {
              yield {
                type: 'part/started',
                index,
                part: { type: 'text', text: '' },
              }
              yield { type: 'part/delta', index, delta: part.text }
              options.onFirstText?.()
              await options.firstTextGate
            } else if (options.lastText && purpose.step === 3 && index === 0) {
              yield {
                type: 'part/started',
                index,
                part: { type: 'text', text: options.lastText.slice(0, 1) },
              }
            } else yield { type: 'part/started', index, part }
          }
          if (options.lastText && purpose.step === 3) {
            // 第二块先有内容，第一块稍后追加。最终正文仍按模型块序排列。
            yield {
              type: 'part/delta',
              index: 0,
              delta: options.lastText.slice(1, 2),
            }
          }
          yield { type: 'settled', result }
        })(),
        finished:
          options.finished ??
          (purpose.step === 1 ? options.firstTextGate : undefined) ??
          Promise.resolve(),
      }
    }
    return {
      configuration: {
        model: request.model,
        settings: request.settings,
        adapterId: 'fake-loop',
        adapterRevision: '1',
        capabilities: {
          contextWindowTokens: 4096,
          maxOutputTokens: 256,
          reasoning: true,
          toolCalls: true,
        },
      },
      execute,
      dispose: async () => {},
    }
  }
  return { prepare, requests }
}

export function loopFixture(
  path: string,
  model: ModelService,
  webSocket = false,
  beforeHistory?: () => Promise<void>,
  host = 'native-loop-sqlite',
  toolRegistration: 'static' | 'plugin' = 'static',
  tool?: ToolImplementation & { readonly stableKey?: string } & Pick<
      ToolRegistrationDefinition,
      'inputSchema'
    > &
    Partial<
      Pick<
        ToolRegistrationDefinition,
        'effects' | 'toolName' | 'description' | 'outputSchema' | 'timeoutMs'
      >
    >,
  /** 真实 Provider 冒烟使用明确的生成设置和低输出预算。 */
  modelSettings?: ModelGenerationSettings,
  /** Provider 装配可传入与凭据解析共用的执行作用域。 */
  scopes = createScopeRegistry(host),
  /** 注入领域自己的 Turn 装配，复用夹具 Driver、工具和上下文限制。 */
  bindTurnSetup?: (
    base: NativeLoopDriverDependencies['resolveTurnSetup'],
    descriptor: ToolDescriptor,
  ) => NativeLoopDriverDependencies['resolveTurnSetup'],
  // 原生目录联调要与 Host 共用原注册表和原执行作用域。
  registry = createToolRegistry(),
) {
  // 模型提议与实际注册使用相同输入 Schema，允许联调注入特定工具行为。
  const definition = {
    name: tool?.toolName ?? defaultDefinition.name,
    description: tool?.description ?? defaultDefinition.description,
    inputSchema: tool?.inputSchema ?? defaultDefinition.inputSchema,
  }
  const core = coreOptions(host)
  const own = scope(host, 'read')
  const guest = { profileId: 'guest-profile', subjectId: 'guest-subject' }
  const callerAccess = webSocket
    ? createCallerAccess(
        host,
        async ({ caller: incoming, access, operation }) => {
          if (operation.method === 'history/read') await beforeHistory?.()
          const identity =
            incoming.type === 'connection'
              ? incoming.session
              : incoming.principal
          const matches = (principal: typeof guest) =>
            identity.profileId === principal.profileId &&
            identity.subjectId === principal.subjectId
          return matches(own.principal) || (access === 'read' && matches(guest))
            ? { allowed: true, authorization: own.authorization }
            : { allowed: false }
        },
      )
    : core.callerAccess
  const {
    hostEpoch: _host,
    projector: _projector,
    now: _now,
    ...storage
  } = sqliteOptions(path, host)
  const effects = tool?.effects ?? (['read'] as const)
  const values: number[] = []
  const toolDefinition: ToolRegistrationDefinition = {
    toolName: definition.name,
    revision: 'echo-v1',
    scopeId: 'native-tools',
    namespace: 'test',
    ownerId: 'test-owner',
    schemaVersion: 1,
    description: definition.description,
    inputSchema: definition.inputSchema,
    outputSchema: tool?.outputSchema ?? { type: 'integer' },
    effects,
    requiredCapabilities: [],
    timeoutMs: tool?.timeoutMs ?? 10_000,
    concurrencyKey: null,
    idempotency: 'none',
  }
  const toolImplementation: ToolImplementation = tool ?? {
    async execute(intent) {
      const value = intent.arguments
      if (typeof value !== 'number') throw new Error('工具期待整数')
      values.push(value)
      return {
        value,
        modelContent: [{ type: 'text', text: `真实反馈 ${value}` }],
        artifactIds: [],
        delegation: null,
        effects: { coverage: 'complete', resources: [] },
      }
    },
  }
  if (toolRegistration === 'static')
    registry.register(toolDefinition, toolImplementation, tool?.stableKey)
  // 两种装配共享工具内容；插件注册由 Core 构造前的 Fiber 持有。
  let registered: ReturnType<typeof registry.find>
  function toolReference() {
    if (!registered) throw new Error('Core 构造前必须注册测试工具')
    return registered.reference
  }
  const readyDriver =
    Promise.withResolvers<ReturnType<typeof createNativeLoopDriver>>()
  const accepted =
    Promise.withResolvers<DriverExecutionRequest<'native-loop'>>()
  const expiresAt = Date.now() + 30_000
  // 基础夹具使用固定模型，目录联调在外层显式发布。
  const options: CoreBootstrapOptions & { core: { modelCatalog?: never } } = {
    hostEpoch: host,
    storage: {
      ...storage,
      async resolveAccess(input, options) {
        // 第二个 Profile 可以使用自己的只读 SQLite 范围，用于验证真实行过滤。
        if (
          webSocket &&
          input.access === 'read' &&
          input.principal.profileId === guest.profileId &&
          input.principal.subjectId === guest.subjectId
        )
          return { type: 'profile' }
        return storage.resolveAccess(input, options)
      },
    },
    core: {
      ...core,
      limits: {
        ...core.limits,
        maxAssistantTextLength: webSocket
          ? 8192
          : core.limits.maxAssistantTextLength,
      },
      callerAccess,
      scopeRegistry: scopes,
      checkStartup: checkSqliteStartup,
    },
    tools: {
      readCurrent: createReadCurrentToolPolicy({
        hostEpoch: host,
        scopes,
        now: core.clock.now,
        async readOwnerPolicy(_live, request) {
          // Fixture 只授权当前工具的显式效果，Boot 仍核对活跃作用域和最终 intent。
          if (
            request.intent.descriptor.reference.registrationId !==
            toolReference().registrationId
          )
            return null
          return {
            binding: request.binding,
            policyRevision: request.intent.context.authorization.policyRevision,
            active: true,
            expiresAt: null,
            limits: {
              readOnly: effects.every((effect) => effect === 'read'),
              effects,
              capabilities: [],
            },
            resourceGrants: [],
            approval:
              webSocket && request.intent.arguments === 1
                ? {
                    reason: '确认第一次计数',
                    argumentsSummary: '计数 1',
                    resourceScopeSummary: '只读测试工具',
                    expiresAt,
                  }
                : null,
          }
        },
      }),
      ledger: {
        async resolveAccess(input, request) {
          if (
            (!webSocket && input.type !== 'internal') ||
            input.hostEpoch !== host
          )
            throw new Error('工具测试需要原 Host 主体')
          const { profileId, subjectId } =
            input.type === 'internal' ? input.principal : input.session
          return {
            ...scope(host, request.method === 'tool/read' ? 'read' : 'write'),
            principal: { profileId, subjectId },
          }
        },
        verifyDispatchClaim: createVerifyDispatchClaim(scopes),
      },
      executor: {
        registry,
        resolveScope: () => 'native-tools',
        resolveAction: () => ({ effects, resources: [] }),
      },
      notifyApproval: () => {},
      createDrivers(
        executor,
        persistence,
        observability,
        stepHooks,
        bindExpertTaskSetup,
        resolvePreset,
      ) {
        registered = registry.find(
          toolDefinition.scopeId,
          toolDefinition.toolName,
        )
        toolReference()
        const descriptor = registered
        if (!descriptor) throw new Error('缺少工具描述')
        // 保留原默认准备，领域只在显式装配时补充贡献。
        const configureSetup = (
          base: NativeLoopDriverDependencies['resolveTurnSetup'],
        ) => {
          const setup = bindTurnSetup ? bindTurnSetup(base, descriptor) : base
          return bindExpertTaskSetup?.(setup) ?? setup
        }
        const driver = createNativeLoopDriver({
          // 使用 Boot 给出的同一观察面连接模型账本。
          observability,
          ...(stepHooks ? { stepHooks } : {}),
          ...(resolvePreset ? { resolvePreset } : {}),
          executor,
          persistence,
          model,
          clock: core.clock,
          nextId: (kind) => `${kind}-${crypto.randomUUID()}`,
          nextItemId: core.ids.nextItemId,
          context: createContextService({
            now: core.clock.now,
            scheduleDeadline: core.scheduleDeadline,
            estimateTokens: async () => ({
              estimatorId: 'fake-loop',
              estimatorRevision: '1',
              estimatedTokens: 64,
              upperBoundTokens: 96,
            }),
          }),
          resolveTurnSetup: configureSetup((request) => {
            accepted.resolve(request)
            const reference = toolReference()
            return {
              settings: modelSettings ?? {
                maxOutputTokens: 64,
                temperature: null,
                reasoningEffort: null,
                stop: [],
              },
              modelLimits: {
                maxRequestBytes: 8192,
                maxStreamBytes: webSocket ? 32768 : 8192,
                maxParts: 16,
              },
              maxHistoryRecords: 32,
              assembly: {
                assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
                instructions: [],
                data: [],
                tools: [
                  {
                    definition,
                    source: {
                      type: 'tool-definition',
                      toolName: reference.toolName,
                      revision: reference.revision,
                      digest: contextDigest(definition),
                    },
                  },
                ],
                toolChoice: 'auto',
                limits: {
                  maxInputTokens: 1024,
                  maxInputBytes: 8192,
                  maxMessages: 16,
                  maxTools: 1,
                  maxInstructionParts: resolvePreset ? 1 : 0,
                  maxMetadataBytes: 8192,
                },
              },
              toolReferences: [reference],
              toolLimits: {
                maxArgumentsBytes: 64,
                maxResultBytes: 1024,
                maxModelContentBytes: 256,
                maxArtifacts: 0,
                maxResourceEffects: 0,
              },
            }
          }),
        })
        readyDriver.resolve(driver)
        return [driver]
      },
    },
  }
  return {
    options,
    scopes,
    own: own.principal,
    guest,
    values,
    tool: {
      registry,
      definition: toolDefinition,
      implementation: toolImplementation,
    },
    driver: readyDriver.promise,
    accepted: accepted.promise,
  }
}
