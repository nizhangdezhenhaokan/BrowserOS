/** 仅由 tsc 检查观察端口消费者；样例不执行，不证明脱敏、背压、隔离或限时关闭。 */

import type {
  DiagnosticEventReference,
  DiagnosticRecord,
  DiagnosticSink,
  MetricRecorder,
  MetricSample,
  Observability,
  ObservabilityController,
  ObservabilityDrainOptions,
  ObservabilityDrainResult,
  ObservabilityStats,
  ObservationDelivery,
  ObservationOperation,
  ObservationOutcome,
  TraceContext,
  TraceReference,
  Tracer,
  TraceSpan,
  TraceSpanEnd,
  TraceSpanStart,
} from '@browseros/harness-core-api/ports/observability'
import type { DriverKind } from '@browseros/harness-protocol/app/capabilities'
import type { HarnessEventEnvelope } from '@browseros/harness-protocol/events/envelope'
import { childContext, rootContext } from './execution-context.types'
import { call, compaction } from './model.types'
import { externalRequest, origin, taskRequest } from './tool-executor.types'

/** 双向关系只用于编译检查，不生成运行时断言。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 必须由编译器确认的契约关系。 */
type Assert<T extends true> = T

/** 每个指标名称都须能单独提取，不能被同形状名称联合吞掉。 */
type DistinctMetricNames = {
  [TName in MetricSample['name']]: Same<
    Extract<MetricSample, { name: TName }>['name'],
    TName
  >
}[MetricSample['name']]

/** 每种 span 结局也保持独立可提取。 */
type DistinctSpanOutcomes = {
  [TOutcome in ObservationOutcome]: Same<
    Extract<TraceSpanEnd, { outcome: TOutcome }>['outcome'],
    TOutcome
  >
}[ObservationOutcome]

/** 核对协议复用、独立观察面和同步/异步端口返回关系。 */
export type ContractCoverage = [
  Assert<DistinctMetricNames>,
  Assert<DistinctSpanOutcomes>,
  Assert<Same<ReturnType<Tracer['start']>, TraceSpan | null>>,
  Assert<Same<ReturnType<TraceSpan['end']>, ObservationDelivery>>,
  Assert<Same<ReturnType<MetricRecorder['record']>, ObservationDelivery>>,
  Assert<Same<ReturnType<DiagnosticSink['emit']>, ObservationDelivery>>,
  Assert<Same<TraceSpanEnd['outcome'], ObservationOutcome>>,
  Assert<Same<TraceSpanStart['operation'], ObservationOperation>>,
  Assert<
    Same<
      DiagnosticEventReference,
      Readonly<
        Pick<
          HarnessEventEnvelope,
          'schemaVersion' | 'eventId' | 'profileId' | 'threadId' | 'seq'
        >
      >
    >
  >,
  Assert<
    Same<
      Extract<MetricSample, { name: 'turn.active' }>['labels']['driver'],
      DriverKind
    >
  >,
  Assert<Same<keyof Observability, 'tracer' | 'metrics' | 'diagnostics'>>,
  Assert<
    Same<ReturnType<ObservabilityController['readStats']>, ObservabilityStats>
  >,
  Assert<
    Same<
      ReturnType<ObservabilityController['flush']>,
      Promise<ObservabilityDrainResult>
    >
  >,
  Assert<
    Same<
      ReturnType<ObservabilityController['shutdown']>,
      Promise<ObservabilityDrainResult>
    >
  >,
]

/** 示例 ID 仅展示形状，真实格式、来源和唯一性仍需运行时验证。 */
export const parent: TraceReference = {
  traceId: '11111111111111111111111111111111',
  spanId: '1111111111111111',
  sampled: true,
}

/** 未认证 Host 不需要伪造 Profile 或 Turn。 */
export const hostTrace: Extract<TraceContext, { scope: 'host' }> = {
  scope: 'host',
  hostEpoch: rootContext.hostEpoch,
  span: null,
}

/** Profile 级观察已有实际主体，但尚无 Thread。 */
export const profileTrace: TraceContext = {
  ...hostTrace,
  scope: 'profile',
  principal: rootContext.principal,
}

/** 接纳或历史查询可以关联 Thread，而无需编造一个已接纳 Turn。 */
export const threadTrace: TraceContext = {
  ...hostTrace,
  scope: 'thread',
  principal: rootContext.principal,
  threadId: rootContext.execution.threadId,
}

/** 只投影最少执行身份，父子关联与真正执行上下文分开。 */
export const turnTrace: Extract<TraceContext, { scope: 'turn' }> = {
  ...hostTrace,
  scope: 'turn',
  span: parent,
  principal: childContext.principal,
  execution: childContext.execution,
  lineage: childContext.lineage,
}

/** 普通模型 attempt 保留同一逻辑请求、step 与实际尝试号。 */
export const modelTrace: Extract<TraceContext, { scope: 'model' }> = {
  ...turnTrace,
  scope: 'model',
  principal: rootContext.principal,
  execution: rootContext.execution,
  lineage: rootContext.lineage,
  call,
}

/** 辅助压缩也能观察，但不会因此得到工具执行能力。 */
export const compactionTrace: TraceContext = {
  ...modelTrace,
  call: compaction.call,
}

/** 模型工具保留独立 invocationId 及真实原模型/Turn 来源。 */
export const modelToolTrace: Extract<TraceContext, { scope: 'tool' }> = {
  ...hostTrace,
  scope: 'tool',
  principal: rootContext.principal,
  invocationId: 'invocation-1',
  origin,
}

/** 确定性任务仍保留子 Turn 和父委派，不能用父工具身份替代。 */
export const taskToolTrace: TraceContext = {
  ...modelToolTrace,
  invocationId: taskRequest.invocationId,
  origin: {
    source: 'tool-task',
    turn: taskRequest.turn,
    lineage: taskRequest.lineage,
    itemId: taskRequest.itemId,
  },
}

/** 独立外部工具没有用户 Turn，自己的审计身份足够用于观察。 */
export const externalToolTrace: TraceContext = {
  ...hostTrace,
  scope: 'tool',
  principal: externalRequest.context.principal,
  invocationId: externalRequest.invocationId,
  origin: {
    source: 'external-mcp',
    clientId: externalRequest.clientId,
    auditId: externalRequest.auditId,
  },
}

/** 显式指定父关联和有限链接，不传入 SDK 或全局 Context。 */
export const start: TraceSpanStart = {
  operation: 'tool/dispatch',
  context: modelToolTrace,
  links: [parent],
}

/** 保留未知观察，不把超时/断管道一律视为已失败或回滚。 */
export const ends: readonly TraceSpanEnd[] = [
  { outcome: 'ok', error: null },
  {
    outcome: 'error',
    error: { code: 'UNAVAILABLE', message: '执行边界不可用' },
  },
  { outcome: 'cancelled', error: null },
  {
    outcome: 'indeterminate',
    error: { code: 'UNKNOWN', message: '结果待核对' },
  },
]

/** 九种指标名称均有固定种类/单位，不包含 Profile、请求或动态工具维度。 */
export const metrics: readonly MetricSample[] = [
  {
    name: 'operation.duration',
    kind: 'histogram',
    unit: 'ms',
    value: 12.5,
    labels: { operation: 'model/request', outcome: 'ok' },
  },
  {
    name: 'model.first-output.duration',
    kind: 'histogram',
    unit: 'ms',
    value: 20,
    labels: { outcome: 'ok' },
  },
  {
    name: 'approval.wait.duration',
    kind: 'histogram',
    unit: 'ms',
    value: 1000,
    labels: { outcome: 'cancelled' },
  },
  {
    name: 'turn.cancel.duration',
    kind: 'histogram',
    unit: 'ms',
    value: 10,
    labels: { outcome: 'ok' },
  },
  {
    name: 'model.tokens',
    kind: 'counter',
    unit: 'tokens',
    value: 30,
    labels: { direction: 'input' },
  },
  {
    name: 'turn.active',
    kind: 'gauge',
    unit: 'turns',
    value: 1,
    labels: { driver: 'native-loop' },
  },
  {
    name: 'turn.admission.rejected',
    kind: 'counter',
    unit: 'requests',
    value: 1,
    labels: { reason: 'busy' },
  },
  {
    name: 'events.backpressure',
    kind: 'counter',
    unit: 'events',
    value: 1,
    labels: { reason: 'queue-full' },
  },
  {
    name: 'observability.dropped',
    kind: 'counter',
    unit: 'records',
    value: 1,
    labels: { channel: 'diagnostic', reason: 'capacity' },
  },
]

/** 固定指标分支供拒绝样例检查标签扩展与单位混用。 */
export const tokens: Extract<MetricSample, { name: 'model.tokens' }> = {
  name: 'model.tokens',
  kind: 'counter',
  unit: 'tokens',
  value: 30,
  labels: { direction: 'output' },
}

/** 只取已提交事件元数据，不把整份事实 payload 复制到日志中。 */
export const event: DiagnosticEventReference = {
  schemaVersion: 1,
  eventId: 'event-10',
  profileId: rootContext.principal.profileId,
  threadId: rootContext.execution.threadId,
  seq: 10,
}

/** 诊断文本是静态安全说明，不能假定任意业务字符串已经被脱敏。 */
export const diagnostic: DiagnosticRecord = {
  observedAt: 1799999970000,
  level: 'warn',
  operation: 'events/deliver',
  context: threadTrace,
  message: '订阅投递出现背压',
  error: null,
  event,
}

/** 投递回执只表示本地队列结果，不代表落库或业务成功。 */
export const deliveries: readonly ObservationDelivery[] = [
  { status: 'queued' },
  { status: 'dropped', reason: 'capacity' },
  { status: 'dropped', reason: 'sampled-out' },
  { status: 'dropped', reason: 'disabled' },
]

/** 独立计数用于显示不完整，零已知丢弃但后端覆盖未知也不能声称完整。 */
export const stats: ObservabilityStats = {
  observedAt: diagnostic.observedAt,
  droppedRecords: 0,
  sampledOutRecords: 1,
  lossUnknown: true,
}

/** Host 收尾单独持有 signal 和期限，不沿用已取消的 Turn。 */
export const drain: ObservabilityDrainOptions = {
  signal: new AbortController().signal,
  deadlineAt: 1800000000000,
}

/** drained 仍可携带历史缺口；超时与未知剩余数量不能改写成成功。 */
export const drains: readonly ObservabilityDrainResult[] = [
  { status: 'drained', remainingRecords: 0, stats },
  { status: 'incomplete', reason: 'deadline', remainingRecords: null, stats },
  { status: 'incomplete', reason: 'cancelled', remainingRecords: 2, stats },
]

/** 仅展示关闭后端的签名组合，不是已实现的生产 noop 或隔离包装。 */
export const disabled: Observability = {
  tracer: { start: () => null },
  metrics: { record: () => ({ status: 'dropped', reason: 'disabled' }) },
  diagnostics: { emit: () => ({ status: 'dropped', reason: 'disabled' }) },
}

/** 无类型断言地消费不同关联，外部工具分支不需要访问不存在的 Turn。 */
export function inspectContext(context: TraceContext): string {
  switch (context.scope) {
    case 'host':
      return context.hostEpoch
    case 'profile':
      return context.principal.profileId
    case 'thread':
      return context.threadId
    case 'turn':
      return context.execution.turnId
    case 'model':
      return context.call.modelRequestId + context.call.attempt
    case 'tool':
      return context.origin.source === 'external-mcp'
        ? context.origin.auditId
        : context.origin.turn.turnId
  }
}

/** Core 只消费观察面，span 收尾不持有或释放业务资源。 */
export function consumeCore(port: Observability): ObservationDelivery {
  const span: TraceSpan | null = port.tracer.start(start)
  const outcome: ObservationOutcome = 'indeterminate'
  span?.end({ outcome, error: null })
  port.metrics.record(tokens)
  return port.diagnostics.emit(diagnostic)
}

/** 只有 Host owner 能读取缺口和限时收尾，示例按顺序消费两个生命周期方法。 */
export async function consumeOwner(
  owner: ObservabilityController,
): Promise<ObservabilityDrainResult> {
  const before: ObservabilityStats = owner.readStats()
  const flushed: ObservabilityDrainResult = await owner.flush(drain)
  if (flushed.status === 'incomplete') {
    const remaining: number | null = flushed.remainingRecords
    void [remaining, before]
  }
  return owner.shutdown(drain)
}

/** 拒绝混入执行授权、原始载荷或缺失来源身份。 */
export function rejectContexts(): void {
  // @ts-expect-error 完整执行上下文不是最少观察关联。
  const raw: TraceContext = rootContext
  // @ts-expect-error Thread 级观察必须有真实主体与 Thread。
  const noThread: TraceContext = { ...hostTrace, scope: 'thread' }
  // @ts-expect-error 模型 attempt 不可省略。
  const noAttempt: TraceContext = { ...turnTrace, scope: 'model' }
  // @ts-expect-error 工具关联不能省略真实 origin。
  const noOrigin: TraceContext = {
    ...hostTrace,
    scope: 'tool',
    principal: rootContext.principal,
    invocationId: 'invocation-1',
  }
  const authority: TraceContext = {
    ...modelToolTrace,
    // @ts-expect-error 观察上下文不接收授权 scope/grant。
    authorization: rootContext.authorization,
  }
  const signal: TraceContext = {
    ...modelToolTrace,
    // @ts-expect-error 观察关联不绑定业务 signal。
    signal: rootContext.signal,
  }
  const wrongOrigin: TraceContext = {
    ...modelToolTrace,
    // @ts-expect-error 独立 MCP 来源不能省略自身审计身份。
    origin: { source: 'external-mcp', clientId: 'client-1' },
  }
  const secret: TraceReference = {
    ...parent,
    // @ts-expect-error 追踪引用不能携带 HTTP headers。
    headers: { authorization: 'secret' },
  }
  const reference: TraceReference = {
    ...parent,
    // @ts-expect-error 采样标记必须为明确布尔值。
    sampled: 'yes',
  }
  const arbitraryStart: TraceSpanStart = {
    ...start,
    // @ts-expect-error 启动 span 不接受任意属性字典。
    attributes: { prompt: '原文' },
  }
  // @ts-expect-error links 必须显式提供，不能隐式读全局 baggage。
  const noLinks: TraceSpanStart = {
    operation: 'model/request',
    context: modelTrace,
  }
  void [
    raw,
    noThread,
    noAttempt,
    noOrigin,
    authority,
    signal,
    wrongOrigin,
    secret,
    reference,
    arbitraryStart,
    noLinks,
  ]
}

/** 固定指标目录拒绝高基数字段、未知维度和累计快照混成新单位。 */
export function rejectMetrics(): void {
  const wrongName: MetricSample = {
    ...tokens,
    // @ts-expect-error 动态指标名称不能成为新序列。
    name: 'model-request-123',
  }
  const context: MetricSample = {
    ...tokens,
    // @ts-expect-error 指标不接收 TraceContext 或执行 ID。
    context: modelTrace,
  }
  const profile: MetricSample = {
    ...tokens,
    labels: {
      direction: 'input',
      // @ts-expect-error Profile 不能作为指标标签。
      profileId: rootContext.principal.profileId,
    },
  }
  const thread: MetricSample = {
    ...tokens,
    labels: {
      direction: 'input',
      // @ts-expect-error Thread 不能作为指标标签。
      threadId: rootContext.execution.threadId,
    },
  }
  const model: MetricSample = {
    ...tokens,
    labels: {
      direction: 'input',
      // @ts-expect-error 动态模型名称不能作为指标标签。
      modelId: 'user-configured-model',
    },
  }
  const error: MetricSample = {
    ...tokens,
    labels: {
      direction: 'output',
      // @ts-expect-error 错误文本不能作为指标标签。
      error: '原始动态错误',
    },
  }
  // @ts-expect-error tokens 的种类固定为 counter。
  const histogram: MetricSample = { ...tokens, kind: 'histogram' }
  // @ts-expect-error tokens 的单位不能变为耗时单位。
  const milliseconds: MetricSample = { ...tokens, unit: 'ms' }
  const subset: MetricSample = {
    ...tokens,
    // @ts-expect-error 不把缓存/推理子集再次累加到总数。
    labels: { direction: 'cache-read' },
  }
  const unknown: MetricSample = {
    ...tokens,
    // @ts-expect-error 未知 token 不能当作数值记录。
    value: null,
  }
  // @ts-expect-error 必须明确合法标签，不用 undefined 选择默认维度。
  const noLabels: MetricSample = {
    name: 'model.tokens',
    kind: 'counter',
    unit: 'tokens',
    value: 0,
  }
  const driver: MetricSample = {
    name: 'turn.active',
    kind: 'gauge',
    unit: 'turns',
    value: 1,
    // @ts-expect-error Driver 维度复用已有有限枚举。
    labels: { driver: 'custom-agent-1' },
  }
  void [
    wrongName,
    context,
    profile,
    thread,
    model,
    error,
    histogram,
    milliseconds,
    subset,
    unknown,
    noLabels,
    driver,
  ]
}

/** 诊断只接收安全字段，事件引用和投递结果不能冒充持久提交。 */
export function rejectDiagnostics(): void {
  const payload: DiagnosticRecord = {
    ...diagnostic,
    // @ts-expect-error 完整工具参数不进入普通诊断。
    arguments: { password: 'secret' },
  }
  const headers: DiagnosticRecord = {
    ...diagnostic,
    // @ts-expect-error HTTP headers 不进入普通诊断。
    headers: { authorization: 'secret' },
  }
  const attributes: DiagnosticRecord = {
    ...diagnostic,
    // @ts-expect-error 不接收任意属性字典。
    attributes: { dom: '页面正文' },
  }
  const error: DiagnosticRecord = {
    ...diagnostic,
    // @ts-expect-error 原始异常不能替代脱敏错误摘要。
    error: new Error('原始堆栈'),
  }
  const eventPayload: DiagnosticEventReference = {
    ...event,
    // @ts-expect-error 事件引用不复制 payload。
    payload: { text: '会话正文' },
  }
  const eventVersion: DiagnosticEventReference = {
    ...event,
    // @ts-expect-error 事件引用复用当前已知格式版本。
    schemaVersion: 2,
  }
  // @ts-expect-error 诊断投递不是业务成功或事务提交回执。
  const committed: ObservationDelivery = { status: 'committed' }
  // @ts-expect-error 丢弃必须给出有限原因。
  const noReason: ObservationDelivery = { status: 'dropped' }
  const unknownReason: ObservationDelivery = {
    status: 'dropped',
    // @ts-expect-error 动态错误不能替代丢弃类别。
    reason: 'arbitrary-error-text',
  }
  const queued: ObservationDelivery = {
    status: 'queued',
    // @ts-expect-error 本地接纳不提供持久事件。
    events: [],
  }
  void [
    payload,
    headers,
    attributes,
    error,
    eventPayload,
    eventVersion,
    committed,
    noReason,
    unknownReason,
    queued,
  ]
}

/** span 与进队列操作保持同步，不能把网络等待藏进 void 方法。 */
export function rejectSpans(port: Observability, span: TraceSpan): void {
  // @ts-expect-error 已知成功不能同时带错误。
  const mixed: TraceSpanEnd = {
    outcome: 'ok',
    error: { code: 'ERROR', message: '错误' },
  }
  // @ts-expect-error 已识别失败必须给出安全错误摘要。
  const silent: TraceSpanEnd = { outcome: 'error', error: null }
  // @ts-expect-error 未知状态不能直接当作 Tool/Turn 终态。
  const failed: TraceSpanEnd = { outcome: 'failed', error: null }
  const asyncMetric: MetricRecorder = {
    // @ts-expect-error 热路径投递不能变成等待远端的 Promise。
    record: async () => ({ status: 'queued' }),
  }
  const asyncDiagnostic: DiagnosticSink = {
    // @ts-expect-error 诊断投递不能变成隐藏异步等待。
    emit: async () => ({ status: 'queued' }),
  }
  const asyncTracer: Tracer = {
    // @ts-expect-error span 启动必须同步返回本地句柄或 null。
    start: async () => null,
  }
  const asyncEnd: TraceSpan = {
    context: span.context,
    // @ts-expect-error span 收尾不等待 exporter。
    end: async () => ({ status: 'queued' }),
  }
  // @ts-expect-error Core 的观察面不拥有关闭整个后端的能力。
  port.shutdown(drain)
  // @ts-expect-error span 不拥有业务执行的取消能力。
  span.cancel()
  // @ts-expect-error span 的关联不包含执行授权。
  span.context.authorization
  void [
    mixed,
    silent,
    failed,
    asyncMetric,
    asyncDiagnostic,
    asyncTracer,
    asyncEnd,
  ]
}

/** Host 收尾必须独立限时，并如实表达剩余记录与缺口。 */
export function rejectLifecycle(owner: ObservabilityController): void {
  // @ts-expect-error 收尾不能省略明确期限。
  owner.shutdown({ signal: drain.signal })
  // @ts-expect-error 收尾不能省略独立取消信号。
  owner.flush({ deadlineAt: drain.deadlineAt })
  // @ts-expect-error 不能以 null 期限无限等待 exporter。
  owner.flush({ ...drain, deadlineAt: null })
  // @ts-expect-error drained 不能仍有未处理记录。
  const pending: ObservabilityDrainResult = {
    status: 'drained',
    remainingRecords: 1,
    stats,
  }
  // @ts-expect-error drained 的剩余记录数量必须已知为 0。
  const unknown: ObservabilityDrainResult = {
    status: 'drained',
    remainingRecords: null,
    stats,
  }
  // @ts-expect-error incomplete 必须说明到期/取消/不可用原因。
  const silent: ObservabilityDrainResult = {
    status: 'incomplete',
    remainingRecords: null,
    stats,
  }
  // @ts-expect-error 缺口快照不能省略覆盖不明标记。
  const noCoverage: ObservabilityStats = {
    observedAt: stats.observedAt,
    droppedRecords: 0,
    sampledOutRecords: 0,
  }
  const asyncStats: ObservabilityController = {
    ...owner,
    // @ts-expect-error 统计读取不通过远端或原失败 sink 异步反查。
    readStats: async () => stats,
  }
  void [pending, unknown, silent, noCoverage, asyncStats]
}

/** 消费者只能读取业务关联与缺口，不可改写采样/来源/指标标签或计数。 */
export function rejectMutation(): void {
  // @ts-expect-error 追踪关联只读。
  parent.traceId = 'other'
  // @ts-expect-error 模型 attempt 只读。
  modelTrace.call.attempt = 99
  // @ts-expect-error 父子关联只读。
  turnTrace.execution.turnId = 'other-turn'
  // @ts-expect-error 链接列表只读。
  start.links.push(parent)
  // @ts-expect-error 指标标签只读。
  tokens.labels.direction = 'input'
  // @ts-expect-error 事件序号只读。
  event.seq = 999
  // @ts-expect-error 缺口不能通过成功 flush 被消费者清零。
  stats.droppedRecords = 0
}
