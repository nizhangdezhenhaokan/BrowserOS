/** 仅由 tsc 检查模型消费者；不执行拒绝样例，不证明真实网络、一次性派发或清理。 */

import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  ModelAssistantMessage,
  ModelCallIdentity,
  ModelCapabilities,
  ModelConfigurationSnapshot,
  ModelEvent,
  ModelFailure,
  ModelGenerationSettings,
  ModelInput,
  ModelMessage,
  ModelPrepareRequest,
  ModelReasoningPart,
  ModelRequestSnapshot,
  ModelResult,
  ModelRun,
  ModelService,
  ModelTextPart,
  ModelToolCallPart,
  ModelToolDefinition,
  ModelUsage,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import type {
  ToolCallItemPayload,
  ToolInvocationStatus,
} from '@browseros/harness-protocol/app/item'
import type {
  TurnError,
  TurnInputItem,
} from '@browseros/harness-protocol/app/turn'
import { model } from './configuration.types'
import { rootContext } from './execution-context.types'

/** 双向检查接口派生，避免在模型端口重建已有协议字段。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 编译时必须满足的协议复用关系。 */
type Assert<T extends true> = T

/** 检查文字、工具身份、终结反馈及上下文选择仍与已有契约保持一致。 */
export type ContractCoverage = [
  Assert<
    Same<ModelTextPart, Readonly<Extract<TurnInputItem, { type: 'text' }>>>
  >,
  Assert<Same<ModelToolCallPart['toolName'], ToolCallItemPayload['toolName']>>,
  Assert<
    Same<
      Extract<ModelMessage, { role: 'tool' }>['invocationId'],
      ToolCallItemPayload['invocationId']
    >
  >,
  Assert<
    Same<
      Extract<ModelMessage, { role: 'tool' }>['status'],
      Extract<
        ToolInvocationStatus,
        'succeeded' | 'failed' | 'cancelled' | 'indeterminate'
      >
    >
  >,
  Assert<Same<ModelConfigurationSnapshot['model'], ModelSelectionReference>>,
  Assert<Same<ModelPrepareRequest['context'], TurnExecutionContext>>,
  Assert<Same<Pick<ModelFailure, 'code' | 'message'>, Readonly<TurnError>>>,
  Assert<Same<ReturnType<PreparedModelCall['execute']>, ModelRun>>,
  Assert<Same<ModelResult['status'], 'completed' | 'failed' | 'cancelled'>>,
]

/** 每次调用有明确生成设置，不能通过未解析的 undefined 等待派发时选择默认值。 */
export const settings: ModelGenerationSettings = {
  maxOutputTokens: 512,
  temperature: null,
  reasoningEffort: null,
  stop: [],
}

/** 能力未知保留 null，而非伪造一个无限上下文。 */
export const capabilities: ModelCapabilities = {
  contextWindowTokens: 8192,
  maxOutputTokens: null,
  toolCalls: true,
  reasoning: true,
}

/** 本地快照同时固定 Provider 配置版本与适配器注册版本。 */
export const configuration: ModelConfigurationSnapshot = {
  model,
  adapterId: 'fake-model',
  adapterRevision: 'registration-1',
  settings,
  capabilities,
}

/** Core 模型请求、step 和 attempt 分开记录。 */
export const call: ModelCallIdentity = {
  modelRequestId: 'model-request-1',
  attempt: 1,
  purpose: { type: 'step', step: 1 },
}

/** 模型工具 call id 与实际 invocationId 各自保留，不相互替代。 */
export const toolCall: ModelToolCallPart = {
  type: 'tool-call',
  modelCallId: 'provider-call-1',
  toolName: 'tabs',
  argumentsText: '{"operation":"list"}',
}

/** 内部 reasoning 明确分块，不合并到公共可展示文本。 */
export const reasoning: ModelReasoningPart = {
  type: 'reasoning',
  text: '内部推理样例',
}

/** 工具 schema 只有 JSON 数据，不授予执行能力。 */
export const tool: ModelToolDefinition = {
  name: 'tabs',
  description: '列出当前可访问的标签页',
  inputSchema: {
    type: 'object',
    properties: { operation: { type: 'string', enum: ['list'] } },
    required: ['operation'],
    additionalProperties: false,
  },
}

/** 正常历史覆盖三个角色、未知工具结果及内部 reasoning。 */
export const input: ModelInput = {
  instructions: [{ type: 'text', text: '按实际观察回答' }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: '查看标签页' }] },
    { role: 'assistant', content: [reasoning, toolCall] },
    {
      role: 'tool',
      modelCallId: toolCall.modelCallId,
      invocationId: 'invocation-1',
      status: 'indeterminate',
      content: [{ type: 'text', text: '调用结果未知，尚未确认' }],
    },
  ],
  tools: [tool],
  toolChoice: 'auto',
}

/** 用独立信号监督本 attempt，不能将其取消变成整个 Turn 的取消。 */
export const preparation: ModelPrepareRequest = {
  context: rootContext,
  call,
  model,
  settings,
  signal: new AbortController().signal,
}

/** 单独的压缩请求仍携带同一 Turn 上下文，不启动另一个 Agent 或工具循环。 */
export const compaction: ModelPrepareRequest = {
  ...preparation,
  call: {
    modelRequestId: 'compaction-request-1',
    attempt: 1,
    purpose: { type: 'compaction' },
  },
  signal: new AbortController().signal,
}

/** 最终记录只包含稳定数据，不将 signal 和模型句柄写入快照。 */
export const request: ModelRequestSnapshot = { call, configuration, input }

/** 所有用量显式给出；未知不默认成零，子集不重复加到总量。 */
export const usage: ModelUsage = {
  inputTokens: 200,
  outputTokens: null,
  cacheReadInputTokens: 80,
  reasoningOutputTokens: null,
}

/** 模型正常结束只是本次回复完成，未声明 Turn 已经结算。 */
export const response: ModelAssistantMessage = {
  role: 'assistant',
  content: [{ type: 'text', text: '结果仍待核对' }],
}

/** 用例模型只报告一个文本块和一个明确结果。 */
export const completed: ModelResult = {
  status: 'completed',
  finishReason: 'stop',
  response,
  usage,
  providerRequestId: null,
  error: null,
}

/** 正常结束原因与失败/取消分支均可表示；失败保留已观察内容及已知用量。 */
export const results: readonly ModelResult[] = [
  completed,
  {
    ...completed,
    finishReason: 'tool-calls',
    response: { role: 'assistant', content: [toolCall] },
  },
  { ...completed, finishReason: 'length' },
  { ...completed, finishReason: 'content-filter' },
  {
    status: 'failed',
    response,
    usage,
    providerRequestId: 'remote-request-1',
    error: {
      code: 'MODEL_UNAVAILABLE',
      message: '模型暂不可用',
      retryAfterMs: 1000,
    },
  },
  {
    status: 'cancelled',
    response,
    usage,
    providerRequestId: null,
    error: null,
  },
]

/** 按 role 收窄后可直接访问真实工具关联，无需断言成公共 Item。 */
export function inspectMessage(message: ModelMessage): string {
  switch (message.role) {
    case 'user':
      return message.content.map((part) => part.text).join('')
    case 'assistant':
      return message.content.map((part) => part.type).join(',')
    case 'tool':
      return `${message.modelCallId}:${message.invocationId}:${message.status}`
  }
}

/** 进展和结果可以穷尽收窄，不把 reasoning 或原始错误透传给 Client。 */
export function inspectEvent(event: ModelEvent): string {
  switch (event.type) {
    case 'part/started':
      return event.part.type
    case 'part/delta':
      return String(event.index)
    case 'settled':
      switch (event.result.status) {
        case 'completed':
          return event.result.finishReason
        case 'failed':
          return event.result.error.code
        case 'cancelled':
          return 'cancelled'
      }
  }
}

/** 只证明实现签名可满足端口，不模拟注册固定、单次消费、取消、预算或真实资源。 */
export const service: ModelService = {
  prepare: async (options): Promise<PreparedModelCall> => {
    // 样例读取已有执行身份；真实服务仍需核对授权及两种信号。
    void options.context.execution.turnId
    return {
      configuration,
      execute: (snapshot): ModelRun => {
        // 实际实现必须比较快照身份/配置并执行一次性派发，本样例仅检查参数类型。
        void snapshot.call.attempt
        return {
          events: (async function* (): AsyncIterable<ModelEvent> {
            yield { type: 'part/started', index: 0, part: response.content[0] }
            yield { type: 'settled', result: completed }
          })(),
          // 没有实际活动，因此这里不提供真实退出时机的证据。
          finished: Promise.resolve(),
        }
      },
      dispose: async () => {
        // 样例没有资源；真实实现需要释放这一个准备/执行句柄。
      },
    }
  },
}

/** 调用者可以记录完整数据后派发；仍须自行监督双通道并在收尾时释放 prepared。 */
export function startPrepared(prepared: PreparedModelCall): ModelRun {
  const snapshot: ModelRequestSnapshot = {
    call,
    configuration: prepared.configuration,
    input,
  }
  return prepared.execute(snapshot)
}

/** 身份、模型选择及取消不允许被松散参数或另一类执行身份取代。 */
export function rejectPreparation(): void {
  // @ts-expect-error 必须提供本 attempt 的独立信号。
  const missingSignal: ModelPrepareRequest = {
    context: rootContext,
    call,
    model,
    settings,
  }
  const bareSignal = { ...preparation, signal: new AbortController() }
  // @ts-expect-error 只能传 signal，不能传取消控制器。
  const wrongSignal: ModelPrepareRequest = bareSignal
  const caller = { ...preparation, context: rootContext.principal }
  // @ts-expect-error 只有主体还不是已接纳的 Turn 上下文。
  const wrongContext: ModelPrepareRequest = caller
  const acp = { ...preparation, model: { agentId: 'acp-1', revision: '1' } }
  // @ts-expect-error ACP Agent 不能冒充本地单步模型选择。
  const wrongModel: ModelPrepareRequest = acp
  const omittedPurpose = { modelRequestId: 'request-1', attempt: 1 }
  // @ts-expect-error 普通 step 与压缩用途必须显式区分。
  const noPurpose: ModelCallIdentity = omittedPurpose
  const unknownPurpose = { ...call, purpose: { type: 'workflow' } }
  // @ts-expect-error 不允许未知用途绕开 Core 的请求监督。
  const wrongPurpose: ModelCallIdentity = unknownPurpose
  const stringAttempt = { ...call, attempt: '1' }
  // @ts-expect-error attempt 不使用字符串或不透明游标。
  const wrongAttempt: ModelCallIdentity = stringAttempt
  // @ts-expect-error step 用途不能省略 step 身份。
  const noStep: ModelCallIdentity['purpose'] = { type: 'step' }
  // @ts-expect-error 准备不能携带通用服务容器或原生网关。
  service.prepare({ ...preparation, container: {} })
  // @ts-expect-error 模型服务不提供自动重试循环入口。
  service.retry(preparation)
  void [
    missingSignal,
    wrongSignal,
    wrongContext,
    wrongModel,
    noPurpose,
    wrongPurpose,
    wrongAttempt,
    noStep,
  ]
}

/** 消息严格区分角色、原始参数与工具实际调用状态。 */
export function rejectMessages(): void {
  // @ts-expect-error 公共首期文本 DTO 不接收图片。
  const image: ModelTextPart = { type: 'image', text: 'url' }
  const parsedArguments = { ...toolCall, argumentsText: { operation: 'list' } }
  // @ts-expect-error 模型原始参数尚未完成 JSON/Schema 校验，不能用对象掩盖。
  const wrongArguments: ModelToolCallPart = parsedArguments
  const proposedInvocation: ModelToolCallPart = {
    ...toolCall,
    // @ts-expect-error 工具提议没有实际派发的 invocationId。
    invocationId: 'invocation-1',
  }
  const toolFeedback = {
    role: 'tool' as const,
    modelCallId: 'call-1',
    status: 'succeeded' as const,
    content: [],
  }
  // @ts-expect-error 实际工具反馈必须保留真实 invocationId。
  const missingInvocation: ModelMessage = toolFeedback
  const dispatched = {
    ...toolFeedback,
    invocationId: 'invocation-1',
    status: 'dispatched' as const,
  }
  // @ts-expect-error 在途状态不是已取得的工具反馈。
  const premature: ModelMessage = dispatched
  const invalidRole = { role: 'system', content: [] }
  // @ts-expect-error 系统指令独立组装，不能伪装成历史角色。
  const systemMessage: ModelMessage = invalidRole
  const userTool = { role: 'user' as const, content: [toolCall] }
  // @ts-expect-error 用户内容不能伪造工具提议。
  const forgedCall: ModelMessage = userTool
  const assistantToolResult = {
    role: 'assistant' as const,
    content: [{ type: 'tool-result', text: 'ok' }],
  }
  // @ts-expect-error 工具反馈不能混入助手内容。
  const forgedResult: ModelAssistantMessage = assistantToolResult
  const opaqueReasoning = { type: 'encrypted-reasoning', text: 'opaque' }
  // @ts-expect-error 不把未支持的推理状态当成已支持的明文 reasoning。
  const unsupported: ModelReasoningPart = opaqueReasoning
  const publicItems = {
    ...input,
    messages: [
      { type: 'assistant_message', text: '摘要', status: 'completed' },
    ],
  }
  // @ts-expect-error 公共 Item 摘要不能充当完整模型历史。
  const summaries: ModelInput = publicItems
  const arbitraryChoice = { ...input, toolChoice: 'provider-default' }
  // @ts-expect-error 工具选择不能留给适配器在派发时临时改写。
  const wrongChoice: ModelInput = arbitraryChoice
  void [
    image,
    wrongArguments,
    proposedInvocation,
    missingInvocation,
    premature,
    systemMessage,
    forgedCall,
    forgedResult,
    unsupported,
    summaries,
    wrongChoice,
  ]
}

/** 模型描述与请求控制保持纯数据，不携带工具函数、SDK 配置或凭据。 */
export function rejectConfiguration(): void {
  const executableSchema = { ...tool, inputSchema: { parse: () => ({}) } }
  // @ts-expect-error JSON Schema 不能携带执行函数或 Zod 解析器。
  const wrongSchema: ModelToolDefinition = executableSchema
  const undefinedSchema = { ...tool, inputSchema: { type: undefined } }
  // @ts-expect-error JSON Schema 对象中不能出现 undefined。
  const invalidJson: ModelToolDefinition = undefinedSchema
  const schemaArray = { ...tool, inputSchema: [] }
  // @ts-expect-error 根工具参数 Schema 必须是对象。
  const wrongRoot: ModelToolDefinition = schemaArray
  // @ts-expect-error 工具描述不携带实际执行函数。
  const executable: ModelToolDefinition = { ...tool, execute: () => 'ok' }
  const omittedSettings = { maxOutputTokens: 512 }
  // @ts-expect-error 每项控制都要显式给值。
  const incompleteSettings: ModelGenerationSettings = omittedSettings
  const indefiniteOutput = { ...settings, maxOutputTokens: null }
  // @ts-expect-error 不能用 null 放弃本次输出预算上限。
  const unlimited: ModelGenerationSettings = indefiniteOutput
  const unknownTemperature = { ...settings, temperature: undefined }
  // @ts-expect-error 未知控制显式使用 null，不能混入 undefined。
  const undefinedTemperature: ModelGenerationSettings = unknownTemperature
  const sdkOptions: ModelGenerationSettings = {
    ...settings,
    // @ts-expect-error 没有任意 SDK 参数逃生口。
    providerOptions: {},
  }
  // @ts-expect-error 模型引用没有 apiKey 字段。
  const secret: ModelSelectionReference = { ...model, apiKey: 'secret' }
  // @ts-expect-error 绑定快照不能携带 SDK 客户端。
  const sdk: ModelConfigurationSnapshot = { ...configuration, client: {} }
  const liveSnapshot: ModelRequestSnapshot = {
    ...request,
    // @ts-expect-error 最终请求快照不保存活动取消信号。
    signal: preparation.signal,
  }
  void [
    wrongSchema,
    invalidJson,
    wrongRoot,
    executable,
    incompleteSettings,
    unlimited,
    undefinedTemperature,
    sdkOptions,
    secret,
    sdk,
    liveSnapshot,
  ]
}

/** 已知结果与未知用量不会被正常完成或失败摘要掩盖。 */
export function rejectResults(): void {
  // @ts-expect-error 未报告用量也必须显式填充四个 null 字段。
  const absentUsage: ModelUsage = {}
  const undefinedUsage = { ...usage, inputTokens: undefined }
  // @ts-expect-error 未知用量用 null 表达。
  const wrongUsage: ModelUsage = undefinedUsage
  const stringUsage = { ...usage, outputTokens: '100' }
  // @ts-expect-error token 数不接受字符串。
  const nonNumericUsage: ModelUsage = stringUsage
  const noFinish = {
    status: 'completed' as const,
    response,
    usage,
    providerRequestId: null,
    error: null,
  }
  // @ts-expect-error completed 必须说明模型正常结束原因。
  const missingFinish: ModelResult = noFinish
  const unknownFinish = { ...noFinish, finishReason: 'eof' }
  // @ts-expect-error EOF 不能当作正常完成原因。
  const eof: ModelResult = unknownFinish
  const noError = { ...noFinish, status: 'failed' as const }
  // @ts-expect-error 模型失败必须包含脱敏摘要和等待提示。
  const missingError: ModelResult = noError
  const errorWithFinish = {
    ...results[4],
    status: 'failed' as const,
    error: { code: 'E', message: '失败', retryAfterMs: null },
    finishReason: 'stop' as const,
  }
  // @ts-expect-error 失败不能同时声称正常完成。
  const contradictory: ModelResult = errorWithFinish
  const cancelledWithError = {
    ...noFinish,
    status: 'cancelled' as const,
    error: { code: 'E', message: '失败', retryAfterMs: null },
  }
  // @ts-expect-error 取消分支不混入失败错误。
  const wrongCancellation: ModelResult = cancelledWithError
  const externalError = {
    status: 'failed' as const,
    response,
    usage,
    providerRequestId: null,
    error: new Error('raw'),
  }
  // @ts-expect-error 原始 Error 不满足可控失败摘要。
  const rawError: ModelResult = externalError
  const streamChunk = { type: 'sdk-chunk', delta: 'text' }
  // @ts-expect-error 不接受未知 SDK chunk 或任意扩展事件。
  const foreignEvent: ModelEvent = streamChunk
  const reorderedIndex = {
    type: 'part/delta' as const,
    index: 'cursor',
    delta: 'a',
  }
  // @ts-expect-error 块序号不是事件游标或工具 call id。
  const wrongIndex: ModelEvent = reorderedIndex
  void [
    absentUsage,
    wrongUsage,
    nonNumericUsage,
    missingFinish,
    eof,
    missingError,
    contradictory,
    wrongCancellation,
    rawError,
    foreignEvent,
    wrongIndex,
  ]
}

/** 每轮生命周期是两个明确通道，不能用裸流、业务 Promise 或整个服务关闭代替。 */
export function rejectLifecycle(
  prepared: PreparedModelCall,
  run: ModelRun,
): void {
  const bareEvents = run.events
  // @ts-expect-error execute 返回本次句柄，不能只返回裸流。
  const legacy: PreparedModelCall['execute'] = () => bareEvents
  // @ts-expect-error 单次句柄不能省略退出屏障。
  const missingFinished: ModelRun = { events: run.events }
  const resultFinished: ModelRun = {
    events: run.events,
    // @ts-expect-error 业务回复完成不是本地清理完成。
    finished: Promise.resolve(completed),
  }
  // @ts-expect-error prepare 必须异步交付准备句柄，不能只交付配置。
  const noHandle: ModelService['prepare'] = async () => configuration
  // @ts-expect-error execute 必须接收已记录的完整快照。
  prepared.execute(input)
  // @ts-expect-error 本次调用的取消不通过销毁整个模型服务完成。
  service.dispose()
  // @ts-expect-error 每次准备都绑定一个 attempt，不提供重置后再发入口。
  prepared.retry(request)
  void [legacy, missingFinished, resultFinished, noHandle]
}

/** 对嵌套输入、配置和用量的写入在静态消费者中被拒绝。 */
export function rejectMutation(): void {
  // @ts-expect-error 最终输入顺序不能在派发后追加。
  input.messages.push({ role: 'user', content: [] })
  // @ts-expect-error 工具 Schema 嵌套 JSON 只读。
  tool.inputSchema.type = 'array'
  // @ts-expect-error Provider 版本固定。
  configuration.model.providerRevision = 'latest'
  // @ts-expect-error 生成设置固定。
  configuration.settings.stop.push('changed')
  // @ts-expect-error 用量是事实快照，不能通过消费者累加改写。
  usage.inputTokens = 0
  // @ts-expect-error 注入端口的函数属性只读，不能由消费者替换。
  service.prepare = async () => ({ configuration })
}
