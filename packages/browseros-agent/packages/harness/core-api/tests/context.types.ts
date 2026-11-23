/** 仅由 tsc 检查上下文消费者；拒绝样例不执行，不证明真实投影、计量或压缩。 */

import type {
  ContextAssemblyRequest,
  ContextAssemblyResult,
  ContextCompactionCheckpoint,
  ContextCompactionPlan,
  ContextDataContribution,
  ContextHistoryBoundary,
  ContextHistorySnapshot,
  ContextHistoryUnit,
  ContextInstruction,
  ContextLimits,
  ContextMeasurement,
  ContextProvenance,
  ContextService,
  ContextSnapshot,
  ContextSource,
  ContextTokenEstimate,
  ContextToolContribution,
} from '@browseros/harness-core-api/ports/context'
import type {
  ModelCallIdentity,
  ModelConfigurationSnapshot,
  ModelInput,
  ModelMessage,
  ModelRequestSnapshot,
  ModelTextPart,
} from '@browseros/harness-core-api/ports/model'
import type {
  ContextCompactionItemPayload,
  ThreadItem,
  ToolCallItemPayload,
} from '@browseros/harness-protocol/app/item'
import type { ThreadEventCursor } from '@browseros/harness-protocol/events/envelope'
import { agent } from './configuration.types'
import { rootContext } from './execution-context.types'
import {
  acpRequest,
  nativeRequest,
  toolRequest,
} from './execution-driver.types'
import { configuration, tool, toolCall } from './model.types'

/** 编译时核对双向类型关系，避免静默复制或放宽已有契约。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 编译期必须满足的约束。 */
type Assert<T extends true> = T

/** 模型内容、实际调用、事件水位和主 step 都继续复用已有定义。 */
export type ContractCoverage = [
  Assert<Same<ContextHistoryBoundary['throughSeq'], ThreadEventCursor>>,
  Assert<Same<ContextHistoryUnit['messages'][number], ModelMessage>>,
  Assert<Same<ContextInstruction['content'][number], ModelTextPart>>,
  Assert<
    Same<ContextToolContribution['definition'], ModelInput['tools'][number]>
  >,
  Assert<Same<ContextAssemblyRequest['model'], ModelConfigurationSnapshot>>,
  Assert<Same<ContextSnapshot['request'], ModelRequestSnapshot>>,
  Assert<Same<ContextAssemblyRequest['call']['purpose']['type'], 'step'>>,
  Assert<
    Same<
      Extract<ContextSource, { type: 'tool-invocation' }>['invocationId'],
      ToolCallItemPayload['invocationId']
    >
  >,
  Assert<
    Same<
      ContextAssemblyResult['status'],
      'ready' | 'compaction-required' | 'blocked'
    >
  >,
  Assert<
    Same<ReturnType<ContextService['assemble']>, Promise<ContextAssemblyResult>>
  >,
]

/** 固定事件水位与独立的内部历史版本，数值仅供静态签名检查。 */
export const boundary: ContextHistoryBoundary = {
  profileId: rootContext.principal.profileId,
  threadId: rootContext.execution.threadId,
  throughSeq: 6,
  projectorVersion: 1,
  revision: 'history-1',
}

/** 指令来源固定为当前 Agent 定义；摘要字符串只作类型样例。 */
export const instruction: ContextInstruction = {
  source: {
    type: 'agent-definition',
    definition: agent,
    sectionId: 'main',
    digest: 'instruction-digest-1',
  },
  content: [{ type: 'text', text: '按实际观察回答，保留未知结果' }],
}

/** 外部事实没有指令身份，实际组装必须加入来源标注。 */
export const data: ContextDataContribution = {
  source: {
    type: 'resource',
    resource: { namespace: 'browser-fact', resourceId: 'title-1' },
    revision: 'observation-1',
    digest: 'fact-digest-1',
  },
  content: [{ type: 'text', text: '页面标题：示例' }],
}

/** 工具描述和注册版本成组输入，不能把执行函数交给 Context。 */
export const visibleTool: ContextToolContribution = {
  source: {
    type: 'tool-definition',
    toolName: tool.name,
    revision: 'tool-registration-1',
    digest: 'tool-schema-digest-1',
  },
  definition: tool,
}

/** 旧用户消息为完整历史单元，可作为安全压缩候选。 */
export const older: ContextHistoryUnit = {
  unitId: 'unit-old-user',
  retention: 'compactable',
  sources: [{ type: 'events', afterSeq: 1, throughSeq: 2 }],
  messages: [{ role: 'user', content: [{ type: 'text', text: '查看标签页' }] }],
}

/** 未知工具结果与对应提议一起保留，不能伪造成失败后丢弃。 */
export const exchange: ContextHistoryUnit = {
  unitId: 'unit-unresolved-tool',
  retention: 'required',
  sources: [
    {
      type: 'model-response',
      turnId: 'previous-turn',
      call: {
        modelRequestId: 'previous-request',
        attempt: 1,
        purpose: { type: 'step', step: 1 },
      },
      status: 'completed',
    },
    {
      type: 'tool-invocation',
      turnId: 'previous-turn',
      invocationId: 'invocation-1',
    },
    { type: 'events', afterSeq: 2, throughSeq: 5 },
  ],
  messages: [
    { role: 'assistant', content: [toolCall] },
    {
      role: 'tool',
      modelCallId: toolCall.modelCallId,
      invocationId: 'invocation-1',
      status: 'indeterminate',
      content: [{ type: 'text', text: '调用结果未知' }],
    },
  ],
}

/** 已接纳的新输入在历史中出现一次，不能从 Driver 输入再重复追加。 */
export const current: ContextHistoryUnit = {
  unitId: 'unit-current-user',
  retention: 'required',
  sources: [{ type: 'events', afterSeq: 5, throughSeq: 6 }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: '核对未决结果' }] },
  ],
}

/** 全部有效单元在同一内部版本下物化，公共 Item 页不能替代。 */
export const history: ContextHistorySnapshot = {
  boundary,
  activeInput: { turnId: rootContext.execution.turnId, unitId: current.unitId },
  units: [older, exchange, current],
}

/** 组装后的模型输入继续使用原模型端口类型。 */
export const input: ModelInput = {
  instructions: instruction.content,
  messages: [
    ...older.messages,
    ...exchange.messages,
    ...current.messages,
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: '[resource:browser-fact/title-1] 页面标题：示例',
        },
      ],
    },
  ],
  tools: [tool],
  toolChoice: 'auto',
}

/** 完整来源对应展开后的实际位置，工具交换单元可对应多条消息。 */
export const provenance: readonly ContextProvenance[] = [
  { target: 'instruction', index: 0, sources: [instruction.source] },
  { target: 'message', index: 0, sources: older.sources },
  { target: 'message', index: 1, sources: exchange.sources },
  { target: 'message', index: 2, sources: exchange.sources },
  { target: 'message', index: 3, sources: current.sources },
  { target: 'message', index: 4, sources: [data.source] },
  { target: 'tool', index: 0, sources: [visibleTool.source] },
]

/** Core 明确传入容量，0 工具额度、未知 token 等语义由运行时检查。 */
export const limits: ContextLimits = {
  maxInputTokens: 4096,
  maxInputBytes: 10000,
  maxMessages: 20,
  maxTools: 5,
  maxInstructionParts: 10,
  maxMetadataBytes: 20000,
}

/** 假计量数值仅检查签名，不证明实际 UTF-8 大小、上界或 tokenizer 准确度。 */
export const tokens: ContextTokenEstimate = {
  estimatorId: 'fake-estimator',
  estimatorRevision: '1',
  estimatedTokens: 800,
  upperBoundTokens: 1024,
}

/** 总量包括工具和来源包装，实际计量算法留给后续实现。 */
export const measurement: ContextMeasurement = {
  inputBytes: 1400,
  metadataBytes: 1800,
  tokens,
}

/** 主 step 复用捕获的 native 配置和已准备模型快照。 */
export const request: ContextAssemblyRequest = {
  context: rootContext,
  call: {
    modelRequestId: 'request-step-2',
    attempt: 1,
    purpose: { type: 'step', step: 2 },
  },
  turnConfiguration: nativeRequest.configuration,
  model: configuration,
  assemblyRevision: 'assembly-1',
  history,
  instructions: [instruction],
  data: [data],
  tools: [visibleTool],
  toolChoice: 'auto',
  limits,
  signal: new AbortController().signal,
}

/** ready 的静态样例必须给出已知上界；落盘和实际派发仍由 Core 完成。 */
export const snapshot: ContextSnapshot = {
  boundary,
  assemblyRevision: request.assemblyRevision,
  request: { call: request.call, configuration, input },
  provenance,
  measurement: {
    ...measurement,
    tokens: { ...tokens, upperBoundTokens: 1024 },
  },
}

/** 超容量只返回候选，不携带可提前派发的半成品快照。 */
export const plan: ContextCompactionPlan = {
  boundary,
  unitIds: [older.unitId],
  targetInputTokens: limits.maxInputTokens,
}

/** 已提交检查点保留原始观察边界和覆盖单元，不拿公开 summary 字段替代。 */
export const checkpoint: ContextCompactionCheckpoint = {
  compactionId: 'compaction-1',
  revision: 'checkpoint-1',
  source: boundary,
  coveredUnitIds: [older.unitId],
  strategyId: 'summary',
  strategyRevision: 'strategy-1',
  summary: {
    role: 'user',
    content: [{ type: 'text', text: '先前请求查看标签页' }],
  },
  digest: 'summary-digest-1',
}

/** 压缩后的内部 revision 必须变化，即使公共 throughSeq 没有变化。 */
export const compacted: ContextHistorySnapshot = {
  boundary: { ...boundary, revision: 'history-2' },
  activeInput: history.activeInput,
  units: [
    {
      unitId: 'unit-summary-1',
      retention: 'compactable',
      sources: [{ type: 'compaction', checkpoint }],
      messages: [checkpoint.summary],
    },
    exchange,
    current,
  ],
}

/** 未知估算、容量失败和压缩需求都能与 ready 区分。 */
export const results: readonly ContextAssemblyResult[] = [
  { status: 'ready', snapshot },
  { status: 'compaction-required', plan, measurement },
  {
    status: 'blocked',
    reason: 'token-count-unknown',
    error: {
      code: 'CONTEXT_UNMEASURED',
      message: '无法确认完整输入的容量上界',
    },
    measurement: {
      ...measurement,
      tokens: { ...tokens, upperBoundTokens: null },
    },
  },
  {
    status: 'blocked',
    reason: 'invalid-history',
    error: { code: 'CONTEXT_INVALID_HISTORY', message: '历史投影尚未通过检查' },
    measurement: null,
  },
]

/** 穷尽收窄后仅 ready 可以取得完整模型请求，无需通过联合结果猜测。 */
export function inspectResult(
  result: ContextAssemblyResult,
): ModelRequestSnapshot | null {
  switch (result.status) {
    case 'ready':
      return result.snapshot.request
    case 'compaction-required':
      void result.plan.boundary.revision
      return null
    case 'blocked':
      void result.error.code
      return null
  }
}

/** 签名实现不运行真实组装、计量、授权、取消或压缩，只证明注入形状。 */
export const service: ContextService = {
  assemble: async (options): Promise<ContextAssemblyResult> => {
    // 实现者可读固定模型能力和历史版本，不能据此宣称样例已经完成检查。
    void options.model.capabilities.contextWindowTokens
    void options.history.boundary.revision
    return { status: 'ready', snapshot }
  },
}

/** 执行身份、固定配置与单次取消必须来自明确的主 step 入口。 */
export function rejectRequests(): void {
  const noSignal = { ...request, signal: undefined }
  // @ts-expect-error 组装操作的独立 signal 不能省略成 undefined。
  const missingSignal: ContextAssemblyRequest = noSignal
  const controller = { ...request, signal: new AbortController() }
  // @ts-expect-error 传信号而非取消控制器。
  const wrongSignal: ContextAssemblyRequest = controller
  const principalOnly = { ...request, context: rootContext.principal }
  // @ts-expect-error 只有主体还不是已接纳的执行上下文。
  const wrongContext: ContextAssemblyRequest = principalOnly
  const auxiliary: ModelCallIdentity = {
    ...request.call,
    purpose: { type: 'compaction' },
  }
  // @ts-expect-error 此入口不能递归组装辅助压缩请求。
  const recursive: ContextAssemblyRequest = { ...request, call: auxiliary }
  const external = { ...request, turnConfiguration: acpRequest.configuration }
  // @ts-expect-error ACP 上下文不经过本地 native-loop Context 组装。
  const wrongDriver: ContextAssemblyRequest = external
  const deterministic = {
    ...request,
    turnConfiguration: toolRequest.configuration,
  }
  // @ts-expect-error 确定性工具任务不经过模型 Context 组装。
  const wrongTask: ContextAssemblyRequest = deterministic
  const liveModel = { ...request, model: rootContext }
  // @ts-expect-error 模型位置只能传固定配置快照。
  const wrongModel: ContextAssemblyRequest = liveModel
  // @ts-expect-error 组装器不接收通用服务容器。
  service.assemble({ ...request, container: {} })
  // @ts-expect-error 已接纳输入从完整历史取得，不能另行追加第二份 Driver 输入。
  service.assemble({ ...request, input: nativeRequest.input })
  void [
    missingSignal,
    wrongSignal,
    wrongContext,
    recursive,
    wrongDriver,
    wrongTask,
    wrongModel,
  ]
}

/** 外部事实、模型或摘要不能被提升为系统指令，动态数据也不能伪造工具反馈。 */
export function rejectContributions(): void {
  const promotedData = { source: data.source, content: instruction.content }
  // @ts-expect-error 资源来源不具备指令贡献类型。
  const resourceInstruction: ContextInstruction = promotedData
  const promotedSummary = {
    source: { type: 'compaction' as const, checkpoint },
    content: instruction.content,
  }
  // @ts-expect-error 压缩结果只能作为历史数据。
  const summaryInstruction: ContextInstruction = promotedSummary
  const modelOrigin = {
    source: exchange.sources[0],
    content: instruction.content,
  }
  // @ts-expect-error 模型响应不能自报系统指令。
  const modelInstruction: ContextInstruction = modelOrigin
  const fakeData = { source: instruction.source, content: data.content }
  // @ts-expect-error 指令与外部数据来源分开，不能由调用者混用槽位。
  const instructionAsData: ContextDataContribution = fakeData
  const toolData = { ...data, content: [toolCall] as const }
  // @ts-expect-error 动态贡献只接受文本，不接受工具请求。
  const forgedTool: ContextDataContribution = toolData
  const executable = { ...instruction, content: [() => 'live'] as const }
  // @ts-expect-error 指令内容已物化，不能携带读取回调。
  const callback: ContextInstruction = executable
  // @ts-expect-error 指令至少有一个文本块。
  const emptyInstruction: ContextInstruction = { ...instruction, content: [] }
  // @ts-expect-error 数据贡献至少有一个文本块。
  const emptyData: ContextDataContribution = { ...data, content: [] }
  const liveTool = { ...visibleTool, definition: () => tool }
  // @ts-expect-error 工具描述不能由组装器临时加载。
  const callbackTool: ContextToolContribution = liveTool
  const unversioned = { type: 'tool-definition' as const, toolName: tool.name }
  const missingToolVersion: ContextToolContribution = {
    ...visibleTool,
    // @ts-expect-error 工具来源不能只记录名称而没有版本/摘要。
    source: unversioned,
  }
  void [
    resourceInstruction,
    summaryInstruction,
    modelInstruction,
    instructionAsData,
    forgedTool,
    callback,
    emptyInstruction,
    emptyData,
    callbackTool,
    missingToolVersion,
  ]
}

/** 公共摘要、分页游标和半截单元无法替代完整内部历史。 */
export function rejectHistory(
  item: ThreadItem,
  publicCompaction: ContextCompactionItemPayload,
): void {
  const publicPage = { boundary, units: [item] }
  // @ts-expect-error ThreadItem 只有公共展示投影，不是完整模型历史单元。
  const itemHistory: ContextHistorySnapshot = publicPage
  const pageCursor = { ...boundary, throughSeq: 'opaque-page-cursor' }
  // @ts-expect-error 历史观察水位是 Thread 数字边界。
  const wrongCursor: ContextHistoryBoundary = pageCursor
  const partialBoundary = {
    profileId: boundary.profileId,
    threadId: boundary.threadId,
    throughSeq: 6,
  }
  // @ts-expect-error 同一水位仍须记录内部投影版本及独立 revision。
  const missingVersion: ContextHistoryBoundary = partialBoundary
  // @ts-expect-error 单元必须有非空来源。
  const noSources: ContextHistoryUnit = { ...older, sources: [] }
  // @ts-expect-error 单元不能是空消息集合。
  const noMessages: ContextHistoryUnit = { ...older, messages: [] }
  const omitted = { ...older, retention: 'drop' }
  // @ts-expect-error 不提供静默删除历史的保留分类。
  const dropped: ContextHistoryUnit = omitted
  // @ts-expect-error 公开压缩 Item 没有内部覆盖单元、策略版本和完整摘要。
  const publicCheckpoint: ContextCompactionCheckpoint = publicCompaction
  const assistantSummary = {
    ...checkpoint,
    summary: { role: 'assistant' as const, content: [] },
  }
  // @ts-expect-error 摘要作为带来源的 user 数据，不冒充助手决策。
  const wrongSummary: ContextCompactionCheckpoint = assistantSummary
  const emptyCoverage: ContextCompactionCheckpoint = {
    ...checkpoint,
    // @ts-expect-error 已提交检查点必须覆盖非空单元集合。
    coveredUnitIds: [],
  }
  // @ts-expect-error 压缩候选不能是空集合。
  const emptyPlan: ContextCompactionPlan = { ...plan, unitIds: [] }
  const unknownSource = { type: 'arbitrary-provider', value: 'opaque' }
  // @ts-expect-error 来源是封闭联合，不接受任意 SDK 元数据。
  const foreign: ContextSource = unknownSource
  const unscopedTool = {
    type: 'tool-invocation' as const,
    invocationId: 'invocation-1',
  }
  // @ts-expect-error 旧工具来源必须保留原 Turn，不能默认属于当前 Turn。
  const missingToolTurn: ContextSource = unscopedTool
  const unscopedModel = {
    type: 'model-response' as const,
    call: request.call,
    status: 'completed' as const,
  }
  // @ts-expect-error 历史模型 attempt 也必须保留原 Turn。
  const missingModelTurn: ContextSource = unscopedModel
  void [
    itemHistory,
    wrongCursor,
    missingVersion,
    noSources,
    noMessages,
    dropped,
    publicCheckpoint,
    wrongSummary,
    emptyCoverage,
    emptyPlan,
    foreign,
    missingToolTurn,
    missingModelTurn,
  ]
}

/** 未完成容量检查或未知上界不得伪装成 ready，也不产生可提前派发的快照。 */
export function rejectResults(): void {
  const unknownTokens = {
    ...snapshot,
    measurement: {
      ...measurement,
      tokens: { ...tokens, upperBoundTokens: null },
    },
  }
  // @ts-expect-error ready 必须有已知可保证上界。
  const unmeasured: ContextSnapshot = unknownTokens
  // @ts-expect-error 普通可空计量不能直接充当已验证的 ready 计量。
  const uncertain: ContextSnapshot = { ...snapshot, measurement }
  // @ts-expect-error ready 不同时要求执行压缩。
  const readyWithPlan: ContextAssemblyResult = {
    status: 'ready',
    snapshot,
    plan,
  }
  // @ts-expect-error compaction-required 不能携带可派发快照。
  const premature: ContextAssemblyResult = {
    status: 'compaction-required',
    plan,
    measurement,
    snapshot,
  }
  // @ts-expect-error ready 必须有完整快照。
  const noSnapshot: ContextAssemblyResult = { status: 'ready' }
  // @ts-expect-error 压缩候选不能缺少完整候选的计量。
  const noMeasurement: ContextAssemblyResult = {
    status: 'compaction-required',
    plan,
  }
  const rawError = {
    status: 'blocked' as const,
    reason: 'capacity' as const,
    error: new Error('raw'),
    measurement: null,
  }
  // @ts-expect-error 不向结果传递原始 Error。
  const raw: ContextAssemblyResult = rawError
  const unknownReason = {
    status: 'blocked' as const,
    reason: 'retry-provider',
    error: { code: 'E', message: '失败' },
    measurement: null,
  }
  // @ts-expect-error 组装结果不决定重试 Provider。
  const wrongReason: ContextAssemblyResult = unknownReason
  const wrongTokens = { ...tokens, upperBoundTokens: '1024' }
  // @ts-expect-error token 上界不是字符串。
  const stringCount: ContextTokenEstimate = wrongTokens
  const noLimits = { maxInputTokens: 4096 }
  // @ts-expect-error 字节、消息、工具、指令和元数据限制也必须显式给出。
  const incompleteLimits: ContextLimits = noLimits
  const noCap = { ...limits, maxInputTokens: null }
  // @ts-expect-error 模型能力未知时也不能使用 null 放弃本次容量限制。
  const unlimited: ContextLimits = noCap
  void [
    unmeasured,
    uncertain,
    readyWithPlan,
    premature,
    noSnapshot,
    noMeasurement,
    raw,
    wrongReason,
    stringCount,
    incompleteLimits,
    unlimited,
  ]
}

/** 来源映射保持明确目标，未就绪结果与服务端口都不暴露执行能力。 */
export function rejectOwnership(): void {
  const promoted = {
    target: 'instruction' as const,
    index: 0,
    sources: [data.source] as const,
  }
  // @ts-expect-error 来源映射也不能将资源关联到系统指令位置。
  const forgedProvenance: ContextProvenance = promoted
  const emptyProvenance: ContextProvenance = {
    target: 'message',
    index: 0,
    // @ts-expect-error 每个映射项至少有一个来源。
    sources: [],
  }
  const symbolicIndex = {
    target: 'message' as const,
    index: 'seq-6',
    sources: older.sources,
  }
  // @ts-expect-error 输出位置不是事件身份或游标。
  const wrongIndex: ContextProvenance = symbolicIndex
  // @ts-expect-error 服务只返回组装分类，不能直接返回裸 ModelInput。
  const bareInput: ContextService['assemble'] = async () => input
  // @ts-expect-error Context 不提供模型执行入口。
  service.execute(snapshot.request)
  // @ts-expect-error Context 不自行提交压缩检查点。
  service.commit(checkpoint)
  // @ts-expect-error Context 不直接派发工具。
  service.executeTool(toolCall)
  // @ts-expect-error 组装结果是稳定数据，不是活动释放句柄。
  snapshot.dispose()
  void [forgedProvenance, emptyProvenance, wrongIndex, bareInput]
}

/** 嵌套历史、来源、设置及完整请求都保持只读数据视图。 */
export function rejectMutation(): void {
  // @ts-expect-error 历史不能在消费中追加到新水位。
  history.boundary.throughSeq = 7
  // @ts-expect-error 压缩覆盖不能由消费者改写。
  checkpoint.coveredUnitIds.push('another-unit')
  // @ts-expect-error 来源定义版本只读。
  instruction.source.type = 'skill'
  // @ts-expect-error 完整请求历史不能在计量后追加。
  snapshot.request.input.messages.push({ role: 'user', content: [] })
  // @ts-expect-error 主体身份不能被组装器改写。
  request.context.principal.profileId = 'another-profile'
  // @ts-expect-error 消费者不能替换注入的组装端口。
  service.assemble = async () => ({ status: 'ready', snapshot })
}
