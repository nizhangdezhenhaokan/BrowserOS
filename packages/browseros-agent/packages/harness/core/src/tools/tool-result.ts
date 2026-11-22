/** 工具的实际操作观察和账本提交确认各自结算。 */
import type {
  ToolDispatchAuthorization,
  ToolEffects,
  ToolExecutionLimits,
  ToolExecutionResult,
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolInvocationSnapshot,
  ToolOutput,
  ToolResourceEffect,
} from '@browseros/harness-core-api/ports/tool-executor'
import { ApprovalRespondResultSchema } from '@browseros/harness-protocol/app/approval'
import {
  DelegationReferenceSchema,
  type ItemError,
  ItemErrorSchema,
  ToolInvocationStatusSchema,
} from '@browseros/harness-protocol/app/item'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import {
  captureResource,
  freeze,
  identity,
  keys,
  record,
  timestamp,
} from '../access/execution-data'
import { captureWriteConfirmation } from '../persistence/projection-transaction'
import {
  captureLimits,
  captureToolContext,
  captureToolOrigin,
  captureToolReference,
} from './tool-context'
import { sameToolData, withinToolJsonBytes } from './tool-json'
import { assertToolDescriptor } from './tool-registry'
import {
  type PreparedToolSchema,
  prepareToolSchema,
  snapshotToolJson,
} from './tool-schema'

type ResultLimits = Pick<
  ToolExecutionLimits,
  | 'maxResultBytes'
  | 'maxModelContentBytes'
  | 'maxArtifacts'
  | 'maxResourceEffects'
>

const resultMessages = {
  'invalid-observation': '工具返回的操作观察摘要无效',
  'invalid-output': '工具返回的完整结果格式无效',
  'invalid-output-value': '工具返回值不匹配固定输出 Schema',
  'model-content-too-large': '工具模型反馈超过字节上限',
  'artifacts-too-many': '工具结果引用的 artifact 数量超限',
  'resource-effects-too-many': '工具结果观察到的资源变化数量超限',
  'result-too-large': '工具完整输出超过字节上限',
  'result-commit-unconfirmed': '工具结果记录提交未确认',
} as const

type ResultErrorCode = keyof typeof resultMessages
type OutputErrorCode = Exclude<ResultErrorCode, 'result-commit-unconfirmed'>
type ResultError<TCode extends ResultErrorCode = ResultErrorCode> =
  Readonly<ItemError> & {
    readonly code: TCode
  }

function resultError<TCode extends ResultErrorCode>(
  code: TCode,
): ResultError<TCode> {
  return Object.freeze({ code, message: resultMessages[code] })
}

type UnrecordableOutput = {
  readonly ok: false
  readonly error: ResultError<OutputErrorCode>
  /** 可单独保留的完整效果块，供原调用核对。 */
  readonly effects: ToolEffects | null
}

type OutputCapture =
  | { readonly ok: true; readonly output: ToolOutput }
  | UnrecordableOutput

/** 规范观察缺失时仍保留原操作状态和派发位置，供同一调用核对。 */
export type ToolOutcomeCapture =
  | { readonly ok: true; readonly outcome: ToolInvocationOutcome }
  | (UnrecordableOutput & {
      readonly observedStatus: ToolInvocationOutcome['status']
      readonly dispatch: ToolInvocationOutcome['dispatch']
    })

function unrecordable(
  code: OutputErrorCode,
  effects: ToolEffects | null,
): UnrecordableOutput {
  return Object.freeze({ ok: false, error: resultError(code), effects })
}

/** 先浅捕获协议封装，之后分开校验观察证据和原始输出。 */
function captureFields(input: unknown, fields: readonly string[]) {
  try {
    if (input === null || typeof input !== 'object' || Array.isArray(input))
      return null
    const prototype = Object.getPrototypeOf(input)
    if (prototype !== Object.prototype && prototype !== null) return null
    if (Reflect.ownKeys(input).length !== fields.length) return null
    const values: Record<string, unknown> = {}
    for (const key of fields) {
      const field = Object.getOwnPropertyDescriptor(input, key)
      if (!field?.enumerable || !Object.hasOwn(field, 'value')) return null
      values[key] = field.value
    }
    return values
  } catch {
    return null
  }
}

/** 整个封装损坏时，仍可独立保留已明确报告的 effects 数据字段。 */
function reportedEffects(input: unknown): unknown {
  if (input === null || typeof input !== 'object') return undefined
  try {
    const field = Object.getOwnPropertyDescriptor(input, 'effects')
    return field?.enumerable && Object.hasOwn(field, 'value')
      ? field.value
      : undefined
  } catch {
    return undefined
  }
}

function captureModelText(input: unknown): ToolOutput['modelContent'][number] {
  const part = record(input)
  keys(part, ['type', 'text'])
  if (part.type !== 'text' || typeof part.text !== 'string')
    throw new Error('工具模型反馈必须是文本')
  // ModelTextPart 复用文本形状，保留完成投影中的空文本。
  return { type: 'text', text: part.text }
}

function captureEffect(input: unknown): ToolResourceEffect {
  const effect = record(input)
  keys(effect, ['resource', 'operation'])
  const { operation } = effect
  if (
    operation !== 'created' &&
    operation !== 'updated' &&
    operation !== 'deleted'
  )
    throw new Error('工具资源变化类别无效')
  return { operation, resource: captureResource(effect.resource) }
}

type EffectCapture =
  | { readonly ok: true; readonly effects: ToolEffects }
  | UnrecordableOutput

/** effects 独立捕获，超限或不合法时保留未确认状态，由原适配器持有原始证据。 */
function captureEffects(
  candidate: unknown,
  limits: ResultLimits,
): EffectCapture {
  try {
    const value = record(snapshotToolJson(candidate))
    keys(value, ['coverage', 'resources'])
    const { coverage, resources } = value
    if (
      (coverage !== 'complete' &&
        coverage !== 'partial' &&
        coverage !== 'unknown') ||
      !Array.isArray(resources)
    )
      return unrecordable('invalid-output', null)
    if (resources.length > limits.maxResourceEffects)
      return unrecordable('resource-effects-too-many', null)
    if (!withinToolJsonBytes(value, limits.maxResultBytes))
      return unrecordable('result-too-large', null)
    return {
      ok: true,
      effects: freeze({ coverage, resources: resources.map(captureEffect) }),
    }
  } catch {
    return unrecordable('invalid-output', null)
  }
}

/** 输出原值、模型文本、引用和 effects 均参与完整封装的容量检查。 */
function captureOutput(
  candidate: unknown,
  schema: PreparedToolSchema | null,
  limits: ResultLimits,
): OutputCapture {
  const fields = captureFields(candidate, [
    'value',
    'modelContent',
    'artifactIds',
    'delegation',
    'effects',
  ])
  const captured = captureEffects(
    fields === null ? reportedEffects(candidate) : fields.effects,
    limits,
  )
  if (fields === null) return unrecordable('invalid-output', captured.effects)
  if (!captured.ok) return captured
  const { effects } = captured

  try {
    const data = record(snapshotToolJson({ ...fields, effects }))
    const { modelContent, artifactIds, delegation } = data
    if (!Array.isArray(modelContent) || !Array.isArray(artifactIds))
      return unrecordable('invalid-output', effects)
    if (artifactIds.length > limits.maxArtifacts)
      return unrecordable('artifacts-too-many', effects)
    if (!withinToolJsonBytes(modelContent, limits.maxModelContentBytes))
      return unrecordable('model-content-too-large', effects)
    if (!withinToolJsonBytes(data, limits.maxResultBytes))
      return unrecordable('result-too-large', effects)
    const value = schema?.validate(data.value)
    if (!value?.ok) return unrecordable('invalid-output-value', effects)

    return Object.freeze({
      ok: true,
      output: Object.freeze({
        value: value.value,
        modelContent: freeze(modelContent.map(captureModelText)),
        artifactIds: Object.freeze(artifactIds.map(identity)),
        delegation:
          delegation === null
            ? null
            : Object.freeze(DelegationReferenceSchema.parse(delegation)),
        effects,
      }),
    })
  } catch {
    return unrecordable('invalid-output', effects)
  }
}

/** 按原始边界配对派发位置与终态，再单独校验输出和摘要。 */
function captureObservationFields(observation: ToolInvocationOutcome): Pick<
  ToolInvocationOutcome,
  'status' | 'dispatch'
> & {
  output: unknown
  error: unknown
} {
  const fields = captureFields(observation, [
    'status',
    'dispatch',
    'output',
    'error',
  ])
  if (fields === null) throw new Error('缺少工具操作观察')
  const { status, dispatch, output, error } = fields
  if (
    dispatch !== 'not-dispatched' &&
    dispatch !== 'dispatched' &&
    dispatch !== 'unknown'
  )
    throw new Error('工具派发位置无效')
  if (
    (status !== 'succeeded' &&
      status !== 'failed' &&
      status !== 'cancelled' &&
      status !== 'indeterminate') ||
    (status === 'succeeded' && dispatch !== 'dispatched') ||
    (status === 'indeterminate' && dispatch === 'not-dispatched') ||
    (dispatch === 'unknown' && status !== 'indeterminate') ||
    (dispatch === 'not-dispatched' && output !== null)
  )
    throw new Error('工具观察状态与派发位置不一致')
  return { status, dispatch, output, error }
}

/** 失败和未知使用原脱敏摘要，其余终态要求明确的 null。 */
function captureObservationError(
  status: ToolInvocationOutcome['status'],
  observed: unknown,
): Readonly<ItemError> | null | undefined {
  if (status !== 'failed' && status !== 'indeterminate')
    return observed === null ? null : undefined
  const error = ItemErrorSchema.safeParse(snapshotToolJson(observed))
  return error.success ? Object.freeze(error.data) : undefined
}

function captureResultLimits(limits: ResultLimits): ResultLimits {
  const value = record(snapshotToolJson(limits))
  return {
    maxResultBytes: timestamp(value.maxResultBytes),
    maxModelContentBytes: timestamp(value.maxModelContentBytes),
    maxArtifacts: timestamp(value.maxArtifacts),
    maxResourceEffects: timestamp(value.maxResourceEffects),
  }
}

/** 根据边界证据物化操作观察。无效输出保留原观察身份并交给调用方核对。 */
export function captureToolOutcome(
  observation: ToolInvocationOutcome,
  schema: PreparedToolSchema | null,
  limits: ResultLimits,
): ToolOutcomeCapture {
  const bounds = captureResultLimits(limits)
  const {
    status,
    dispatch,
    output,
    error: observedError,
  } = captureObservationFields(observation)
  const error = captureObservationError(status, observedError)
  const captured =
    output === null && status !== 'succeeded'
      ? { ok: true as const, output: null }
      : captureOutput(output, schema, bounds)
  if (!captured.ok)
    return Object.freeze({ ...captured, observedStatus: status, dispatch })
  if (error === undefined)
    return Object.freeze({
      ...unrecordable('invalid-observation', captured.output?.effects ?? null),
      observedStatus: status,
      dispatch,
    })

  // 派发/错误配对已检查，成功路径只接受通过校验的非空 ToolOutput。
  const outcome = Object.freeze({
    status,
    dispatch,
    output: captured.output,
    error,
  }) as ToolInvocationOutcome
  return Object.freeze({ ok: true, outcome })
}

type TerminalToolSnapshot = Extract<
  ToolInvocationSnapshot,
  { status: ToolInvocationOutcome['status'] }
>
type UnconfirmedToolResult = Extract<
  ToolExecutionResult,
  { status: 'unconfirmed' }
>

/** 沿用 core-api 按 dispatch 配对的不可变证据。 */
type ToolResultEvidence = {
  [TDispatch in UnconfirmedToolResult['dispatch']]: Omit<
    Extract<UnconfirmedToolResult, { dispatch: TDispatch }>,
    'status' | 'error' | 'partialObservation'
  >
}[UnconfirmedToolResult['dispatch']]

const evidenceFields = [
  'invocationId',
  'origin',
  'tool',
  'intent',
  'authorization',
] as const

/** 核对结算证据仍对应原调用和授权，权威提交由事务回执确认。 */
function assertEvidence(evidence: ToolResultEvidence): void {
  const {
    invocationId,
    origin,
    tool,
    dispatch,
    intent,
    authorization,
    outcome,
  } = evidence
  identity(invocationId)
  if (
    dispatch !== 'not-dispatched' &&
    dispatch !== 'dispatched' &&
    dispatch !== 'unknown'
  )
    throw new Error('工具结果证据缺少有效派发位置')
  if (
    (dispatch !== 'not-dispatched' &&
      (intent === null || authorization === null)) ||
    (intent !== null &&
      (intent.invocationId !== invocationId ||
        !sameToolData(tool, intent.descriptor.reference) ||
        !sameToolData(origin, intent.origin))) ||
    (authorization !== null &&
      (intent === null ||
        authorization.invocationId !== invocationId ||
        authorization.intentRevision !== intent.revision))
  )
    throw new Error('工具结果证据与原调用或授权不一致')

  const approval = authorization?.approval
  if (
    approval &&
    (approval.intentRevision !== intent?.revision ||
      approval.decision.invocationId !== invocationId ||
      approval.decision.decision !== 'approve_once' ||
      (origin.source !== 'external-mcp' &&
        (approval.decision.threadId !== origin.turn.threadId ||
          approval.decision.turnId !== origin.turn.turnId)))
  )
    throw new Error('工具结果证据与原审批消费不一致')

  if (outcome === null) return
  const observed = captureObservationFields(outcome)
  if (
    observed.dispatch !== dispatch ||
    (observed.status === 'succeeded' && observed.output === null) ||
    captureObservationError(observed.status, observed.error) === undefined
  )
    throw new Error('工具结果证据的原操作观察无效')
}

function capturedRecord(value: JsonValue | undefined) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('工具账本需要 JSON 对象')
  return value
}

/** 验证历史 intent 的结构，工具撤销或新注册不会改写已固定的内容。 */
function assertStoredIntent(value: JsonValue, intent: ToolInvocationIntent) {
  const data = capturedRecord(value)
  keys(data, [
    'invocationId',
    'revision',
    'origin',
    'context',
    'descriptor',
    'arguments',
    'argumentsDigest',
    'effects',
    'resources',
    'deadlineAt',
    'limits',
  ])
  identity(intent.revision)
  identity(intent.argumentsDigest)
  timestamp(intent.deadlineAt)
  const limits = captureLimits(intent.limits)
  const context = captureToolContext(intent.context)
  if (!sameToolData(context, intent.context))
    throw new Error('工具账本 intent 上下文无效')
  assertToolDescriptor(intent.descriptor)
  if (
    !Array.isArray(intent.effects) ||
    intent.effects.length === 0 ||
    !intent.effects.every((effect) =>
      intent.descriptor.effects.includes(effect),
    ) ||
    !Array.isArray(intent.resources) ||
    !withinToolJsonBytes(intent.arguments, limits.maxArgumentsBytes)
  )
    throw new Error('工具账本 intent 的参数、效果或资源无效')
  for (const resource of intent.resources) captureResource(resource)
}

/** 准备评估与持久快照使用同一份 intent 校验，不借用账本状态。 */
export function captureToolIntent(input: unknown): ToolInvocationIntent {
  const data = snapshotToolJson(input)
  if (data === undefined) throw new Error('工具 intent 必须是 JSON 数据')
  const intent = data as unknown as ToolInvocationIntent
  assertStoredIntent(data, intent)
  identity(intent.invocationId)
  captureToolOrigin(intent.origin)
  return intent
}

function assertStoredAuthorization(
  value: JsonValue,
  authorization: ToolDispatchAuthorization,
  intent: ToolInvocationIntent | null,
) {
  keys(capturedRecord(value), [
    'authorizationId',
    'invocationId',
    'intentRevision',
    'policyRevision',
    'scopeId',
    'authorizedAt',
    'approval',
  ])
  identity(authorization.authorizationId)
  identity(authorization.policyRevision)
  timestamp(authorization.authorizedAt)
  if (
    intent === null ||
    authorization.scopeId !== intent.context.authorization.scopeId
  )
    throw new Error('工具账本授权范围与原 intent 不一致')
  if (authorization.approval === null) return
  const approval = authorization.approval
  keys(record(approval), [
    'consumptionId',
    'decision',
    'intentRevision',
    'consumedAt',
  ])
  identity(approval.consumptionId)
  timestamp(approval.consumedAt)
  ApprovalRespondResultSchema.parse(approval.decision)
  if (intent.origin.source === 'external-mcp')
    throw new Error('独立工具调用不能借用 Turn 的审批消费')
}

/** 权威读取按阶段核对完整快照，存在输出时使用该调用的历史 Schema。 */
export function captureToolInvocationSnapshot(
  input: unknown,
): ToolInvocationSnapshot {
  const data = capturedRecord(snapshotToolJson(input))
  const status = ToolInvocationStatusSchema.parse(data.status)
  const active =
    status === 'prepared' || status === 'authorized' || status === 'dispatched'
  const fields = [
    ...evidenceFields,
    'status',
    'revision',
    'requestedAt',
    'updatedAt',
  ]
  keys(data, active ? fields : [...fields, 'dispatch', 'output', 'error'])
  const snapshot = data as unknown as ToolInvocationSnapshot
  const { invocationId, origin, tool, intent, authorization } = snapshot
  identity(snapshot.revision)
  timestamp(snapshot.requestedAt)
  timestamp(snapshot.updatedAt)
  captureToolOrigin(origin)
  captureToolReference(tool)
  if (intent !== null && data.intent !== undefined)
    assertStoredIntent(data.intent, intent)
  if (authorization !== null && data.authorization !== undefined)
    assertStoredAuthorization(data.authorization, authorization, intent)

  const binding = { invocationId, origin, tool, intent, authorization }
  if (active) {
    if ((authorization === null) !== (status === 'prepared'))
      throw new Error('工具账本阶段与授权不一致')
    assertEvidence({ ...binding, dispatch: 'not-dispatched', outcome: null })
  } else {
    const { dispatch, output, error } = snapshot as TerminalToolSnapshot
    const outcome = { status, dispatch, output, error } as ToolInvocationOutcome
    assertEvidence({ ...binding, dispatch, outcome } as ToolResultEvidence)
    if (output !== null) {
      if (intent === null) throw new Error('工具账本输出缺少原 intent')
      const schema = prepareToolSchema(intent.descriptor.outputSchema, 'output')
      if (
        !schema.ok ||
        !captureToolOutcome(outcome, schema.schema, intent.limits).ok
      )
        throw new Error('工具账本输出无效')
    }
  }
  return snapshot
}

function buildUnconfirmed(
  evidence: ToolResultEvidence,
  error: Readonly<ItemError>,
): UnconfirmedToolResult {
  return Object.freeze({
    ...evidence,
    status: 'unconfirmed',
    error,
  })
}

/** 无法形成合规输出时也可保留原派发证据，按原 invocationId 核对。 */
export function unconfirmedToolResult(
  evidence: ToolResultEvidence,
  reason: ResultErrorCode | Readonly<ItemError>,
  observation?: Extract<ToolOutcomeCapture, { ok: false }>,
): UnconfirmedToolResult {
  const copy = snapshotToolJson(evidence)
  if (captureFields(copy, [...evidenceFields, 'dispatch', 'outcome']) === null)
    throw new Error('工具结果证据必须是有效 JSON 封装')
  const captured = copy as unknown as ToolResultEvidence
  assertEvidence(captured)
  const error =
    typeof reason === 'string'
      ? resultError(reason)
      : Object.freeze(ItemErrorSchema.parse(snapshotToolJson(reason)))
  const result = buildUnconfirmed(captured, error)
  if (observation === undefined) return result
  if (observation.dispatch !== captured.dispatch || captured.outcome !== null)
    throw new Error('工具部分观察与原派发证据不一致')
  // captureToolOutcome 已独立校验并冻结有界效果及诊断。
  return Object.freeze({
    ...result,
    partialObservation: Object.freeze({
      observedStatus: observation.observedStatus,
      effects: observation.effects,
      error: observation.error,
    }),
  })
}

/** 授权、占用及结果都只接纳与本次预期数据匹配的提交回执。 */
export function confirmedToolWrite(
  expected: unknown,
  writeResult: unknown,
): boolean {
  const confirmation = captureWriteConfirmation(writeResult)
  try {
    return (
      confirmation?.status === 'committed' &&
      Array.isArray(confirmation.events) &&
      sameToolData(expected, confirmation.value)
    )
  } catch {
    return false
  }
}

/** 在事务前固定要写入的完整终态，写后只接受与它一致的提交回执。 */
export function prepareToolResultCommit(expected: TerminalToolSnapshot): {
  readonly snapshot: TerminalToolSnapshot
  readonly confirm: (writeResult: unknown) => ToolExecutionResult
} {
  const copy = snapshotToolJson(expected)
  if (
    copy === undefined ||
    captureFields(copy, [
      ...evidenceFields,
      'revision',
      'requestedAt',
      'updatedAt',
      'status',
      'dispatch',
      'output',
      'error',
    ]) === null
  )
    throw new Error('待结算工具快照必须是有效 JSON 封装')
  const snapshot = copy as unknown as TerminalToolSnapshot

  const {
    invocationId,
    origin,
    tool,
    intent,
    authorization,
    revision,
    requestedAt,
    updatedAt,
    ...outcome
  } = snapshot
  // 证据项与 outcome 均来自同一个已配对的终态快照。
  const evidence = {
    invocationId,
    origin,
    tool,
    intent,
    authorization,
    dispatch: outcome.dispatch,
    outcome: Object.freeze(outcome),
  } as ToolResultEvidence
  identity(revision)
  timestamp(requestedAt)
  timestamp(updatedAt)
  assertEvidence(evidence)

  return Object.freeze({
    snapshot,
    confirm(writeResult: unknown): ToolExecutionResult {
      if (confirmedToolWrite(copy, writeResult))
        return Object.freeze({ status: 'recorded', snapshot })
      return buildUnconfirmed(
        evidence,
        resultError('result-commit-unconfirmed'),
      )
    },
  })
}
