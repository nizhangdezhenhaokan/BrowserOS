/** 仅由 tsc 检查 Driver 消费者；不执行拒绝样例，也不模拟运行控制验收。 */

import type {
  DriverAssistantEvent,
  DriverEvent,
  DriverExecutionRequest,
  DriverExecutionTarget,
  DriverInterruptResult,
  DriverResult,
  DriverRun,
  DriverStatusEvent,
  DriverToolTaskInput,
  DriverTurnInput,
  ExecutionDriver,
} from '@browseros/harness-core-api/execution-driver'
import type {
  DriverCapabilities,
  DriverKind,
} from '@browseros/harness-protocol/app/capabilities'
import type { TurnTerminalStatus } from '@browseros/harness-protocol/app/turn'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import { acp, agent, capabilities, model } from './configuration.types'
import { rootContext } from './execution-context.types'

/** 核对协议类型复用及闭合分支覆盖。 */
type Assert<T extends true> = T

/** 双向可赋值保证没有静默遗漏 Driver 种类或终态。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 每种终态须保留独立成员，避免按状态生成的结算处理器得到 never。 */
type DistinctTerminalResults = {
  [TStatus in TurnTerminalStatus]: Same<
    Extract<DriverResult, { status: TStatus }>['status'],
    TStatus
  >
}[TurnTerminalStatus]

/** Driver、配置和结果继续使用 protocol 的种类、能力与四种终态。 */
export type ProtocolCoverage = [
  Assert<DistinctTerminalResults>,
  Assert<Same<Extract<DriverResult, { status: 'completed' }>['error'], null>>,
  Assert<Same<Extract<DriverResult, { status: 'cancelled' }>['error'], null>>,
  Assert<Same<ExecutionDriver['kind'], DriverKind>>,
  Assert<Same<ExecutionDriver['capabilities'], Readonly<DriverCapabilities>>>,
  Assert<Same<DriverExecutionRequest['kind'], DriverKind>>,
  Assert<
    Same<
      Extract<DriverExecutionRequest, { kind: 'native-loop' }>,
      DriverExecutionRequest<'native-loop'>
    >
  >,
  Assert<
    Same<
      Extract<DriverExecutionRequest, { kind: 'acp' }>,
      DriverExecutionRequest<'acp'>
    >
  >,
  Assert<
    Same<
      Extract<DriverExecutionRequest, { kind: 'tool-task' }>,
      DriverExecutionRequest<'tool-task'>
    >
  >,
  Assert<
    Same<DriverExecutionRequest['configuration']['driver']['kind'], DriverKind>
  >,
  Assert<Same<DriverResult['status'], TurnTerminalStatus>>,
]

/** 普通 Turn 输入保留协议文本顺序，进入 Driver 前已由可信入口校验。 */
export const turnInput: DriverTurnInput = {
  type: 'turn',
  input: [{ type: 'text', text: '读取当前页面标题' }],
}

/** 确定性任务包含固定注册引用和 JSON 参数，实际 invocationId 由 Core 分配。 */
export const toolInput: DriverToolTaskInput = {
  type: 'tool-task',
  tool: {
    toolName: 'tabs',
    registrationId: 'tabs-registration',
    revision: '1',
  },
  arguments: { operation: 'list', filters: { visible: true }, indexes: [0, 1] },
}

/** native-loop 请求必须与同种配置及 Turn 输入配对。 */
export const nativeRequest: DriverExecutionRequest<'native-loop'> = {
  kind: 'native-loop',
  context: rootContext,
  configuration: {
    revision: 'configuration-native',
    profileId: rootContext.principal.profileId,
    agent,
    driver: { kind: 'native-loop', capabilities, model },
  },
  input: turnInput,
}

/** ACP 请求使用外部 Agent 配置，不附加本地模型选择。 */
export const acpRequest: DriverExecutionRequest<'acp'> = {
  kind: 'acp',
  context: rootContext,
  configuration: {
    revision: 'configuration-acp',
    profileId: rootContext.principal.profileId,
    agent,
    driver: {
      kind: 'acp',
      capabilities: { ...capabilities, contextInspection: 'opaque' },
      acp,
    },
  },
  input: turnInput,
}

/** tool-task 请求不能借普通用户输入隐式启动模型循环。 */
export const toolRequest: DriverExecutionRequest<'tool-task'> = {
  kind: 'tool-task',
  context: rootContext,
  configuration: {
    revision: 'configuration-tool',
    profileId: rootContext.principal.profileId,
    agent,
    driver: { kind: 'tool-task', capabilities },
  },
  input: toolInput,
}

/** 精确中断目标保留 Host 和 AgentInstance，不只拿到字符串 Turn ID。 */
export const target: DriverExecutionTarget = {
  hostEpoch: rootContext.hostEpoch,
  principal: rootContext.principal,
  execution: rootContext.execution,
}

/** 明确结果使用 protocol 的错误约定，未知工具引用不自动等同整轮失败。 */
export const completed: DriverResult = {
  status: 'completed',
  error: null,
  indeterminateInvocationIds: [],
}

/** 四种终态均可表示；已知未知结果只能作引用，实际调用状态仍须核对存储。 */
export const results: readonly DriverResult[] = [
  completed,
  {
    status: 'failed',
    error: { code: 'MODEL_ERROR', message: '模型请求失败' },
    indeterminateInvocationIds: [],
  },
  {
    status: 'cancelled',
    error: null,
    indeterminateInvocationIds: ['invocation-1'],
  },
  {
    status: 'interrupted',
    error: null,
    indeterminateInvocationIds: ['invocation-2'],
  },
  {
    status: 'interrupted',
    error: { code: 'DRIVER_INTERRUPTED', message: '执行中断' },
    indeterminateInvocationIds: [],
  },
  {
    status: 'completed',
    error: null,
    indeterminateInvocationIds: ['invocation-3'],
  },
]

/** 助手进展与显式结果不携带持久 seq、previousSeq 或 RPC 信息。 */
export const observations: readonly DriverEvent[] = [
  { type: 'status', status: 'running' },
  { type: 'assistant/started', itemId: 'assistant-1' },
  { type: 'assistant/text-delta', itemId: 'assistant-1', delta: '完成' },
  {
    type: 'assistant/settled',
    itemId: 'assistant-1',
    message: { type: 'assistant_message', text: '完成', status: 'completed' },
  },
  { type: 'settled', result: completed },
]

/** 最小实现只用于检查函数签名和参数推导，不提供实际模型、工具或停止行为。 */
export const nativeDriver: ExecutionDriver<'native-loop'> = {
  kind: 'native-loop',
  capabilities,
  execute: (request): DriverRun => {
    // native-loop 消费者能直接读取其必填模型引用。
    void request.configuration.driver.model.providerId
    return {
      events: (async function* (): AsyncIterable<DriverEvent> {
        yield { type: 'settled', result: completed }
      })(),
      // 样例未启动任何活动，只证明独立退出 Promise 的类型，不验证真实清理。
      finished: Promise.resolve(),
    }
  },
  interrupt: async (executionTarget): Promise<DriverInterruptResult> => {
    // 此处只检查精确目标可被消费，不把返回值当作真实停止证明。
    void executionTarget.execution.agentInstanceId
    return 'requested'
  },
  dispose: async () => {
    // 类型样例未创建资源；实际释放由后续运行时实现验证。
  },
}

/** 默认 Driver 类型是按 kind 关联的联合，收窄后才能提交对应请求。 */
export function runNative(driver: ExecutionDriver): DriverRun | null {
  return driver.kind === 'native-loop' ? driver.execute(nativeRequest) : null
}

/** 三种专用实现可以放入同一注册目录，不把 execute 参数扩大为任意 JSON。 */
export function collectDrivers(
  native: ExecutionDriver<'native-loop'>,
  external: ExecutionDriver<'acp'>,
  deterministic: ExecutionDriver<'tool-task'>,
): readonly ExecutionDriver[] {
  return [native, external, deterministic]
}

/** 使用默认联合按顶层 kind 分发，三个分支均无需断言请求类型。 */
export function dispatchDriver(
  driver: ExecutionDriver,
  request: DriverExecutionRequest,
): DriverRun | null {
  switch (request.kind) {
    case 'native-loop':
      if (driver.kind !== 'native-loop') return null
      void request.configuration.driver.model.providerId
      void request.input.input
      return driver.execute(request)
    case 'acp':
      if (driver.kind !== 'acp') return null
      void request.configuration.driver.acp.agentId
      void request.input.input
      return driver.execute(request)
    case 'tool-task':
      if (driver.kind !== 'tool-task') return null
      void request.input.tool.registrationId
      return driver.execute(request)
  }
}

/** 仅验证两个通道可并行监督；真实 Controller 还须校验结果次数、取消和收尾期限。 */
export async function consumeRun(
  run: DriverRun,
  onEvent: (event: DriverEvent) => Promise<void>,
): Promise<void> {
  const consume = (async () => {
    for await (const event of run.events) await onEvent(event)
  })()
  // 同时观察两个 Promise，不能先等待 finished 而阻塞背压流的消费。
  const outcomes = await Promise.allSettled([consume, run.finished])
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') throw outcome.reason
  }
}

/** 精确调用、严格参数类型与只读数据由静态消费者检查。 */
export function rejectCalls(driver: ExecutionDriver<'native-loop'>): void {
  // @ts-expect-error ACP 请求不能提交给 native-loop。
  driver.execute(acpRequest)
  // @ts-expect-error 确定性工具请求不能提交给 native-loop。
  driver.execute(toolRequest)
  // @ts-expect-error 中断不能仅提供 turnId。
  driver.interrupt(rootContext.execution.turnId)
  // @ts-expect-error 已注册 Driver 的种类只读。
  driver.kind = 'native-loop'
  // @ts-expect-error 顶层判别字段也只读，不能与固定配置脱离。
  nativeRequest.kind = 'native-loop'
  // @ts-expect-error 已注册执行函数不能被消费者替换。
  driver.execute = nativeDriver.execute
  // @ts-expect-error 普通输入数组只读。
  turnInput.input.push({ type: 'text', text: '新增指令' })
  // @ts-expect-error 嵌套输入文本只读。
  turnInput.input[0].text = '替换指令'
  // @ts-expect-error 工具参数引用只读。
  toolInput.arguments = null
  // @ts-expect-error 目标 AgentInstance 不能由调用方改写。
  target.execution.agentInstanceId = 'other-instance'
  // @ts-expect-error 已知未知调用列表只读。
  completed.indeterminateInvocationIds.push('other-invocation')
}

/** 从 API 参数中提取对象/数组分支，核对递归 JSON 只读视图。 */
export function rejectJsonMutations(
  objectArgs: Extract<
    DriverToolTaskInput['arguments'],
    Readonly<Record<string, unknown>>
  >,
  arrayArgs: Extract<DriverToolTaskInput['arguments'], readonly unknown[]>,
): void {
  // @ts-expect-error JSON 对象索引只读。
  objectArgs.operation = 'write'
  // @ts-expect-error JSON 数组不提供可写 push。
  arrayArgs.push(null)
}

// @ts-expect-error 请求的 Driver 配置必须匹配泛型种类。
export const wrongRequest: DriverExecutionRequest<'acp'> = nativeRequest
const wrongToolInput = { ...toolRequest, input: turnInput }
// @ts-expect-error tool-task 不消费普通文本 Turn 输入。
export const textAsToolTask: DriverExecutionRequest<'tool-task'> =
  wrongToolInput
// @ts-expect-error 默认请求联合也必须保留配置与输入配对，不能独立组合两个联合。
export const mismatchedRequestUnion: DriverExecutionRequest = wrongToolInput
const wrongNativeInput = { ...nativeRequest, input: toolInput }
// @ts-expect-error native-loop 不消费内部确定性任务输入。
export const toolAsText: DriverExecutionRequest<'native-loop'> =
  wrongNativeInput
const executableArguments = { ...toolInput, arguments: () => 'execute' }
// @ts-expect-error 工具参数不能是函数。
export const functionArguments: DriverToolTaskInput = executableArguments
// @ts-expect-error Driver 实例种类不能被重新解释为另一个种类。
export const wrongDriver: ExecutionDriver<'acp'> = nativeDriver
// @ts-expect-error 函数属性的严格参数检查阻止专用执行器冒充通用执行器。
export const unsafeExecutor: (request: DriverExecutionRequest) => DriverRun =
  nativeDriver.execute
const promiseExecutor = {
  ...nativeDriver,
  execute: async (_request: DriverExecutionRequest<'native-loop'>) => undefined,
}
// @ts-expect-error execute 必须返回本轮句柄，不能只返回 Promise<void>。
export const promiseInsteadOfStream: ExecutionDriver<'native-loop'> =
  promiseExecutor
const incompleteTarget = {
  principal: target.principal,
  execution: target.execution,
}
// @ts-expect-error 精确控制目标必须包含 Host 实例。
export const targetWithoutEpoch: DriverExecutionTarget = incompleteTarget
const incompleteExecution = {
  ...target,
  execution: { threadId: 'thread-1', turnId: 'turn-1' },
}
// @ts-expect-error 精确控制目标必须包含原 AgentInstance。
export const targetWithoutInstance: DriverExecutionTarget = incompleteExecution

/** 持久事实不能作为未提交的进展重新消费。 */
export function rejectPersistentEvent(event: HarnessLifecycleEvent): void {
  // @ts-expect-error wire 事实名称不属于 DriverEvent。
  const driverEvent: DriverEvent = event
  void driverEvent
}

const stillRunning = {
  status: 'cancelling' as const,
  error: null,
  indeterminateInvocationIds: [],
}
// @ts-expect-error cancelling 仍占活跃槽，不能成为 Driver 结果。
export const nonTerminalResult: DriverResult = stillRunning
const failedWithoutError = {
  status: 'failed' as const,
  error: null,
  indeterminateInvocationIds: [],
}
// @ts-expect-error failed 必须附脱敏错误摘要。
export const missingFailure: DriverResult = failedWithoutError
const completedWithError = {
  status: 'completed' as const,
  error: { code: 'ERROR', message: '失败' },
  indeterminateInvocationIds: [],
}
// @ts-expect-error completed 不携带失败错误。
export const contradictoryResult: DriverResult = completedWithError
// @ts-expect-error 已知未知调用列表必须显式提供，即使为空。
export const missingUnknownReferences: DriverResult = {
  status: 'completed',
  error: null,
}
const invocationAsStatus = {
  status: 'indeterminate' as const,
  error: null,
  indeterminateInvocationIds: [],
}
// @ts-expect-error 工具未知结果不是 Turn 的第五种终态。
export const toolStatusAsTurn: DriverResult = invocationAsStatus
const rawFailure = {
  status: 'failed' as const,
  error: new Error('raw error'),
  indeterminateInvocationIds: [],
}
// @ts-expect-error 普通 Error 不能替代 code/message 摘要。
export const rawError: DriverResult = rawFailure

const cancelledProgress = {
  type: 'status' as const,
  status: 'cancelled' as const,
}
// @ts-expect-error 终态必须通过 settled 结果报告。
export const terminalAsProgress: DriverStatusEvent = cancelledProgress
const cancellingProgress = {
  type: 'status' as const,
  status: 'cancelling' as const,
}
// @ts-expect-error 取消中的权威状态由 TurnController 管理。
export const cancellingAsProgress: DriverStatusEvent = cancellingProgress
const unsettledMessage = {
  type: 'assistant/settled' as const,
  itemId: 'assistant-1',
  message: {
    type: 'assistant_message' as const,
    text: '',
    status: 'in_progress' as const,
  },
}
// @ts-expect-error 助手收敛不能继续声明 in_progress。
export const activeAsSettled: DriverAssistantEvent = unsettledMessage
const missingTextItem = { type: 'assistant/text-delta' as const, delta: 'text' }
// @ts-expect-error 文本进展必须关联明确 Item。
export const textWithoutItem: DriverAssistantEvent = missingTextItem
// @ts-expect-error settled 必须提供结果，不能只用名称暗示成功。
export const missingResult: DriverEvent = { type: 'settled' }

/** Driver 不分配持久事件序号。 */
export const forgedSequence: DriverEvent = {
  type: 'assistant/text-delta',
  itemId: 'assistant-1',
  delta: 'text',
  // @ts-expect-error seq 由 Core/Storage 分配。
  seq: 10,
}

// @ts-expect-error 未知消息不能混入闭合进展联合。
export const unknownEvent: DriverEvent = { type: 'sdk/chunk', data: {} }
// @ts-expect-error 中断确认不直接返回 Turn 终态。
export const cancelledAcknowledgement: DriverInterruptResult = 'cancelled'

/** release 与 interrupt 都是必须存在的异步函数，不静默填充空实现。 */
export function rejectMissingLifecycle(
  driver: Omit<ExecutionDriver<'native-loop'>, 'dispose'>,
): void {
  // @ts-expect-error 缺失释放契约的实现不能注册。
  const incomplete: ExecutionDriver<'native-loop'> = driver
  void incomplete
}

/** 顶层标签与配置仍须关联，不能通过新增判别字段削弱原有配对约束。 */
export function rejectRequestTags(): void {
  const { kind: _kind, ...untagged } = nativeRequest
  // @ts-expect-error 默认联合也必须显式提供顶层 kind。
  const missingKind: DriverExecutionRequest = untagged
  const wrongKind = { ...nativeRequest, kind: 'acp' as const }
  // @ts-expect-error 顶层 kind 与内部配置种类不能矛盾。
  const mismatchedKind: DriverExecutionRequest = wrongKind
  const unknownKind = { ...nativeRequest, kind: 'custom' as const }
  // @ts-expect-error 顶层标签继续复用 protocol 的封闭种类。
  const unsupportedKind: DriverExecutionRequest = unknownKind
  void [missingKind, mismatchedKind, unsupportedKind]
}

/** 退出确认必须与进展分开，并绑定每次 execute 返回的句柄。 */
export function rejectRunShape(run: DriverRun): void {
  const { finished: _finished, ...withoutFinished } = run
  // @ts-expect-error 只有进展流不足以确认本轮退出。
  const missingFinished: DriverRun = withoutFinished
  // @ts-expect-error 裸迭代器不再能冒充完整本轮句柄。
  const bareStream: DriverRun = run.events
  const resultAsExit = { ...run, finished: Promise.resolve(completed) }
  // @ts-expect-error 退出 Promise 不能用业务结果替代，结果仍必须走 settled。
  const wrongExit: DriverRun = resultAsExit
  const functionAsExit = { ...run, finished: () => Promise.resolve() }
  // @ts-expect-error finished 是已经可被监督的 Promise，不是另一次启动函数。
  const lazyExit: DriverRun = functionAsExit
  // @ts-expect-error 每轮退出确认只读。
  run.finished = Promise.resolve()
  const streamDriver = {
    ...nativeDriver,
    execute: (_request: DriverExecutionRequest<'native-loop'>) => run.events,
  }
  // @ts-expect-error 实现必须返回退出屏障，不能保留旧版裸流签名。
  const missingBarrier: ExecutionDriver<'native-loop'> = streamDriver
  void [missingFinished, bareStream, wrongExit, lazyExit, missingBarrier]
}
