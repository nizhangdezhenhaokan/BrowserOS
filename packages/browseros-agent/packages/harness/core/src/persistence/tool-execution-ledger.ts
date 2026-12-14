import type {
  CallerContext,
  ExecutionContext,
} from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistedToolApproval,
  PersistenceDecision,
  PersistenceEventPosition,
  PersistenceScope,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolInvocationReadRequest,
  ToolInvocationSnapshot,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type ApprovalRespondParams,
  ApprovalRespondParamsSchema,
  type ApprovalRespondResult,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import type { ItemPayload } from '@browseros/harness-protocol/app/item'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import {
  captureAuthorization,
  capturePrincipal,
  identity,
  timestamp,
} from '../access/execution-data'
import { captureCaller } from '../access/service-boundary'
import { projectEvent } from '../events/project-event'
import type { ToolExecutionLedger } from '../tools/tool-executor'
import { sameToolData } from '../tools/tool-json'
import { captureToolInvocationSnapshot } from '../tools/tool-result'
import {
  appendLifecycleFact,
  loadTurnProjection,
  saveTurnProjection,
} from './projection-transaction'

type WriteScope = Extract<PersistenceScope, { access: 'write' }>
type TurnOrigin = Exclude<
  ToolInvocationSnapshot['origin'],
  { source: 'external-mcp' }
>
type Authorized = Parameters<ToolExecutionLedger['claimDispatch']>[0]
export type ApprovalRejection =
  | typeof HARNESS_ERROR_CODES.STALE_RESOURCE
  | typeof HARNESS_ERROR_CODES.APPROVAL_EXPIRED
  | typeof HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT
/** 产品在原写事务内证明审批归属，并提供原授权的同步提交复核。 */
export type ApprovalTargetGuard = (
  tx: PersistenceTransaction,
  approval: PersistedToolApproval,
  snapshot: ToolInvocationSnapshot | null,
) => Promise<(() => boolean) | null>
type AccessRequest =
  | { readonly method: 'tool/read'; readonly invocationId: string }
  | {
      readonly method: 'approval/respond'
      readonly params: Readonly<ApprovalRespondParams>
    }

export interface ToolExecutionLedgerDependencies {
  readonly persistence: HarnessPersistence
  readonly now: () => number
  /** 产品鉴权逐次解析读取或答复的权限，Storage 进一步核对原调用归属。 */
  readonly resolveAccess: (
    caller: CallerContext,
    request: AccessRequest,
    signal: AbortSignal,
  ) => Promise<PersistenceScope>
  /** 原运行 owner、授权版本与预算在占用事务内核验。 */
  readonly verifyDispatchClaim: (
    tx: PersistenceTransaction,
    snapshot: Authorized,
  ) => Promise<boolean>
}

function turnOrigin(snapshot: ToolInvocationSnapshot): TurnOrigin {
  if (snapshot.origin.source === 'external-mcp')
    throw new Error('SQLite 工具账本需要真实 Thread 和 Turn')
  return snapshot.origin
}

function writeScope(
  context: Pick<ExecutionContext, 'hostEpoch' | 'principal' | 'authorization'>,
): WriteScope {
  const { scopeId, policyRevision } = captureAuthorization(
    context.authorization,
  )
  return {
    access: 'write',
    hostEpoch: identity(context.hostEpoch),
    principal: capturePrincipal(context.principal),
    authorization: { scopeId, policyRevision },
  }
}

function checked<T extends ToolInvocationSnapshot>(input: T): T {
  return captureToolInvocationSnapshot(input) as T
}

function decide<T>(ok: boolean, value: T): PersistenceDecision<T> {
  return { action: ok ? 'commit' : 'rollback', value }
}

/** 原决定、公开事实和审批卡在同一事务中写入。 */
async function recordApprovalDecision(
  tx: PersistenceTransaction,
  snapshot: ToolInvocationSnapshot,
  approval: PersistedToolApproval,
  params: ApprovalRespondParams,
  at: number,
) {
  const projection = await bindThread(tx, turnOrigin(snapshot))
  if (
    projection.turn.status !== 'running' &&
    projection.turn.status !== 'waiting_approval'
  )
    return null
  const fact = await projection.append((position) => ({
    ...position,
    type: 'approval/decided',
    turnId: params.turnId,
    itemId: approval.itemId,
    payload: {
      result: {
        ...params,
        status: 'recorded',
        decidedAt: at,
        decidedSeq: position.seq,
      },
    },
  }))
  if (fact.type !== 'approval/decided') throw new Error('审批决定事实类型无效')
  const decision = fact.payload.result
  await projection.card(
    approval.itemId,
    {
      type: 'approval',
      status: 'decided',
      request: approval.request,
      resolution: decision,
    },
    true,
  )
  await tx.toolApprovals.decide(decision)
  await projection.save()
  return decision
}

function approvalCommitCheck(
  now: () => number,
  expiresAt: number,
  canCommit: () => boolean,
) {
  return () => {
    if (timestamp(now()) >= expiresAt)
      return { value: HARNESS_ERROR_CODES.APPROVAL_EXPIRED }
    if (!canCommit()) return { value: HARNESS_ERROR_CODES.STALE_RESOURCE }
  }
}

/** 使用本次事务的记录和当前策略区分审批过期与原绑定失效。 */
function pendingApprovalRejection(
  approval: PersistedToolApproval,
  at: number,
  policyRevision: string,
) {
  if (approval.closed === 'expired' || at >= approval.request.expiresAt)
    return HARNESS_ERROR_CODES.APPROVAL_EXPIRED
  if (
    approval.closed ||
    at < approval.request.requestedAt ||
    policyRevision !== approval.request.policyRevision
  )
    return HARNESS_ERROR_CODES.STALE_RESOURCE
  return null
}

/** 使用既有事件追加、投影及前态核对，私有仓储和展示由同一写事务提交。 */
async function bindThread(tx: PersistenceTransaction, origin: TurnOrigin) {
  const { threadId, turnId } = origin.turn
  const found = await tx.threads.read(threadId)
  if (!found) throw new Error('工具账本缺少所属 Thread')
  const thread = found
  const before = await loadTurnProjection(tx, thread, turnId, () => {})
  const turn = before.turns.find((turn) => turn.turnId === turnId)
  if (!turn) throw new Error('工具账本缺少所属 Turn')
  const events: HarnessLifecycleEvent[] = []
  let current = before

  async function append(
    create: (position: PersistenceEventPosition) => HarnessLifecycleEvent,
  ) {
    const fact = await appendLifecycleFact(
      tx,
      thread,
      current.snapshot.throughSeq,
      create,
    )
    events.push(fact)
    current = projectEvent(current, fact)
    return fact
  }

  async function card(itemId: string, payload: ItemPayload, complete = false) {
    const prior = current.items.find((item) => item.itemId === itemId)
    if (prior && prior.turnId !== turnId)
      throw new Error('工具账本展示 Item 与 Turn 不一致')
    await append((position) => {
      const at = Date.parse(position.occurredAt)
      return {
        ...position,
        type: prior
          ? complete
            ? 'item/completed'
            : 'item/updated'
          : 'item/created',
        turnId,
        itemId,
        payload: {
          item: {
            profileId: position.profileId,
            threadId,
            turnId,
            itemId,
            createdAt: prior?.createdAt ?? at,
            updatedAt: Math.max(prior?.updatedAt ?? at, at),
            createdSeq: prior?.createdSeq ?? position.seq,
            lastSeq: position.seq,
            payload,
          },
        },
      }
    })
  }

  async function toolCard(snapshot: ToolInvocationSnapshot, summary = '') {
    if (snapshot.intent === null) return
    const existing = current.items.find((item) => item.itemId === origin.itemId)
    const before = existing?.payload
    if (
      before &&
      (before.type !== 'tool_call' ||
        before.invocationId !== snapshot.invocationId)
    )
      throw new Error('工具账本展示 Item 已绑定其他调用')
    const output = 'output' in snapshot ? snapshot.output : null
    const delegation = output?.delegation ?? before?.delegation
    await card(
      origin.itemId,
      {
        type: 'tool_call',
        status: snapshot.status,
        invocationId: snapshot.invocationId,
        toolName: snapshot.tool.toolName,
        argumentsDigest: snapshot.intent.argumentsDigest,
        argumentsSummary: before?.argumentsSummary ?? summary,
        resultSummary: snapshot.status === 'succeeded' ? '' : null,
        error:
          'error' in snapshot && snapshot.error
            ? { code: snapshot.error.code, message: '工具调用未能确认成功' }
            : null,
        artifactIds: [...(output?.artifactIds ?? [])],
        ...(delegation ? { delegation } : {}),
      },
      'output' in snapshot,
    )
  }

  return {
    append,
    card,
    toolCard,
    turn,
    async save() {
      if (current !== before)
        await saveTurnProjection(tx, before, current, turn, turn, events)
    },
  }
}

/** 工具执行只通过统一事务推进，提交失败和未知结果直接交回 Executor 核对。 */
export function createToolExecutionLedger({
  persistence,
  now,
  resolveAccess,
  verifyDispatchClaim,
}: ToolExecutionLedgerDependencies) {
  /** 幂等回执也要通过产品归属核验，只有新决定需要活授权。 */
  async function decideApproval(
    tx: PersistenceTransaction,
    params: ApprovalRespondParams,
    policyRevision: string,
    guard: ApprovalTargetGuard | undefined,
  ): Promise<PersistenceDecision<ApprovalRespondResult | ApprovalRejection>> {
    const { STALE_RESOURCE, APPROVAL_EXPIRED, REQUEST_ID_CONFLICT } =
      HARNESS_ERROR_CODES
    const approval = await tx.toolApprovals.read(params.invocationId)
    if (
      !approval ||
      approval.request.approvalId !== params.approvalId ||
      approval.request.threadId !== params.threadId ||
      approval.request.turnId !== params.turnId
    )
      return decide(false, STALE_RESOURCE)
    const boundInvocation = guard
      ? await tx.toolInvocations.read(params.invocationId)
      : null
    const canCommit = guard
      ? await guard(tx, approval, boundInvocation)
      : undefined
    if (canCommit === null) return decide(false, STALE_RESOURCE)
    if (approval.decision)
      return decide(
        false,
        approval.decision.decision === params.decision
          ? approval.decision
          : REQUEST_ID_CONFLICT,
      )
    const at = timestamp(now())
    const rejection = pendingApprovalRejection(approval, at, policyRevision)
    if (rejection) return decide(false, rejection)
    if (canCommit && !canCommit()) return decide(false, STALE_RESOURCE)
    const snapshot =
      boundInvocation ?? (await tx.toolInvocations.read(params.invocationId))
    if (
      snapshot?.status !== 'prepared' ||
      snapshot.intent?.revision !== approval.intentRevision
    )
      return decide(false, STALE_RESOURCE)
    const decision = await recordApprovalDecision(
      tx,
      snapshot,
      approval,
      params,
      at,
    )
    if (!decision) return decide(false, STALE_RESOURCE)
    const { expiresAt } = approval.request
    if (timestamp(now()) >= expiresAt) return decide(false, APPROVAL_EXPIRED)
    return {
      action: 'commit',
      value: decision,
      ...(canCommit && {
        checkCommit: approvalCommitCheck(now, expiresAt, canCommit),
      }),
    }
  }

  async function access(
    input: CallerContext,
    request: AccessRequest,
    signal: AbortSignal,
  ): Promise<PersistenceScope> {
    const caller = captureCaller(input)
    signal.throwIfAborted()
    const scope = await resolveAccess(caller, request, signal)
    signal.throwIfAborted()
    const principal =
      caller.type === 'internal' ? caller.principal : caller.session
    if (
      scope.hostEpoch !== caller.hostEpoch ||
      scope.principal.profileId !== principal.profileId ||
      scope.principal.subjectId !== principal.subjectId ||
      scope.access !== (request.method === 'tool/read' ? 'read' : 'write')
    )
      throw new Error('工具账本授权范围与实际 Caller 不一致')
    return scope
  }

  function write<T>(
    context: Parameters<typeof writeScope>[0],
    value: T,
    work: (tx: PersistenceTransaction) => Promise<boolean>,
    signal?: AbortSignal,
  ) {
    return persistence.write(
      writeScope(context),
      async (tx) => decide(await work(tx), value),
      signal === undefined ? undefined : { signal },
    )
  }

  const ledger: ToolExecutionLedger = {
    admit(input, context, signal) {
      const snapshot = checked(input)
      const { origin } = snapshot
      if (
        snapshot.intent !== null ||
        (origin.source === 'external-mcp'
          ? context.execution !== undefined || context.lineage !== undefined
          : !sameToolData(context.execution, origin.turn) ||
            !sameToolData(context.lineage, origin.lineage))
      )
        throw new Error('工具接纳与原 Turn 执行上下文不一致')
      return write(
        context,
        snapshot,
        ({ toolInvocations }) =>
          toolInvocations.admit({ ...snapshot, origin, intent: null }),
        signal,
      )
    },
    requestApproval(input, pending, signal) {
      const previous = checked(input)
      const snapshot = checked(pending.snapshot)
      const approval = PendingApprovalSchema.parse(pending.approval)
      const origin = turnOrigin(snapshot)
      const delegationId =
        origin.lineage.type === 'delegation'
          ? origin.lineage.delegationId
          : undefined
      if (approval.delegationId !== delegationId)
        throw new Error('审批请求与原委派绑定不一致')
      // 审批卡与工具卡各有独立身份。
      const itemId = crypto.randomUUID()
      return write(
        snapshot.intent.context,
        { snapshot, approval },
        async (tx) => {
          if (timestamp(now()) >= approval.expiresAt) return false
          if (!(await tx.toolInvocations.advance(previous, snapshot)))
            return false
          const projection = await bindThread(tx, origin)
          await projection.toolCard(snapshot, approval.argumentsSummary)
          await projection.card(itemId, {
            type: 'approval',
            request: approval,
            status: 'pending',
            resolution: null,
          })
          const requested = await projection.append((position) => ({
            ...position,
            type: 'approval/requested',
            turnId: origin.turn.turnId,
            itemId,
            payload: { approval },
          }))
          await tx.toolApprovals.insert({
            request: approval,
            itemId,
            requestedSeq: requested.seq,
            intentRevision: snapshot.intent.revision,
            decision: null,
            closed: null,
            consumption: null,
          })
          await projection.save()
          return timestamp(now()) < approval.expiresAt
        },
        signal,
      )
    },
    authorize(input, next, evaluation, pending, signal) {
      const previous = checked(input)
      const snapshot = checked(next)
      const { authorization, intent } = snapshot
      const requiresApproval = evaluation.decision === 'approval-required'
      if (
        evaluation.invocationId !== snapshot.invocationId ||
        evaluation.intentRevision !== intent.revision ||
        evaluation.policyRevision !== authorization.policyRevision ||
        evaluation.scopeId !== authorization.scopeId ||
        requiresApproval !== (pending !== null) ||
        requiresApproval !== (authorization.approval !== null)
      )
        throw new Error('工具授权与原策略决定不一致')
      return write(
        intent.context,
        snapshot,
        async (tx) => {
          const at = timestamp(now())
          if (
            at >= intent.deadlineAt ||
            (pending !== null && at >= pending.expiresAt)
          )
            return false
          if (pending !== null) {
            const stored = await tx.toolApprovals.read(snapshot.invocationId)
            if (!stored || !sameToolData(stored.request, pending)) return false
          }
          if (!(await tx.toolInvocations.advance(previous, snapshot)))
            return false
          if (snapshot.origin.source !== 'external-mcp') {
            const projection = await bindThread(tx, snapshot.origin)
            await projection.toolCard(snapshot)
            await projection.save()
          }
          return (
            timestamp(now()) <
            Math.min(intent.deadlineAt, pending?.expiresAt ?? Infinity)
          )
        },
        signal,
      )
    },
    claimDispatch(input, signal) {
      const snapshot = checked(input)
      const { origin } = snapshot
      return write(
        snapshot.intent.context,
        snapshot,
        async (tx) => {
          if (origin.source !== 'external-mcp') {
            const current = await tx.turns.read(
              origin.turn.threadId,
              origin.turn.turnId,
            )
            if (current?.turn.status !== 'running') return false
          }
          const approval = await tx.toolApprovals.read(snapshot.invocationId)
          const deadline = Math.min(
            snapshot.intent.deadlineAt,
            approval?.request.expiresAt ?? Infinity,
          )
          if (timestamp(now()) >= deadline) return false
          // 核对原版本和占用后再核销预算。核销失败时随事务撤销占用。
          return (
            (await tx.toolInvocations.claim(snapshot)) &&
            (await verifyDispatchClaim(tx, snapshot)) &&
            (origin.source !== 'external-mcp' ||
              (await tx.toolInvocations.withinDispatchBudget(snapshot))) &&
            timestamp(now()) < deadline
          )
        },
        signal,
      )
    },
    recordDispatch(input, next) {
      const previous = checked(input)
      const snapshot = checked(next)
      return write(snapshot.intent.context, snapshot, async (tx) => {
        if (!(await tx.toolInvocations.advance(previous, snapshot)))
          return false
        if (snapshot.origin.source !== 'external-mcp') {
          const projection = await bindThread(tx, snapshot.origin)
          await projection.toolCard(snapshot)
          await projection.save()
        }
        return true
      })
    },
    settle(input, next, context) {
      const previous = checked(input)
      const snapshot = checked(next)
      return write(context, snapshot, async (tx) => {
        if (!(await tx.toolInvocations.advance(previous, snapshot)))
          return false
        if (snapshot.origin.source === 'external-mcp') return true
        const approval = await tx.toolApprovals.read(snapshot.invocationId)
        if (snapshot.intent === null && !approval) return true
        const origin = turnOrigin(snapshot)
        const projection = await bindThread(tx, origin)
        await projection.toolCard(snapshot)
        if (
          approval &&
          approval.decision === null &&
          approval.closed === null
        ) {
          const { itemId, request } = approval
          const closed =
            snapshot.updatedAt >= request.expiresAt ? 'expired' : 'cancelled'
          await projection.append((position) => ({
            ...position,
            type:
              closed === 'expired' ? 'approval/expired' : 'approval/cancelled',
            turnId: origin.turn.turnId,
            itemId,
            payload: { approval: request },
          }))
          await projection.card(
            itemId,
            { type: 'approval', request, status: closed, resolution: null },
            true,
          )
          await tx.toolApprovals.close(snapshot.invocationId, closed)
        }
        await projection.save()
        return true
      })
    },
    retainObservation(record) {
      const snapshot = checked(record.snapshot)
      return write(
        snapshot.intent.context,
        { snapshot, observation: record.observation },
        ({ toolInvocations }) =>
          toolInvocations.retain(snapshot, record.observation),
      )
    },
    async read({ caller, invocationId, signal }) {
      const scope = await access(
        caller,
        { method: 'tool/read', invocationId: identity(invocationId) },
        signal,
      )
      const snapshot = await persistence.read(
        scope,
        (view) => view.toolInvocations.read(invocationId),
        { signal },
      )
      return snapshot === null ? null : captureToolInvocationSnapshot(snapshot)
    },
  }

  return Object.freeze({
    ...ledger,
    /** 私有审计复用 Executor 的历史快照校验，不赋予旧 Host 继续写入的能力。 */
    async readAudit(
      scope: Extract<PersistenceScope, { access: 'read' }>,
      clientId: string,
      auditId: string,
      signal: AbortSignal,
      revision?: string,
    ) {
      const target = {
        clientId: identity(clientId),
        auditId: identity(auditId),
      }
      const principal = capturePrincipal(scope.principal)
      return persistence.read(
        scope,
        async (view) => {
          if (!view.toolInvocations.readAudit)
            throw new Error('持久化后端缺少独立工具审计读取')
          const result = await view.toolInvocations.readAudit(target, revision)
          if (!result) return null
          const snapshot = captureToolInvocationSnapshot(result.snapshot)
          if (
            snapshot.origin.source !== 'external-mcp' ||
            !sameToolData(snapshot.origin, {
              source: 'external-mcp',
              ...target,
            }) ||
            (snapshot.intent &&
              (!sameToolData(snapshot.intent.context.principal, principal) ||
                snapshot.intent.context.hostEpoch !== result.hostEpoch))
          )
            throw new Error('私有工具审计的来源不一致')
          return { ...result, snapshot }
        },
        { signal },
      )
    },
    /** 审批服务只读已提交的原决定，等待与通知由调用方监督。 */
    async readApproval({
      caller,
      invocationId,
      signal,
    }: ToolInvocationReadRequest) {
      const scope = await access(
        caller,
        { method: 'tool/read', invocationId: identity(invocationId) },
        signal,
      )
      return persistence.read(
        scope,
        (view) => view.toolApprovals.read(invocationId),
        { signal, priority: 'control' },
      )
    },
    /** 真实答复生成持久决定和公共事实，重复同答复保留第一份凭据。 */
    async respondApproval(
      caller: CallerContext,
      input: Readonly<ApprovalRespondParams>,
      signal: AbortSignal,
      onRejected?: (code: ApprovalRejection) => void,
      guard?: ApprovalTargetGuard,
    ) {
      const params = Object.freeze(ApprovalRespondParamsSchema.parse(input))
      const scope = await access(
        caller,
        { method: 'approval/respond', params },
        signal,
      )
      if (scope.access !== 'write') throw new Error('审批答复需要写范围')
      const receipt = await persistence.write(
        scope,
        (tx) =>
          decideApproval(tx, params, scope.authorization.policyRevision, guard),
        { signal, priority: 'control' },
      )
      // 仅在确认回滚后报告拒绝原因，保留现有调用方的原提交收据形状。
      if (
        receipt.status === 'rolled-back' &&
        typeof receipt.value === 'string'
      ) {
        onRejected?.(receipt.value)
        return { ...receipt, value: null }
      }
      if (receipt.status === 'committed' || receipt.status === 'rolled-back') {
        if (typeof receipt.value === 'string')
          throw new Error('审批提交携带拒绝原因')
        return { ...receipt, value: receipt.value }
      }
      return receipt
    },
  })
}
