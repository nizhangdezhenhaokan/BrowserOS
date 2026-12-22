/** 根 Turn 的持久接纳，确认事实后由 Controller 移交执行。 */
import { createHash } from 'node:crypto'
import type {
  CallerContext,
  ExecutionPrincipal,
  ExecutionResourceReference,
  TurnExecutionContext,
  TurnExecutionIdentity,
} from '@browseros/harness-core-api/execution-context'
import { EXPERT_TASK_NAMESPACE } from '@browseros/harness-core-api/ports/expert-task'
import type { JobClaim } from '@browseros/harness-core-api/ports/job-execution'
import type {
  PersistedTurnAdmission,
  PersistenceDecision,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import { WORKFLOW_TOOL_REQUEST_PREFIX } from '@browseros/harness-core-api/ports/workflow'
import { SELECTED_CHAT_CONFIGURATION } from '@browseros/harness-core-api/preset-data'
import type {
  RuntimeFailure,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  BROWSER_GRANT_FINGERPRINT_PREFIX,
  type BrowserReadSelection,
  BrowserReadSelectionSchema,
  type BrowserTurnAdmissionParams,
} from '@browseros/harness-protocol/app/browser-turn'
import type { ChatTurnAdmissionResult } from '@browseros/harness-protocol/app/chat-turn'
import {
  CHAT_TURN_AGENT,
  type ChatTurnAdmissionParams,
  isChatThread,
  matchesChatReceipt,
} from '@browseros/harness-protocol/app/chat-turn'
import { SignedTurnTextSchema } from '@browseros/harness-protocol/app/common'
import {
  type ExpertTurnAdmissionParams,
  type ExpertTurnSelection,
  ExpertTurnTextSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import { InitializeSessionSchema } from '@browseros/harness-protocol/app/initialize'
import { BACKGROUND_AGENT } from '@browseros/harness-protocol/app/jobs'
import {
  type ChatPresetSelection,
  sameChatSelection,
} from '@browseros/harness-protocol/app/preset'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
  WORKFLOW_TOOL_AGENT,
} from '@browseros/harness-protocol/app/thread'
import {
  type TurnStartParams,
  TurnStartParamsSchema,
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import type { WorkflowRunTarget } from '@browseros/harness-protocol/domain/workflow'
import type { TurnCreatedEvent } from '@browseros/harness-protocol/events/lifecycle'
import {
  HARNESS_ERROR_CODES,
  type HarnessErrorCode,
} from '@browseros/harness-protocol/rpc/errors'
import {
  HarnessErrorDataSchema,
  JsonValueSchema,
} from '@browseros/harness-protocol/rpc/schema'
import type {
  AdmissionRequest,
  ResolvedAdmission,
} from '../access/admission-resolver'
import type { CoreDependencies } from '../core-dependencies'
import type { DriverRegistry } from '../drivers/driver-registry'
import { CORE_PROJECTOR_VERSION } from '../events/project-event'
import { stageAdmissionFacts } from '../persistence/admission-facts'
import { captureWriteConfirmation } from '../persistence/projection-transaction'
import { type ChatTurnCommand, chatTurnRequest } from './chat-turn'
import {
  EXPERT_TURN_AGENT,
  type ExpertTurnCommand,
  expertTextDigest,
  expertTurnRequest,
} from './expert-turn'
import { observeTurnFact } from './observations'
import { turnTextDigest } from './text-digest'
import { captureToolTask, type ToolTaskStart } from './tool-task'

/** 仅映射有限 DTO；原生 signal 不参与复制或冻结。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 提交未知的核对定位，不是可执行上下文；须按原幂等键核对实际胜出的记录。 */
export interface TurnAdmissionPending {
  readonly hostEpoch: CallerContext['hostEpoch']
  readonly principal: ExecutionPrincipal
  readonly request: ReadonlyData<TurnStartParams>
  readonly toolTaskFingerprint?: string
  readonly browserGrantFingerprint?: string
  /** 仅为本次拟分配身份，不证明该 Turn 已提交或获得执行权。 */
  readonly proposedExecution: TurnExecutionIdentity
}

/** 可信 Host 保留原授予定位，回调只读取当前一代的授权。 */
export interface BrowserTurnSelection {
  readonly extraction?: Readonly<BrowserReadSelection>
  readonly grantId: string
  readonly readTab: (grantId: string) => ExecutionResourceReference | null
}

/** 只有新接纳且确认提交才能移交当前上下文；重放永不复活历史执行。 */
export type TurnAdmissionOutcome =
  | {
      readonly status: 'accepted'
      readonly admission: PersistedTurnAdmission
      readonly context: TurnExecutionContext
    }
  | { readonly status: 'replayed'; readonly receipt: Readonly<TurnStartResult> }
  | { readonly status: 'rejected'; readonly error: RuntimeFailure }
  | {
      readonly status: 'unconfirmed'
      readonly error: RuntimeFailure
      readonly pending: TurnAdmissionPending
      /** 原回调生成的候选仅供当前 Controller 核对并收尾。 */
      readonly settlement?: {
        readonly admission: PersistedTurnAdmission
        readonly context: TurnExecutionContext
        readonly createdFact: TurnCreatedEvent
      }
    }

/** Controller 的内部接纳面；signal 必须来自执行 owner，不能传连接/查询取消。 */
export interface TurnAdmission {
  /** 可能已提交时返回 unconfirmed。拒绝 Promise 表示未尝试提交或已确认回滚。 */
  readonly admit: (
    caller: CallerContext,
    params: ReadonlyData<TurnStartParams>,
    signal: AbortSignal,
    /** Controller 无新 owner 名额时，只授权并查原凭据，不分配 ID、准备或写入。 */
    mode?: 'replay-only',
    job?: JobClaim,
    toolTaskFingerprint?: string,
    workflow?: WorkflowRunTarget,
    workspace?: NonNullable<TurnExecutionContext['resources']['workspace']>,
    selection?: BrowserTurnSelection | ExpertTurnCommand | ChatTurnCommand,
  ) => Promise<TurnAdmissionOutcome>
}

/** 本文件实际消费的窄依赖；不要求尚未使用的模型、工具、Policy 或观察服务。 */
export type TurnAdmissionDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'callerAccess' | 'admissionResolver' | 'persistence' | 'clock'
> & {
  readonly observability?: CoreDependencies['observability']
  readonly ids: Pick<
    CoreDependencies['ids'],
    'nextTurnId' | 'nextAgentInstanceId' | 'nextItemId'
  >
  readonly driverRegistry: DriverRegistry
}

/** 事务只返回有限数据；活 signal/资源关联留在外层，确认提交后才移交。 */
type StoredOutcome =
  | {
      readonly status: 'accepted'
      readonly admission: PersistedTurnAdmission
      readonly createdFact: TurnCreatedEvent
    }
  | Extract<TurnAdmissionOutcome, { status: 'replayed' | 'rejected' }>

/** 先按描述符取字段，不执行 getter，也不遍历尚未剥离的原生句柄。 */
function fields(input: unknown, expected: readonly string[]) {
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Turn 接纳边界要求普通对象')
  const names = Reflect.ownKeys(input)
  if (
    names.length !== expected.length ||
    !expected.every((name) => names.includes(name))
  )
    throw new Error('Turn 接纳字段不匹配')
  const result: Record<string, unknown> = {}
  for (const name of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(input, name)
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
      throw new Error('Turn 接纳字段必须为可枚举数据')
    result[name] = descriptor.value
  }
  return result
}

/** 非空身份不 trim，不转换其他类型。 */
function identity(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0)
    throw new Error('Turn 接纳身份必须为非空字符串')
  return input
}

/** 所有时间读数都校验，墙钟不替代 Thread 序号。 */
function timestamp(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0)
    throw new Error('Turn 接纳时间必须为非负安全整数')
  return input
}

/** 仅冻结自有 JSON 副本，不冻结调用者或执行取消句柄。 */
function freeze<T>(input: T): T {
  if (input !== null && typeof input === 'object') {
    for (const value of Object.values(input)) freeze(value)
    Object.freeze(input)
  }
  return input
}

/** 可信端口的类型仍须满足有限 JSON；不重新解释其配置/预算业务规则。 */
function copy<T>(input: T): T {
  JsonValueSchema.parse(input)
  return freeze(structuredClone(input))
}

/** 公共窄 Schema 输出字段顺序固定；完整比较输入与可选预算，保留省略语义。 */
function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** 工作区引用只随内部工具任务来源进入接纳计划。 */
function toolTaskSource(workspace: AdmissionRequest['workspace']) {
  return workspace === undefined
    ? { source: 'tool-task' as const }
    : { source: 'tool-task' as const, workspace }
}

/** 捕获 Caller 以后才能跨 await；结构校验不替代可信认证。 */
function captureCaller(input: CallerContext): CallerContext {
  JsonValueSchema.parse(input)
  if (input.type === 'connection') {
    fields(input, ['type', 'hostEpoch', 'session'])
    return freeze({
      type: 'connection',
      hostEpoch: identity(input.hostEpoch),
      session: InitializeSessionSchema.parse(input.session),
    })
  }
  fields(input, ['type', 'hostEpoch', 'principal'])
  if (input.type !== 'internal') throw new Error('未知 Turn Caller')
  fields(input.principal, ['profileId', 'subjectId'])
  identity(input.hostEpoch)
  identity(input.principal.profileId)
  identity(input.principal.subjectId)
  return copy(input)
}

/** 明确错误独立捕获，原始后端 cause 不进入业务载荷。 */
function captureResult<T>(input: RuntimeResult<T>, capture: (v: T) => T) {
  const flag =
    input !== null && typeof input === 'object'
      ? Object.getOwnPropertyDescriptor(input, 'ok')
      : undefined
  const data = fields(
    input,
    flag?.value === true ? ['ok', 'value'] : ['ok', 'error'],
  )
  // T 来自可信窄端口；具体捕获器继续检查数据图与实际消费绑定。
  if (data.ok === true)
    return { ok: true as const, value: capture(data.value as T) }
  if (data.ok !== false) throw new Error('接纳委托结果不明确')
  const error = fields(data.error, ['message', 'data'])
  return freeze({
    ok: false as const,
    error: {
      message: identity(error.message),
      data: HarnessErrorDataSchema.parse(error.data),
    },
  })
}

/** 资源授权不决定持久写权限；只接受当前 Host/主体的显式写范围。 */
function captureScope(
  input: PersistenceScope,
  hostEpoch: string,
  principal: ExecutionPrincipal,
): Extract<PersistenceScope, { access: 'write' }> {
  const scope = copy(input)
  fields(scope, ['hostEpoch', 'principal', 'authorization', 'access'])
  fields(scope.principal, ['profileId', 'subjectId'])
  fields(scope.authorization, ['scopeId', 'policyRevision'])
  identity(scope.authorization.scopeId)
  identity(scope.authorization.policyRevision)
  if (
    scope.hostEpoch !== hostEpoch ||
    scope.principal.profileId !== principal.profileId ||
    scope.principal.subjectId !== principal.subjectId ||
    scope.access !== 'write'
  )
    throw new Error('Turn 接纳持久范围与当前 Host/主体不一致')
  return scope
}

/** 持久查询不能给出零水位暂存行或跨 Profile/Thread 的投影。 */
function captureThread(
  input: unknown,
  principal: ExecutionPrincipal,
  threadId: string,
) {
  const value = ThreadSnapshotSchema.parse(input)
  if (
    value.thread.profileId !== principal.profileId ||
    value.thread.threadId !== threadId ||
    value.throughSeq < 1
  )
    throw new Error('Turn 接纳 Thread 范围或持久水位不一致')
  return freeze(value)
}

/** 业务拒绝在事务里显式 rollback；此返回值本身没有事务效力。 */
function reject(
  code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
  message: string,
  threadId: string,
): Extract<TurnAdmissionOutcome, { status: 'rejected' }> {
  return freeze({
    status: 'rejected',
    error: { message, data: { code, retryable: false, threadId } },
  })
}

function staleBrowserTab(threadId: string) {
  return reject(
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    '原 Browser Tab 授予已失效',
    threadId,
  )
}

/** 只冻结原 ID 与查找函数，持久凭据仅写入摘要。 */
function captureBrowserSelection(
  browser: BrowserTurnSelection | undefined,
  allowed: boolean,
) {
  if (!browser) return
  if (!allowed) throw new Error('Browser Turn 只能由可信根入口接纳')
  const grantId = identity(browser.grantId)
  const readTab = browser.readTab
  return {
    extraction:
      browser.extraction &&
      Object.freeze(BrowserReadSelectionSchema.parse(browser.extraction)),
    fingerprint: createHash('sha256')
      .update(BROWSER_GRANT_FINGERPRINT_PREFIX)
      .update(grantId)
      .digest('hex'),
    readTab: () => readTab(grantId),
  }
}

/** 新接纳才解析活 Tab，已提交的回执先由幂等查询结清。 */
function prepareBrowserTab(
  { thread }: ReadonlyData<ThreadSnapshot>,
  readTab: (() => ExecutionResourceReference | null) | undefined,
) {
  if (!readTab) return { reference: undefined }
  if (
    thread.origin.type !== 'root' ||
    thread.driver !== 'native-loop' ||
    thread.agentDefinitionId !== 'orchestrator'
  )
    return {
      outcome: reject(
        HARNESS_ERROR_CODES.PERMISSION_DENIED,
        'Browser Turn 需要 Orchestrator 根线程',
        thread.threadId,
      ),
    }
  const reference = readTab()
  return reference
    ? { reference: copy(reference) }
    : { outcome: staleBrowserTab(thread.threadId) }
}

/** 幂等键不含 subject/Host；只返回原凭据，不把历史权限或 signal 恢复成当前执行。 */
function replay(
  input: PersistedTurnAdmission | null,
  request: ReadonlyData<TurnStartParams>,
  principal: ExecutionPrincipal,
  toolTaskFingerprint: string | undefined,
  browserGrantFingerprint?: string,
  extraction?: Readonly<BrowserReadSelection>,
): Extract<StoredOutcome, { status: 'replayed' | 'rejected' }> | null {
  if (input === null) return null
  const stored = copy(input)
  if (stored.context.lineage.type !== 'root')
    return reject(
      HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
      '公共入口仅重放根接纳',
      request.threadId,
    )
  fields(stored, [
    'request',
    'receipt',
    'configuration',
    'context',
    ...(stored.toolTaskFingerprint === undefined
      ? []
      : ['toolTaskFingerprint']),
    ...(stored.browserGrantFingerprint === undefined
      ? []
      : ['browserGrantFingerprint']),
  ])
  if (
    (stored.configuration.driver.kind === 'tool-task') !==
    (toolTaskFingerprint !== undefined)
  )
    return reject(
      HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
      '接纳来源与 Thread 驱动不匹配',
      request.threadId,
    )
  if (
    (toolTaskFingerprint !== undefined ||
      browserGrantFingerprint !== undefined ||
      stored.browserGrantFingerprint !== undefined) &&
    stored.context.principal.subjectId !== principal.subjectId
  )
    return reject(
      HARNESS_ERROR_CODES.PERMISSION_DENIED,
      '当前主体没有此操作权限',
      request.threadId,
    )
  const original = TurnStartParamsSchema.parse(stored.request)
  const receipt = TurnStartResultSchema.parse(stored.receipt)
  fields(stored.context, [
    'hostEpoch',
    'principal',
    'execution',
    'lineage',
    'authorization',
    'budget',
    'deadlineAt',
  ])
  fields(stored.context.principal, ['profileId', 'subjectId'])
  fields(stored.context.execution, ['threadId', 'turnId', 'agentInstanceId'])
  identity(stored.context.hostEpoch)
  identity(stored.context.principal.subjectId)
  identity(stored.context.execution.agentInstanceId)
  if (
    original.threadId !== request.threadId ||
    original.clientRequestId !== request.clientRequestId ||
    receipt.threadId !== request.threadId ||
    receipt.acceptedSeq < 2 ||
    stored.context.principal.profileId !== principal.profileId ||
    stored.configuration.profileId !== principal.profileId ||
    stored.context.execution.threadId !== request.threadId ||
    stored.context.execution.turnId !== receipt.turnId
  )
    throw new Error('原接纳记录的幂等键、主体或凭据关联损坏')
  return same(original, request) &&
    stored.toolTaskFingerprint === toolTaskFingerprint &&
    stored.browserGrantFingerprint === browserGrantFingerprint &&
    same(
      stored.configuration.driver.kind === 'native-loop'
        ? stored.configuration.driver.browserRead?.selection
        : undefined,
      extraction,
    )
    ? freeze({ status: 'replayed', receipt })
    : reject(
        HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
        '同一请求标识的完整输入不同',
        request.threadId,
      )
}

/** 元数据准备之后再次核对实际消费绑定；配置/预算语义仍由 AdmissionResolver 负责。 */
function capturePrepared(
  input: ResolvedAdmission,
  thread: ReadonlyData<ThreadSnapshot>,
  request: ReadonlyData<TurnStartParams>,
  execution: TurnExecutionIdentity,
  principal: ExecutionPrincipal,
  signal: AbortSignal,
  hostEpoch: string,
  workspace?: AdmissionRequest['workspace'],
): ResolvedAdmission {
  fields(input, [
    'thread',
    'request',
    'createdAt',
    'configuration',
    'context',
    'persistenceScope',
  ])
  const parts = fields(input.context, [
    'hostEpoch',
    'principal',
    'execution',
    'lineage',
    'authorization',
    'budget',
    'signal',
    'deadlineAt',
    'resources',
  ])
  if (parts.signal !== signal)
    throw new Error('接纳解析不能替换执行 owner signal')
  const { signal: _signal, ...json } = parts
  JsonValueSchema.parse(json)
  const context = copy(json) as unknown as Omit<TurnExecutionContext, 'signal'>
  // 确认解析器提交的执行上下文仍指向原请求绑定的工作区。
  if (workspace && !same(workspace, context.resources.workspace))
    throw new Error('接纳计划替换了工具任务工作区')
  fields(context.principal, ['profileId', 'subjectId'])
  fields(context.execution, ['threadId', 'turnId', 'agentInstanceId'])
  fields(context.lineage, ['type'])
  const configuration = copy(input.configuration)
  const capturedThread = captureThread(
    input.thread,
    principal,
    request.threadId,
  )
  const capturedRequest = freeze(TurnStartParamsSchema.parse(input.request))
  if (
    !same(capturedThread, thread) ||
    !same(capturedRequest, request) ||
    context.hostEpoch !== hostEpoch ||
    context.principal.profileId !== principal.profileId ||
    context.principal.subjectId !== principal.subjectId ||
    context.execution.threadId !== execution.threadId ||
    context.execution.turnId !== execution.turnId ||
    context.execution.agentInstanceId !== execution.agentInstanceId ||
    context.lineage.type !== 'root' ||
    configuration.profileId !== principal.profileId ||
    configuration.agent.agentDefinitionId !== thread.thread.agentDefinitionId ||
    configuration.driver.kind !== thread.thread.driver
  )
    throw new Error('接纳准备不能替换原请求、Thread、配置归属或执行身份')
  if (context.deadlineAt !== null) timestamp(context.deadlineAt)
  return Object.freeze({
    thread: capturedThread,
    request: capturedRequest,
    createdAt: timestamp(input.createdAt),
    configuration,
    context: Object.freeze({ ...context, signal }),
    persistenceScope: captureScope(
      input.persistenceScope,
      hostEpoch,
      principal,
    ),
  })
}

/** 根接纳入口核对 Thread 绑定和专用入口。 */
function available(
  thread: ReadonlyData<ThreadSnapshot>,
  job: JobClaim | undefined,
  toolTask: boolean,
): Extract<StoredOutcome, { status: 'rejected' }> | null {
  if (toolTask && thread.thread.archived)
    return reject(
      HARNESS_ERROR_CODES.STALE_RESOURCE,
      '工具任务 Thread 已归档',
      thread.thread.threadId,
    )
  if (thread.activeTurnId !== null)
    return reject(
      HARNESS_ERROR_CODES.TURN_ALREADY_ACTIVE,
      'Thread 已有活跃 Turn',
      thread.thread.threadId,
    )
  if (
    thread.thread.origin.type !== 'root' ||
    (thread.thread.driver === 'tool-task') !== toolTask ||
    (job !== undefined && thread.thread.driver !== 'native-loop')
  )
    return reject(
      HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
      '此接纳入口与 Thread 来源或驱动不匹配',
      thread.thread.threadId,
    )
  return null
}

function staleJob(threadId: string) {
  return reject(
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    'Job 认领已失效或已取消',
    threadId,
  )
}

function verifyRootSource(
  caller: CallerContext,
  threadId: string,
  job: JobClaim | undefined,
  toolTask: boolean,
) {
  if (toolTask && (caller.type !== 'internal' || job))
    return reject(
      HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
      '工具任务要求内部接纳入口',
      threadId,
    )
  if (job && (caller.type !== 'internal' || job.threadId !== threadId))
    return staleJob(threadId)
  return null
}

const expiredJobAdmission = new Error('Agent Job 在接纳事务中到期')

function jobDeadlineRejected(threadId: string) {
  return reject(
    HARNESS_ERROR_CODES.RESOURCE_EXHAUSTED,
    'Agent Job 的绝对期限已过',
    threadId,
  )
}

function confirmedAdmission(
  result: PersistenceWriteResult<StoredOutcome>,
  callbacks: number,
  decision: PersistenceDecision<StoredOutcome> | undefined,
  threadId: string,
) {
  const confirmation = captureWriteConfirmation(result)
  if (confirmation?.status === 'failed') {
    if (confirmation.cause === expiredJobAdmission)
      return jobDeadlineRejected(threadId)
    throw confirmation.cause
  }
  if (!confirmation || confirmation.status === 'indeterminate') return undefined
  if (
    callbacks !== 1 ||
    !decision ||
    (confirmation.status === 'committed') !== (decision.action === 'commit')
  )
    return undefined
  return decision.value
}

interface OriginalExpert extends ExpertTurnSelection {
  readonly hostEpoch: string
}

function matchesExpert(
  admission: Pick<PersistedTurnAdmission, 'configuration'>,
  { expertId, expertRevision }: ExpertTurnSelection,
) {
  const { driver, agent } = admission.configuration
  if (
    agent.agentDefinitionId !== EXPERT_TURN_AGENT ||
    driver.kind !== 'native-loop'
  )
    return false
  const entries = driver.experts?.entries
  return (
    entries?.length === 1 &&
    entries[0]?.expertId === expertId &&
    entries[0]?.expertRevision === expertRevision
  )
}

function staleExpert(threadId: string) {
  return reject(
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    '原专家、执行授权或专用线程已失效',
    threadId,
  )
}

type OriginalChat = Omit<ChatTurnCommand, 'isCurrent'> & {
  readonly hostEpoch: string
}

/** 必须从原配置提取公开引用，不能重选当前目录，也不能泄露实际执行属性。 */
function chatConfiguration({
  configuration,
}: Pick<PersistedTurnAdmission, 'configuration'>):
  | ChatPresetSelection
  | undefined {
  const { agent, preset, driver } = configuration
  if (
    agent.agentDefinitionId !== CHAT_TURN_AGENT ||
    !preset ||
    driver.kind !== 'native-loop' ||
    driver.experts
  )
    return
  const { providerId, providerRevision, modelId } = driver.model
  return {
    presetId: preset.presetId,
    revision: preset.revision,
    agentDefinitionId: CHAT_TURN_AGENT,
    agentRevision: agent.revision,
    model: { providerId, providerRevision, modelId },
  }
}

function staleChat(threadId: string) {
  return reject(
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    '普通对话身份或版本已变化',
    threadId,
  )
}

function checkChatReceipt(
  original: PersistedTurnAdmission,
  principal: ExecutionPrincipal,
  threadId: string,
  chat: OriginalChat | undefined,
) {
  if (
    !chat ||
    original.context.hostEpoch !== chat.hostEpoch ||
    original.context.principal.subjectId !== principal.subjectId ||
    original.configuration.agent.agentDefinitionId !== CHAT_TURN_AGENT ||
    original.configuration.driver.kind !== 'native-loop' ||
    original.configuration.driver.experts ||
    original.browserGrantFingerprint !== undefined ||
    original.toolTaskFingerprint !== undefined
  )
    return staleChat(threadId)
  if (
    (original.configuration.revision === SELECTED_CHAT_CONFIGURATION) !==
      !!chat.selection ||
    (chat.selection &&
      !sameChatSelection(chat.selection, chatConfiguration(original))) ||
    !matchesChatReceipt(
      { threadId, expectedThroughSeq: chat.expectedThroughSeq },
      original.receipt,
    )
  )
    return reject(
      HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
      '同一请求标识的原会话版本或配置不同',
      threadId,
    )
  return null
}

/** 只在原接纳记录中取出单项文本重建完整请求。客户端传来的指纹不能代替原文或重新执行。 */
export async function findRootChatTurnAdmission(
  view: Pick<PersistenceReadView, 'admissions'>,
  { hostEpoch, principal }: Pick<PersistenceScope, 'hostEpoch' | 'principal'>,
  params: ChatTurnAdmissionParams,
): Promise<RuntimeResult<ChatTurnAdmissionResult>> {
  const { threadId, clientRequestId, expectedThroughSeq } = params
  if (!(await view.admissions.ownsTranscript?.(threadId, CHAT_TURN_AGENT)))
    return { ok: false, error: staleChat(threadId).error }
  const original = await view.admissions.find(threadId, clientRequestId)
  if (!original) return { ok: true, value: { receipt: null } }
  const invalid = checkChatReceipt(original, principal, threadId, {
    hostEpoch,
    expectedThroughSeq,
    ...(params.selection && { selection: params.selection }),
  })
  if (invalid) return { ok: false, error: invalid.error }
  const first = original.request.input[0]
  const parsed = SignedTurnTextSchema.safeParse(
    first?.type === 'text' ? first.text : undefined,
  )
  if (!parsed.success || original.request.input.length !== 1)
    return { ok: false, error: staleChat(threadId).error }
  if (turnTextDigest(parsed.data) !== params.textDigest)
    return {
      ok: false,
      error: reject(
        HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
        '原对话文本摘要不一致',
        threadId,
      ).error,
    }
  const result = replay(
    original,
    chatTurnRequest({ ...params, text: parsed.data }),
    principal,
    undefined,
  )
  if (result?.status === 'rejected') return { ok: false, error: result.error }
  if (!params.includeConfiguration)
    return { ok: true, value: { receipt: original.receipt } }
  const configuration = chatConfiguration(original)
  if (!configuration) return { ok: false, error: staleChat(threadId).error }
  return { ok: true, value: { receipt: original.receipt, configuration } }
}

async function findExistingAdmission(
  view: Pick<PersistenceReadView, 'admissions' | 'workflows'>,
  params: ReadonlyData<TurnStartParams>,
  principal: ExecutionPrincipal,
  job: JobClaim | undefined,
  toolTaskFingerprint: string | undefined,
  workflow: WorkflowRunTarget | undefined,
  browserGrantFingerprint?: string,
  binding?:
    | OriginalExpert
    | OriginalChat
    | { extraction: Readonly<BrowserReadSelection>; hostEpoch: string },
) {
  const original = await view.admissions.find(
    params.threadId,
    params.clientRequestId,
  )
  const read = binding && 'extraction' in binding ? binding : undefined
  if (read && original && original.context.hostEpoch !== read.hostEpoch)
    return staleBrowserTab(params.threadId)
  const chat = binding && 'expectedThroughSeq' in binding ? binding : undefined
  const expert = binding && 'expertId' in binding ? binding : undefined
  if (
    original &&
    (chat || original.configuration.agent.agentDefinitionId === CHAT_TURN_AGENT)
  ) {
    const invalid = checkChatReceipt(original, principal, params.threadId, chat)
    if (invalid) return invalid
  }
  if (
    original &&
    expert &&
    (original.context.hostEpoch !== expert.hostEpoch ||
      original.context.principal.subjectId !== principal.subjectId ||
      original.configuration.agent.agentDefinitionId !== EXPERT_TURN_AGENT)
  )
    return staleExpert(params.threadId)
  if (original && workflow) {
    const record = await view.workflows?.read(workflow)
    if (
      record?.tool?.turnId !== original.receipt.turnId ||
      record.tool.threadId !== original.receipt.threadId ||
      record.tool.turnRequestId !== params.clientRequestId
    )
      return reject(
        HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
        '幂等请求未关联该 Workflow 节点',
        params.threadId,
      )
  }
  const result =
    job && original
      ? staleJob(params.threadId)
      : replay(
          original,
          params,
          principal,
          toolTaskFingerprint,
          browserGrantFingerprint,
          read?.extraction,
        )
  return original &&
    expert &&
    result?.status === 'replayed' &&
    !matchesExpert(original, expert)
    ? staleExpert(params.threadId)
    : result
}

function originalExpertText(admission: PersistedTurnAdmission) {
  const item = admission.request.input[0]
  if (item?.type !== 'text') return
  try {
    return ExpertTurnTextSchema.parse(JSON.parse(item.text)?.text)
  } catch {
    return undefined
  }
}

/** 仅提供原接纳中的版本和指纹候选。必须继续调用 findRootExpertTurnAdmission 核对完整请求。 */
export function originalExpertReference(admission: PersistedTurnAdmission) {
  const { driver } = admission.configuration
  const fixed = driver.kind === 'native-loop' && driver.experts?.entries[0]
  if (!fixed || !matchesExpert(admission, fixed)) return
  const text = originalExpertText(admission)
  if (text === undefined) return
  return {
    expertId: fixed.expertId,
    expertRevision: fixed.expertRevision,
    textDigest: expertTextDigest(text),
  }
}

/** 只读核对与重新提交相同的规范化输入，永远不进入驱动或模型。 */
export async function findRootExpertTurnAdmission(
  view: Pick<PersistenceReadView, 'admissions'>,
  { hostEpoch, principal }: Pick<PersistenceScope, 'hostEpoch' | 'principal'>,
  params: ExpertTurnAdmissionParams,
): Promise<RuntimeResult<PersistedTurnAdmission | null>> {
  const original = await view.admissions.find(
    params.threadId,
    params.clientRequestId,
  )
  if (
    original &&
    (original.context.hostEpoch !== hostEpoch ||
      original.context.principal.subjectId !== principal.subjectId ||
      original.configuration.agent.agentDefinitionId !== EXPERT_TURN_AGENT)
  )
    return { ok: false, error: staleExpert(params.threadId).error }
  if (!original) return { ok: true, value: null }
  const text = originalExpertText(original)
  if (text === undefined)
    return { ok: false, error: staleExpert(params.threadId).error }
  if (expertTextDigest(text) !== params.textDigest)
    return {
      ok: false,
      error: reject(
        HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
        '原任务文本摘要不一致',
        params.threadId,
      ).error,
    }
  const result = replay(
    original,
    expertTurnRequest({ ...params, text }),
    principal,
    undefined,
  )
  if (result?.status === 'rejected') return { ok: false, error: result.error }
  if (!matchesExpert(original, params))
    return { ok: false, error: staleExpert(params.threadId).error }
  return { ok: true, value: original }
}

/** 只核对当前 Host 的原请求。原记录留在授权读视图内校验投影。 */
export async function findRootBrowserTurnAdmission(
  view: Pick<PersistenceReadView, 'admissions'>,
  { hostEpoch, principal }: Pick<PersistenceScope, 'hostEpoch' | 'principal'>,
  {
    browserGrantFingerprint,
    extraction,
    ...request
  }: BrowserTurnAdmissionParams,
): Promise<RuntimeResult<PersistedTurnAdmission | null>> {
  const original = await view.admissions.find(
    request.threadId,
    request.clientRequestId,
  )
  if (original && original.context.hostEpoch !== hostEpoch)
    return {
      ok: false,
      error: reject(
        HARNESS_ERROR_CODES.STALE_RESOURCE,
        '原网页摘要已不属于当前 Host',
        request.threadId,
      ).error,
    }
  const outcome = replay(
    original,
    request,
    principal,
    undefined,
    browserGrantFingerprint,
    extraction,
  )
  return outcome?.status === 'rejected'
    ? { ok: false, error: outcome.error }
    : { ok: true, value: original }
}

/** 已授权的读视图只核对根 ToolTask 的原凭据，不进入接纳准备。 */
export async function findRootToolTaskAdmission(
  view: Pick<PersistenceReadView, 'admissions'>,
  request: ToolTaskStart,
): Promise<RuntimeResult<TurnStartResult | null>> {
  const { params, fingerprint } = captureToolTask(request)
  if (params.clientRequestId.startsWith(WORKFLOW_TOOL_REQUEST_PREFIX))
    return {
      ok: false,
      error: reject(
        HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
        '工作流工具任务不能通过根入口查询',
        params.threadId,
      ).error,
    }
  const outcome = await findExistingAdmission(
    view,
    params,
    request.principal,
    undefined,
    fingerprint,
    undefined,
  )
  return outcome?.status === 'rejected'
    ? { ok: false, error: outcome.error }
    : { ok: true, value: outcome?.receipt ?? null }
}

async function readCurrentJobClaim(
  view: PersistenceReadView,
  job: JobClaim,
  clientRequestId: string,
) {
  const record = await view.jobs?.read({
    threadId: job.threadId,
    jobId: job.jobId,
  })
  return record?.kind === 'agent' &&
    record.snapshot.status === 'claimed' &&
    record.claimToken === job.token &&
    record.turnRequestId === clientRequestId
    ? record
    : null
}

/** 去重先于容量和配置准备，Job 的限制从同一授权快照固定。 */
async function readInitialAdmission(
  view: PersistenceReadView,
  params: ReadonlyData<TurnStartParams>,
  principal: ExecutionPrincipal,
  mode: 'replay-only' | undefined,
  job: JobClaim | undefined,
  toolTaskFingerprint: string | undefined,
  workflow: WorkflowRunTarget | undefined,
  browserGrantFingerprint?: string,
  binding?:
    | OriginalExpert
    | OriginalChat
    | { extraction: Readonly<BrowserReadSelection>; hostEpoch: string },
) {
  const existing = await findExistingAdmission(
    view,
    params,
    principal,
    job,
    toolTaskFingerprint,
    workflow,
    browserGrantFingerprint,
    binding,
  )
  if (existing !== null) return { outcome: existing }
  if (mode === 'replay-only')
    return {
      outcome: reject(
        HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
        'Controller 新接纳容量已满',
        params.threadId,
      ),
    }
  if (view.projectorVersion !== CORE_PROJECTOR_VERSION)
    throw new Error('不支持当前接纳投影版本')
  const found = await view.threads.read(params.threadId)
  if (!found)
    return {
      outcome: reject(
        HARNESS_ERROR_CODES.STALE_RESOURCE,
        'Thread 不存在或已失效',
        params.threadId,
      ),
    }
  const thread = captureThread(found, principal, params.threadId)
  // 专用后台根即使被猜到，也只能由原队列认领接纳。
  if (thread.thread.agentDefinitionId === WORKFLOW_TOOL_AGENT && !workflow)
    return { outcome: staleJob(params.threadId) }
  if (thread.thread.agentDefinitionId === BACKGROUND_AGENT && !job)
    return { outcome: staleJob(params.threadId) }
  const chat = binding && 'expectedThroughSeq' in binding ? binding : undefined
  if (chat || thread.thread.agentDefinitionId === CHAT_TURN_AGENT) {
    if (
      !chat ||
      !isChatThread(thread.thread) ||
      thread.thread.archived ||
      thread.throughSeq !== chat.expectedThroughSeq ||
      !(await view.admissions.ownsTranscript?.(
        params.threadId,
        CHAT_TURN_AGENT,
      ))
    )
      return { outcome: staleChat(params.threadId) }
  }
  const outcome = available(thread, job, toolTaskFingerprint !== undefined)
  if (outcome !== null) return { outcome }
  if (!job) return { thread }
  const record = await readCurrentJobClaim(view, job, params.clientRequestId)
  if (!record) return { outcome: staleJob(params.threadId) }
  return { thread, jobDeadline: record.request.deadlineAt }
}

/** 排队与准备都消耗绝对期限，执行时仍与既有预算期限取较小值。 */
function restrictJobDeadline(
  prepared: ResolvedAdmission,
  jobDeadline: number | undefined,
): ResolvedAdmission {
  if (jobDeadline === undefined) return prepared
  return {
    ...prepared,
    context: Object.freeze({
      ...prepared.context,
      deadlineAt: Math.min(
        jobDeadline,
        prepared.context.deadlineAt ?? Infinity,
      ),
    }),
  }
}

async function checkWorkflowTool(
  view: PersistenceReadView,
  workflow: WorkflowRunTarget,
  principal: ExecutionPrincipal,
  params: ReadonlyData<TurnStartParams>,
  fingerprint: string | undefined,
) {
  const prepared = await view.workflows?.prepareTool(workflow)
  if (prepared?.status === 'blocked' && prepared.code === 'PERMISSION_DENIED')
    return reject(
      HARNESS_ERROR_CODES.PERMISSION_DENIED,
      '工具接纳范围无法核对原 Workflow 和输入检查点',
      params.threadId,
    )
  if (
    prepared?.status === 'ready' &&
    same(prepared.task.principal, principal)
  ) {
    const original = captureToolTask(prepared.task)
    if (original.fingerprint === fingerprint && same(original.params, params))
      return null
  }
  return reject(
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    'Workflow 工具节点已取消或不再等待原接纳',
    params.threadId,
  )
}

async function checkSource(
  tx: PersistenceTransaction,
  prepared: ResolvedAdmission,
  job: JobClaim | undefined,
  workflow: WorkflowRunTarget | undefined,
  fingerprint: string | undefined,
) {
  const {
    request,
    context: { principal },
  } = prepared
  if (
    job &&
    (!tx.writeJobs ||
      !(await readCurrentJobClaim(tx, job, request.clientRequestId)))
  )
    return staleJob(request.threadId)
  return workflow
    ? checkWorkflowTool(tx, workflow, principal, request, fingerprint)
    : null
}

async function bindSource(
  tx: PersistenceTransaction,
  admission: PersistedTurnAdmission,
  job: JobClaim | undefined,
  workflow: WorkflowRunTarget | undefined,
) {
  if (job) {
    if (!tx.writeJobs) throw new Error('Job 接纳绑定端口失效')
    await tx.writeJobs.bind(job, admission)
  }
  if (workflow) {
    if (!tx.writeWorkflows) throw new Error('Workflow 绑定端口失效')
    await tx.writeWorkflows.attachToolTurn(workflow, admission)
  }
}

/** 专用根入口只能持有一种能力。幂等核对之前不解析活目录或读取 Tab。 */
function captureRootSelection(
  selection:
    | BrowserTurnSelection
    | ExpertTurnCommand
    | ChatTurnCommand
    | undefined,
  trusted: boolean,
  hostEpoch: string,
  threadId: string,
) {
  if (selection && 'expectedThroughSeq' in selection) {
    if (!trusted || 'expert' in selection || 'grantId' in selection)
      return { outcome: staleChat(threadId) }
    return {
      chatCommand: selection,
      chatPlan: selection.selection
        ? { chatSelection: selection.selection }
        : {},
      binding: {
        expectedThroughSeq: selection.expectedThroughSeq,
        hostEpoch,
        ...(selection.selection && { selection: selection.selection }),
      },
    }
  }
  if (selection && 'expert' in selection) {
    if (!trusted || 'grantId' in selection)
      return { outcome: staleExpert(threadId) }
    return { command: selection, binding: { ...selection.expert, hostEpoch } }
  }
  const browser = captureBrowserSelection(selection, trusted)
  return {
    browser,
    browserGrantFingerprint: browser?.fingerprint,
    binding: browser?.extraction
      ? { extraction: browser.extraction, hostEpoch }
      : undefined,
  }
}

/** 所有根任务先按同一入口捕获原请求及类型，不让连接或作业借用受信资源。 */
function captureRootRequest(
  hostEpoch: string,
  ...args: Parameters<TurnAdmission['admit']>
) {
  const [
    inputCaller,
    inputParams,
    signal,
    mode,
    job,
    toolTaskFingerprint,
    workflow,
    workspace,
    selection,
  ] = args
  const caller = captureCaller(inputCaller)
  const params = freeze(TurnStartParamsSchema.parse(inputParams))
  const toolTask = toolTaskFingerprint !== undefined
  const captured = captureRootSelection(
    selection,
    caller.type === 'internal' && !job && !toolTask && !workflow && !workspace,
    hostEpoch,
    params.threadId,
  )
  if (captured.outcome) return { outcome: captured.outcome }
  const invalid = verifyRootSource(caller, params.threadId, job, toolTask)
  if (invalid) return { outcome: invalid }
  if (!(signal instanceof AbortSignal))
    throw new Error('接纳要求 owner 原生 signal')
  signal.throwIfAborted()
  if (mode !== undefined && mode !== 'replay-only')
    throw new Error('未知接纳模式')
  const principal =
    caller.type === 'connection' ? caller.session : caller.principal

  return {
    caller,
    params,
    principal,
    signal,
    mode,
    job,
    toolTaskFingerprint,
    toolTask,
    workflow,
    workspace,
    selection,
    ...captured,
  }
}

/** 新接纳在准备前、写事务开始及提交前复核同一资源。 */
function prepareRootResource(
  thread: ReadonlyData<ThreadSnapshot>,
  command: ExpertTurnCommand | undefined,
  browser: ReturnType<typeof captureBrowserSelection>,
  chat: ChatTurnCommand | undefined,
) {
  let fixed: ChatPresetSelection | undefined
  const { threadId } = thread.thread
  if (
    command &&
    (thread.thread.agentDefinitionId !== EXPERT_TURN_AGENT ||
      thread.thread.driver !== 'native-loop' ||
      thread.throughSeq !== 1 ||
      !command.isCurrent())
  )
    return { outcome: staleExpert(threadId) }
  const tab = prepareBrowserTab(thread, browser?.readTab)
  if (tab.outcome) return { outcome: tab.outcome }
  const browserTab = tab.reference
  return {
    browserPlan: {
      ...(browserTab && { browserTab }),
      ...(browser?.extraction && { browserRead: browser.extraction }),
    },
    revoked() {
      if (chat && (!fixed || !chat.isCurrent(fixed))) return staleChat(threadId)
      if (command && !command.isCurrent()) return staleExpert(threadId)
      if (browserTab && !same(browserTab, browser?.readTab()))
        return staleBrowserTab(threadId)
      return undefined
    },
    mismatch(prepared: ResolvedAdmission) {
      if (chat) {
        fixed = chatConfiguration(prepared)
        if (
          !fixed ||
          (prepared.configuration.revision === SELECTED_CHAT_CONFIGURATION) !==
            !!chat.selection ||
          (chat.selection && !sameChatSelection(chat.selection, fixed)) ||
          !chat.isCurrent(fixed)
        )
          return staleChat(threadId)
      }
      if (
        prepared.configuration.driver.kind === 'native-loop' &&
        !same(
          prepared.configuration.driver.browserRead?.selection,
          browser?.extraction,
        )
      )
        return staleBrowserTab(threadId)
      if (
        browserTab &&
        !prepared.context.resources.references.some((ref) =>
          same(ref, browserTab),
        )
      )
        return staleBrowserTab(threadId)
      if (
        command &&
        (!matchesExpert(prepared, command.expert) ||
          !prepared.context.resources.references.some(
            (ref) =>
              ref.namespace === EXPERT_TASK_NAMESPACE &&
              ref.resourceId === command.expert.textDigest,
          ))
      )
        return staleExpert(threadId)
      return undefined
    },
  }
}

/** 任何无法信任的确认都保留原定位，不把异常解释成已回滚。 */
function unconfirmedOutcome(
  pending: TurnAdmissionPending,
  decision: PersistenceDecision<StoredOutcome> | undefined,
  callbacks: number,
  context: TurnExecutionContext,
  canSettle: boolean,
): TurnAdmissionOutcome {
  const candidate = decision?.value
  const settlement =
    canSettle &&
    callbacks === 1 &&
    decision?.action === 'commit' &&
    candidate?.status === 'accepted'
      ? {
          admission: candidate.admission,
          context,
          createdFact: candidate.createdFact,
        }
      : undefined
  return Object.freeze({
    status: 'unconfirmed',
    pending,
    ...(settlement && { settlement }),
    error: reject(
      HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
      'Turn 接纳提交尚未确认，须核对原请求',
      pending.request.threadId,
    ).error,
  })
}
/** 只取消尚未接纳的本次事务，不把取消当作退出或提交确认。 */
function checkAdmissionTime(
  signal: AbortSignal,
  now: () => number,
  jobDeadline: number | undefined,
  deadlineAt: number | null,
) {
  signal.throwIfAborted()
  if (jobDeadline !== undefined && timestamp(now()) >= jobDeadline)
    throw expiredJobAdmission
  if (deadlineAt !== null && timestamp(now()) >= deadlineAt)
    throw new Error('Turn 接纳期限已过')
}
/** 两次查询之间可以有并发请求；唯一键、活跃槽位与两个 CAS 最终由同一事务落实。 */
export function createTurnAdmission(
  dependencies: TurnAdmissionDependencies,
): TurnAdmission {
  const hostEpoch = identity(dependencies.hostEpoch)
  if (
    dependencies.callerAccess.hostEpoch !== hostEpoch ||
    dependencies.admissionResolver.hostEpoch !== hostEpoch
  )
    throw new Error('TurnAdmission 与访问/接纳解析器必须绑定同一 Host')
  const authorize = dependencies.callerAccess.resolve.bind(
    dependencies.callerAccess,
  )
  const prepare = dependencies.admissionResolver.resolve.bind(
    dependencies.admissionResolver,
  )
  const read = dependencies.persistence.read.bind(dependencies.persistence)
  const write = dependencies.persistence.write.bind(dependencies.persistence)
  const now = dependencies.clock.now.bind(dependencies.clock)
  const nextTurnId = dependencies.ids.nextTurnId.bind(dependencies.ids)
  const nextInstanceId = dependencies.ids.nextAgentInstanceId.bind(
    dependencies.ids,
  )
  const nextItemId = dependencies.ids.nextItemId.bind(dependencies.ids)
  const resolveDriver = dependencies.driverRegistry.resolve.bind(
    dependencies.driverRegistry,
  )

  async function authorizeRoot(
    caller: CallerContext,
    principal: ExecutionPrincipal,
    params: TurnStartParams,
    signal: AbortSignal,
  ) {
    const request = freeze({ method: 'turn/start' as const, params })
    return captureResult(
      await authorize(caller, request, { signal }),
      (value) => {
        JsonValueSchema.parse(value)
        fields(value, ['caller', 'request', 'scope'])
        fields(value.request, ['method', 'params'])
        if (
          !same(captureCaller(value.caller), caller) ||
          value.request.method !== 'turn/start' ||
          !same(TurnStartParamsSchema.parse(value.request.params), params)
        )
          throw new Error('访问解析不能替换 Turn Caller 或完整请求')
        return {
          ...value,
          scope: captureScope(value.scope, hostEpoch, principal),
        }
      },
    )
  }

  return Object.freeze<TurnAdmission>({
    admit: async (...args) => {
      const captured = captureRootRequest(hostEpoch, ...args)
      if (captured.outcome) return captured.outcome
      const {
        caller,
        params,
        principal,
        signal,
        mode,
        job,
        toolTaskFingerprint,
        toolTask,
        workflow,
        workspace,
        selection,
        command,
        chatCommand,
        chatPlan,
        binding,
        browser,
        browserGrantFingerprint,
      } = captured
      const access = await authorizeRoot(caller, principal, params, signal)
      signal.throwIfAborted()
      if (!access.ok)
        return Object.freeze({ status: 'rejected', error: access.error })
      if (caller.hostEpoch !== hostEpoch)
        throw new Error('旧 Host 不能接纳新 Turn')
      const scope = captureScope(access.value.scope, hostEpoch, principal)
      const initial = await read(
        scope,
        (view) =>
          readInitialAdmission(
            view,
            params,
            principal,
            mode,
            job,
            toolTaskFingerprint,
            workflow,
            browserGrantFingerprint,
            binding,
          ),
        { signal },
      )
      signal.throwIfAborted()
      if (initial.outcome !== undefined) return initial.outcome
      const { thread, jobDeadline } = initial
      const resource = prepareRootResource(
        thread,
        command,
        browser,
        chatCommand,
      )
      if (resource.outcome) return resource.outcome
      const { browserPlan, revoked } = resource
      const execution = freeze({
        threadId: params.threadId,
        turnId: identity(nextTurnId()),
        agentInstanceId: identity(nextInstanceId()),
      })
      const itemId = identity(nextItemId())
      const resolved = captureResult(
        await prepare(
          {
            caller,
            thread,
            params,
            execution,
            ...(toolTask ? toolTaskSource(workspace) : {}),
            ...browserPlan,
            ...(command && { expert: command.expert }),
            ...chatPlan,
          },
          signal,
        ),
        (value) =>
          capturePrepared(
            value,
            thread,
            params,
            execution,
            principal,
            signal,
            hostEpoch,
            workspace,
          ),
      )
      signal.throwIfAborted()
      if (!resolved.ok)
        return Object.freeze({ status: 'rejected', error: resolved.error })
      const prepared = restrictJobDeadline(resolved.value, jobDeadline)
      const mismatch = resource.mismatch(prepared)
      if (mismatch) return mismatch
      const selected = resolveDriver(
        prepared.configuration.driver.kind,
        prepared.configuration.driver.capabilities,
      )
      if (!selected.ok)
        return Object.freeze({ status: 'rejected', error: selected.error })
      const pending: TurnAdmissionPending = copy({
        hostEpoch,
        principal: {
          profileId: principal.profileId,
          subjectId: principal.subjectId,
        },
        request: params,
        ...(toolTaskFingerprint === undefined ? {} : { toolTaskFingerprint }),
        ...(browserGrantFingerprint === undefined
          ? {}
          : { browserGrantFingerprint }),
        proposedExecution: execution,
      })
      let decision: PersistenceDecision<StoredOutcome> | undefined
      let callbacks = 0
      const unconfirmed = () =>
        unconfirmedOutcome(
          pending,
          decision,
          callbacks,
          prepared.context,
          Boolean(job || toolTask || selection),
        )
      const checkOwner = () =>
        checkAdmissionTime(
          signal,
          now,
          jobDeadline,
          prepared.context.deadlineAt,
        )
      let result: PersistenceWriteResult<StoredOutcome>
      try {
        result = await write(
          prepared.persistenceScope,
          async (transaction) => {
            if (++callbacks !== 1) throw new Error('Turn 接纳事务回调不能重跑')
            /** 每次显式选择都保存稳定副本，不信任端口替换返回值。 */
            function decide(
              action: 'commit' | 'rollback',
              value: StoredOutcome,
            ) {
              decision = copy({ action, value })
              return decision
            }
            const existing = await findExistingAdmission(
              transaction,
              params,
              principal,
              job,
              toolTaskFingerprint,
              workflow,
              browserGrantFingerprint,
              binding,
            )
            if (existing !== null) return decide('rollback', existing)
            const expired = revoked()
            if (expired) return decide('rollback', expired)
            if (transaction.projectorVersion !== CORE_PROJECTOR_VERSION)
              throw new Error('不支持当前接纳投影版本')
            const found = await transaction.threads.read(params.threadId)
            if (found === null)
              return decide(
                'rollback',
                reject(
                  HARNESS_ERROR_CODES.STALE_RESOURCE,
                  'Thread 已失效',
                  params.threadId,
                ),
              )
            const current = captureThread(found, principal, params.threadId)
            const unavailable = available(current, job, toolTask)
            if (unavailable !== null) return decide('rollback', unavailable)
            if (!same(current, thread))
              return decide(
                'rollback',
                reject(
                  HARNESS_ERROR_CODES.STALE_RESOURCE,
                  '元数据准备期间 Thread 已改变，请重新发起新接纳',
                  params.threadId,
                ),
              )
            const staleSource = await checkSource(
              transaction,
              prepared,
              job,
              workflow,
              toolTaskFingerprint,
            )
            if (staleSource) return decide('rollback', staleSource)
            const { admission, createdFact: created } =
              await stageAdmissionFacts(
                transaction,
                current,
                prepared,
                itemId,
                checkOwner,
                toolTaskFingerprint,
                browserGrantFingerprint,
              )
            await bindSource(transaction, admission, job, workflow)
            // 同事务末次复核在任何派发前，撤权只回滚本次新接纳。
            const invalidated = revoked()
            if (invalidated) return decide('rollback', invalidated)
            return decide('commit', {
              status: 'accepted',
              admission,
              createdFact: created,
            })
          },
          { signal },
        )
      } catch {
        // 意外 reject 也不能证明回滚；保留原定位，禁止自动重跑或移交执行上下文。
        return unconfirmed()
      }
      // 延续启动恢复的描述符捕获：不执行 status/cause/value getter，不遍历不透明异常。
      const observed = confirmedAdmission(
        result,
        callbacks,
        decision,
        params.threadId,
      )
      if (!observed) return unconfirmed()
      if (observed.status !== 'accepted') return observed
      const { status, admission, createdFact } = observed
      observeTurnFact(dependencies.observability, prepared.context, createdFact)
      // 已确认提交不被晚到取消抹去；Controller 必须监督退出/结算，不能盲目派发。
      return Object.freeze({ status, admission, context: prepared.context })
    },
  })
}
