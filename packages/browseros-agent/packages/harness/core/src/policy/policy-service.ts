/** 工具准备评估与派发复核共用同一组权限约束，权威策略由 Host 提供。 */
import type { ExecutionResourceReference } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistedToolApproval,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  PolicyService,
  ToolPolicyApprovalRequirement,
  ToolPolicyDenial,
  ToolPolicyDispatchRequest,
  ToolPolicyEvaluation,
  ToolPolicyEvaluationRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolDispatchAuthorization,
  ToolEffect,
  ToolInvocationIntent,
} from '@browseros/harness-core-api/ports/tool-executor'
import { PendingApprovalSchema } from '@browseros/harness-protocol/app/approval'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import {
  captureResource,
  identity,
  keys,
  record,
  timestamp,
} from '../access/execution-data'
import type { CoreClock } from '../core-dependencies'
import { bindDependencyMethod } from '../dependency-member'
import {
  captureToolContext,
  captureToolTurn,
  ownMember,
} from '../tools/tool-context'
import { captureToolPreparationBinding } from '../tools/tool-dispatch'
import { sameToolData, snapshotToolJson } from '../tools/tool-json'
import type { ToolRegistry } from '../tools/tool-registry'
import {
  captureToolIntent,
  captureToolInvocationSnapshot,
} from '../tools/tool-result'
import { fuseToolSignals, toolSignalAborted } from '../tools/tool-signals'

type Phase = ToolPolicyEvaluation['phase']
type Intent = ToolInvocationIntent
type DenialCode = ToolPolicyDenial['code']
type Receipt = Omit<ToolPolicyEvaluation, 'phase'>

/** 当前规则必须绑定实际主体、执行来源、原范围和整份 intent。 */
export type ToolPolicyBinding = Readonly<
  Pick<Intent, 'invocationId' | 'origin'> &
    Pick<Intent['context'], 'hostEpoch' | 'principal'>
> & {
  readonly intentRevision: Intent['revision']
  readonly scopeId: ToolDispatchAuthorization['scopeId']
  readonly resourceScopeId: Intent['context']['resources']['scopeId']
}

/** 每层显式列出允许项，空列表没有隐含通配或默认权限。 */
export interface ToolPolicyLimits {
  readonly readOnly: boolean
  readonly effects: readonly ToolEffect[]
  readonly capabilities: readonly string[]
  readonly resources: readonly ExecutionResourceReference[]
}

/** 可信权威对实际动作解析的当前快照，审批文案由该权威脱敏。 */
export interface CurrentToolPolicy {
  readonly binding: ToolPolicyBinding
  readonly policyRevision: string
  readonly limits: ToolPolicyLimits
  /** 委派包含已核实的完整祖先链，根调用与独立入口为空。 */
  readonly ancestors: readonly ToolPolicyLimits[]
  /** 包含祖先要求的有效审批规则。null 表示当前无需审批。 */
  readonly approval: ToolPolicyApprovalRequirement | null
}

export interface PolicyServiceDependencies {
  readonly clock: CoreClock
  readonly registry: Pick<ToolRegistry, 'resolve'>
  readonly persistence: Pick<HarnessPersistence, 'read'>
  /** 每次按真实 owner 和资源读取当前权限，撤权、归属不符或缺失返回 null。 */
  readonly resolvePolicy: (
    input: Readonly<{
      phase: Phase
      binding: ToolPolicyBinding
      intent: Intent
      signal: AbortSignal
    }>,
  ) => Promise<CurrentToolPolicy | null>
}

const messages = {
  'invalid-context': '工具调用与当前执行上下文不一致',
  'invalid-intent': '工具意图、授权或派发占用无法核对',
  'scope-unavailable': '当前工具授权范围不可用',
  'tool-unavailable': '固定工具注册已不可用',
  'read-only': '只读范围仅允许读取类工具动作',
  'capability-denied': '当前范围禁止工具动作或缺少所需能力',
  'resource-denied': '当前范围未授权工具目标资源',
  'policy-changed': '当前策略与原派发授权不一致',
  'approval-invalid': '当前调用缺少有效的原审批消费',
  cancelled: '工具策略检查已取消',
  'deadline-exceeded': '工具调用或审批已超过有效期限',
  'policy-unavailable': '无法取得有效工具策略',
} satisfies Record<DenialCode, string>

/** 内部失败只携带封闭错误码，权威异常和输入内容不进入回执。 */
class Refusal extends Error {
  constructor(readonly code: DenialCode) {
    super(messages[code])
  }
}

export function captureToolPolicyBinding(intent: Intent): ToolPolicyBinding {
  return Object.freeze({
    invocationId: intent.invocationId,
    intentRevision: intent.revision,
    origin: intent.origin,
    hostEpoch: intent.context.hostEpoch,
    principal: intent.context.principal,
    scopeId: intent.context.authorization.scopeId,
    resourceScopeId: intent.context.resources.scopeId,
  })
}

/** 复用工具上下文捕获，对照实际执行实例和委派来源。 */
function bindContext(request: ToolPolicyEvaluationRequest, intent: Intent) {
  const context = ownMember(request, 'context')
  const { origin } = intent
  if (
    ownMember(request, 'source') !== origin.source ||
    !sameToolData(captureToolContext(context), intent.context) ||
    intent.deadlineAt > (intent.context.deadlineAt ?? Infinity)
  )
    throw new Refusal('invalid-context')
  if (origin.source === 'external-mcp') {
    if ('execution' in context || 'lineage' in context)
      throw new Refusal('invalid-context')
  } else {
    const { execution, lineage } = captureToolTurn(context)
    if (
      !sameToolData(execution, origin.turn) ||
      !sameToolData(lineage, origin.lineage)
    )
      throw new Refusal('invalid-context')
  }
  return fuseToolSignals(
    ownMember(request, 'signal'),
    ownMember(context, 'signal'),
  )
}

/** 执行上下文和意图分别失配时，保留各自的拒绝原因。 */
function capturePolicyRequest(
  request: ToolPolicyEvaluationRequest,
  raw: Intent,
) {
  let intent: Intent
  try {
    intent = captureToolIntent(raw)
  } catch {
    throw new Refusal('invalid-intent')
  }
  try {
    return { intent, signals: bindContext(request, intent) }
  } catch {
    throw new Refusal('invalid-context')
  }
}

const knownEffects: readonly string[] = ['read', 'write', 'external', 'process']

/** Host 装配和强制判定共用策略限额的数据校验。 */
export function captureToolPolicyLimits(
  value: JsonValue | undefined,
): ToolPolicyLimits {
  const limit = record(value)
  keys(limit, ['readOnly', 'effects', 'capabilities', 'resources'])
  const { readOnly, effects, capabilities, resources } = limit
  if (
    typeof readOnly !== 'boolean' ||
    !Array.isArray(effects) ||
    !Array.isArray(capabilities) ||
    !Array.isArray(resources)
  )
    throw new Refusal('policy-unavailable')
  const allowedEffects = effects.map((effect) => {
    if (typeof effect !== 'string' || !knownEffects.includes(effect))
      throw new Refusal('policy-unavailable')
    return effect as ToolEffect
  })
  return {
    readOnly,
    effects: allowedEffects,
    capabilities: capabilities.map(identity),
    resources: resources.map(captureResource),
  }
}

/** Host 与强制判定都在原调用期限内捕获脱敏审批规则。 */
export function captureToolPolicyApproval(
  input: JsonValue | undefined,
  deadlineAt: number,
) {
  if (input === null) return null
  const approval = record(input)
  keys(approval, [
    'reason',
    'argumentsSummary',
    'resourceScopeSummary',
    'expiresAt',
  ])
  if (typeof approval.argumentsSummary !== 'string')
    throw new Refusal('policy-unavailable')
  return Object.freeze({
    reason: identity(approval.reason),
    argumentsSummary: approval.argumentsSummary,
    resourceScopeSummary: identity(approval.resourceScopeSummary),
    expiresAt: Math.min(timestamp(approval.expiresAt), deadlineAt),
  })
}

/** 祖先和当前层逐项取交集，硬性拒绝优先于任何审批要求。 */
function enforceLimits(intent: Intent, layers: readonly ToolPolicyLimits[]) {
  if (
    (intent.context.authorization.readOnly ||
      layers.some((layer) => layer.readOnly)) &&
    intent.effects.some((effect) => effect !== 'read')
  )
    throw new Refusal('read-only')
  for (const layer of layers) {
    if (
      !intent.effects.every((effect) => layer.effects.includes(effect)) ||
      !intent.descriptor.requiredCapabilities.every((capability) =>
        layer.capabilities.includes(capability),
      )
    )
      throw new Refusal('capability-denied')
    if (
      !intent.resources.every((resource) =>
        layer.resources.some(
          (allowed) =>
            allowed.namespace === resource.namespace &&
            allowed.resourceId === resource.resourceId,
        ),
      )
    )
      throw new Refusal('resource-denied')
  }
}

/** 绑定通过后才读取版本，避免返回其他调用的策略信息。 */
function boundPolicy(
  input: CurrentToolPolicy | null,
  binding: ToolPolicyBinding,
) {
  if (input === null) throw new Refusal('scope-unavailable')
  const data = record(snapshotToolJson(input))
  keys(data, ['binding', 'policyRevision', 'limits', 'ancestors', 'approval'])
  if (!sameToolData(binding, data.binding))
    throw new Refusal('scope-unavailable')
  return { data, revision: identity(data.policyRevision) }
}

function evaluateRules(
  intent: Intent,
  data: ReturnType<typeof boundPolicy>['data'],
) {
  const delegated =
    intent.origin.source !== 'external-mcp' &&
    intent.origin.lineage.type === 'delegation'
  if (!Array.isArray(data.ancestors) || delegated !== data.ancestors.length > 0)
    throw new Refusal('scope-unavailable')
  enforceLimits(intent, [
    captureToolPolicyLimits(data.limits),
    ...data.ancestors.map(captureToolPolicyLimits),
  ])
  const approval = captureToolPolicyApproval(data.approval, intent.deadlineAt)
  if (approval && intent.origin.source === 'external-mcp')
    throw new Refusal('approval-invalid')
  return approval
}

/** 同版本的复核可以收紧期限，审批所覆盖的展示绑定必须一致。 */
function sameApprovalRule(
  prior: ToolPolicyApprovalRequirement | null,
  current: ToolPolicyApprovalRequirement | null,
): boolean {
  if (prior === null || current === null) return prior === current
  return (
    prior.reason === current.reason &&
    prior.argumentsSummary === current.argumentsSummary &&
    prior.resourceScopeSummary === current.resourceScopeSummary
  )
}

/** 权威消费的私有记录必须与原审批及本次已落盘授权逐一对应。 */
function checkApprovalRecord(
  input: PersistedToolApproval | null,
  intent: Intent,
  authorization: ToolDispatchAuthorization,
  expected: ToolPolicyApprovalRequirement | null,
) {
  const { approval } = authorization
  if (approval === null && expected === null && input === null) return
  if (
    input === null ||
    approval === null ||
    expected === null ||
    intent.origin.source === 'external-mcp'
  )
    throw new Refusal('approval-invalid')
  const pending = PendingApprovalSchema.safeParse(input.request)
  const { turn, lineage } = intent.origin
  const { decision } = approval
  if (
    !pending.success ||
    input.closed !== null ||
    input.intentRevision !== intent.revision ||
    !sameToolData(input.decision, decision) ||
    !sameToolData(input.consumption, approval)
  )
    throw new Refusal('approval-invalid')
  const { data } = pending
  if (
    data.profileId !== intent.context.principal.profileId ||
    data.threadId !== turn.threadId ||
    data.turnId !== turn.turnId ||
    data.delegationId !==
      (lineage.type === 'delegation' ? lineage.delegationId : undefined) ||
    data.invocationId !== intent.invocationId ||
    data.approvalId !== decision.approvalId ||
    data.toolName !== intent.descriptor.reference.toolName ||
    data.argumentsDigest !== intent.argumentsDigest ||
    data.policyRevision !== authorization.policyRevision ||
    decision.decidedAt < data.requestedAt ||
    approval.consumedAt < decision.decidedAt ||
    authorization.authorizedAt < approval.consumedAt ||
    !sameToolData(expected, {
      reason: data.reason,
      argumentsSummary: data.argumentsSummary,
      resourceScopeSummary: data.resourceScopeSummary,
      expiresAt: data.expiresAt,
    })
  )
    throw new Refusal('approval-invalid')
}

type DispatchInput = Pick<
  ToolPolicyDispatchRequest,
  'evaluation' | 'authorization'
>

async function readDispatch(
  view: PersistenceReadView,
  intent: Intent,
  dispatch: DispatchInput,
) {
  const stored = await view.toolInvocations.read(intent.invocationId)
  if (
    stored?.status !== 'authorized' ||
    !sameToolData(stored.intent, intent) ||
    !sameToolData(stored.authorization, dispatch.authorization)
  )
    throw new Refusal('invalid-intent')
  const snapshot = captureToolInvocationSnapshot(stored)
  if (snapshot.status !== 'authorized') throw new Refusal('invalid-intent')
  const { evaluation, expiresAt } = captureToolPreparationBinding(
    dispatch.evaluation,
    snapshot,
  )
  const evidence = await view.toolInvocations.evidence(
    intent.invocationId,
    snapshot.revision,
  )
  if (evidence?.claimed !== true || evidence.observation !== null)
    throw new Refusal('invalid-intent')
  const expected = captureToolPolicyApproval(
    evaluation.approval,
    intent.deadlineAt,
  )
  checkApprovalRecord(
    await view.toolApprovals.read(intent.invocationId),
    intent,
    snapshot.authorization,
    expected,
  )
  return { evaluation, expiresAt, approval: expected }
}

type Checked =
  | { readonly receipt: Receipt; readonly error: ToolPolicyDenial }
  | {
      readonly receipt: Receipt & { readonly policyRevision: string }
      readonly error: null
      readonly approval: ToolPolicyApprovalRequirement | null
    }

/** 每次判定读取当前规则，派发还从同一只读事务核对原授权、占用和消费。 */
export function createPolicyService(
  input: PolicyServiceDependencies,
): PolicyService {
  const now = bindDependencyMethod(ownMember(input, 'clock'), 'now')
  const resolveTool = bindDependencyMethod(
    ownMember(input, 'registry'),
    'resolve',
  )
  const read = bindDependencyMethod(ownMember(input, 'persistence'), 'read')
  const resolvePolicy = bindDependencyMethod(input, 'resolvePolicy')

  function checkRegistration(intent: Intent) {
    const { scopeId, reference } = intent.descriptor
    if (
      !sameToolData(
        intent.descriptor,
        resolveTool(scopeId, reference)?.descriptor,
      )
    )
      throw new Refusal('tool-unavailable')
  }

  async function readPrior(
    request: ToolPolicyDispatchRequest,
    intent: Intent,
    binding: ToolPolicyBinding,
    signal: AbortSignal,
  ) {
    // 读取事务按同一原授权范围解析，正文仍与完整已提交快照比较。
    const authorization = snapshotToolJson(
      ownMember(request, 'authorization'),
    ) as ToolDispatchAuthorization | undefined
    const evaluation = snapshotToolJson(ownMember(request, 'evaluation')) as
      | DispatchInput['evaluation']
      | undefined
    if (
      !authorization ||
      !evaluation ||
      authorization.scopeId !== binding.scopeId ||
      authorization.invocationId !== binding.invocationId ||
      authorization.intentRevision !== binding.intentRevision
    )
      throw new Refusal('invalid-intent')
    const prior = await read(
      {
        access: 'read',
        hostEpoch: binding.hostEpoch,
        principal: binding.principal,
        authorization: {
          scopeId: binding.scopeId,
          policyRevision: identity(authorization.policyRevision),
        },
      },
      (view) => readDispatch(view, intent, { evaluation, authorization }),
      { signal },
    )
    return { ...prior, authorization }
  }

  async function check(
    request: ToolPolicyEvaluationRequest,
    dispatchRequest?: ToolPolicyDispatchRequest,
  ): Promise<Checked> {
    // 不带有效定位的请求不能发布可与任何调用匹配的回执。
    const raw = ownMember(request, 'intent')
    const receipt = {
      evaluationId: crypto.randomUUID(),
      invocationId: identity(ownMember(raw, 'invocationId')),
      intentRevision: identity(ownMember(raw, 'revision')),
      scopeId: identity(
        ownMember(
          ownMember(ownMember(raw, 'context'), 'authorization'),
          'scopeId',
        ),
      ),
      evaluatedAt: timestamp(now()),
    }
    let policyRevision: string | null = null
    let fused: ReturnType<typeof fuseToolSignals> | undefined
    let expiresAt = Infinity
    function checkStop() {
      receipt.evaluatedAt = Math.max(receipt.evaluatedAt, timestamp(now()))
      if (fused && toolSignalAborted(fused.signal))
        throw new Refusal('cancelled')
      if (receipt.evaluatedAt >= expiresAt)
        throw new Refusal('deadline-exceeded')
    }

    try {
      const { intent, signals } = capturePolicyRequest(request, raw)
      const { signal } = signals
      fused = signals
      expiresAt = intent.deadlineAt
      checkStop()
      checkRegistration(intent)
      const binding = captureToolPolicyBinding(intent)
      const prior = dispatchRequest
        ? await readPrior(dispatchRequest, intent, binding, signal)
        : null
      if (prior) {
        expiresAt = prior.expiresAt
        checkStop()
        if (
          timestamp(prior.evaluation.evaluatedAt) >
            prior.authorization.authorizedAt ||
          prior.authorization.authorizedAt > receipt.evaluatedAt
        )
          throw new Refusal('invalid-intent')
      }

      // 账本读取结束后再读当前策略，缩短最新撤权判定与实际调用的间隔。
      const current = await resolvePolicy(
        Object.freeze({
          phase: dispatchRequest ? 'dispatch' : 'preparation',
          binding,
          intent,
          signal,
        }),
      )
      checkStop()
      const { data, revision } = boundPolicy(current, binding)
      policyRevision = revision
      if (prior && prior.authorization.policyRevision !== revision)
        throw new Refusal('policy-changed')
      const approval = evaluateRules(intent, data)
      if (prior && !sameApprovalRule(prior.approval, approval))
        throw new Refusal('policy-changed')
      expiresAt = Math.min(expiresAt, approval?.expiresAt ?? Infinity)
      checkRegistration(intent)
      checkStop()
      return { receipt: { ...receipt, policyRevision }, error: null, approval }
    } catch (cause) {
      const code =
        fused && toolSignalAborted(fused.signal)
          ? 'cancelled'
          : cause instanceof Refusal
            ? cause.code
            : 'policy-unavailable'
      return {
        receipt: { ...receipt, policyRevision },
        error: Object.freeze({ code, message: messages[code] }),
      }
    } finally {
      fused?.dispose()
    }
  }

  return Object.freeze<PolicyService>({
    async evaluate(request) {
      const checked = await check(request)
      const phase = 'preparation'
      if (checked.error !== null)
        return Object.freeze({
          ...checked.receipt,
          phase,
          decision: 'deny',
          approval: null,
          error: checked.error,
        })
      const { approval, receipt } = checked
      return approval === null
        ? Object.freeze({
            ...receipt,
            phase,
            decision: 'allow',
            approval,
            error: null,
          })
        : Object.freeze({
            ...receipt,
            phase,
            decision: 'approval-required',
            approval,
            error: null,
          })
    },
    async revalidateDispatch(request) {
      const checked = await check(request, request)
      const phase = 'dispatch'
      return checked.error === null
        ? Object.freeze({
            ...checked.receipt,
            phase,
            decision: 'allow',
            error: null,
          })
        : Object.freeze({
            ...checked.receipt,
            phase,
            decision: 'deny',
            error: checked.error,
          })
    },
  })
}

/** 供 Host 捕获同一份不可变 intent，带直接持久化的相同字段校验。 */
export { captureToolIntent }
