/** 本地子接纳只从真实工具派发边界进入，发布后由现有 Controller 取得 owner。 */
import { isDeepStrictEqual as same } from 'node:util'
import type { TurnConfigurationSnapshot } from '@browseros/harness-core-api/configuration'
import type {
  CallerContext,
  TurnExecutionContext,
  TurnExecutionIdentity,
} from '@browseros/harness-core-api/execution-context'
import type {
  PersistedLocalDelegation,
  PersistedTurnAdmission,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeFailure,
  RuntimeReadOptions,
} from '@browseros/harness-core-api/runtime-facade'
import type { DelegationReference } from '@browseros/harness-protocol/app/item'
import { ThreadSchema } from '@browseros/harness-protocol/app/thread'
import {
  type TurnStartParams,
  TurnStartParamsSchema,
  type TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import {
  DelegationCreatedEventSchema,
  ItemUpdatedEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import {
  HARNESS_ERROR_CODES,
  type HarnessErrorCode,
} from '@browseros/harness-protocol/rpc/errors'
import { freeze, identity, record, timestamp } from '../access/execution-data'
import { captureCaller, readOptions } from '../access/service-boundary'
import type { CoreDependencies } from '../core-dependencies'
import type { DriverRegistry } from '../drivers/driver-registry'
import { CORE_PROJECTOR_VERSION, projectEvent } from '../events/project-event'
import {
  stageAdmissionFacts,
  stageThreadCreation,
} from '../persistence/admission-facts'
import { readLocalDelegationCommit } from '../persistence/commit-reconciliation'
import {
  appendLifecycleFact,
  captureWriteConfirmation,
  loadTurnProjection,
  saveTurnProjection,
} from '../persistence/projection-transaction'
import { activeToolDispatch } from '../tools/tool-dispatch'
import { observeTurnFact } from './observations'
import type { ThreadBindingResolver } from './thread-service'
import type { TurnAdmissionPending } from './turn-admission'

/** 任务参数没有父身份或授权字段。第一个文本项是任务，余项是有序业务输入。 */
export type LocalDelegationTask = Pick<TurnStartParams, 'budget'> & {
  readonly targetAgentId: string
  readonly task: string
  readonly input?: TurnStartParams['input']
}

export interface LocalDelegationLookup {
  readonly threadId: string
  readonly turnId: string
  readonly invocationId: string
}

export interface LocalDelegationReceipt {
  readonly delegation: DelegationReference
  readonly execution: TurnExecutionIdentity
  readonly receipt: TurnStartResult
}

export interface LocalDelegationPending {
  readonly parent: LocalDelegationLookup
  readonly delegation: DelegationReference
  readonly child: TurnAdmissionPending
}

export type LocalDelegationOutcome =
  | ({ readonly status: 'accepted' } & LocalDelegationReceipt)
  | ({ readonly status: 'replayed' } & LocalDelegationReceipt)
  | { readonly status: 'rejected'; readonly error: RuntimeFailure }
  | {
      readonly status: 'unconfirmed'
      readonly error: RuntimeFailure
      readonly pending: LocalDelegationPending
    }

type StoredAcceptance = LocalDelegationReceipt & {
  readonly status: 'accepted'
  readonly admission: PersistedTurnAdmission
}
type StoredOutcome =
  | Exclude<LocalDelegationOutcome, { status: 'accepted' }>
  | StoredAcceptance
type Outcome =
  | Exclude<LocalDelegationOutcome, { status: 'accepted' }>
  | (StoredAcceptance & { readonly context: TurnExecutionContext })
type Proof = NonNullable<ReturnType<typeof activeToolDispatch>>
type Dependencies = Pick<
  CoreDependencies,
  | 'hostEpoch'
  | 'callerAccess'
  | 'persistence'
  | 'clock'
  | 'ids'
  | 'admissionResolver'
> & {
  readonly observability?: CoreDependencies['observability']
  readonly driverRegistry: DriverRegistry
  readonly resolveBinding: ThreadBindingResolver
}

export function rejectLocalDelegation(
  code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
  message: string,
) {
  return freeze({
    status: 'rejected' as const,
    error: { message, data: { code, retryable: false } },
  })
}

function receipt(
  edge: PersistedLocalDelegation,
  admission: PersistedTurnAdmission,
) {
  return freeze({
    delegation: edge.reference,
    execution: edge.child,
    receipt: admission.receipt,
  })
}

export function captureLocalDelegationTask(input: LocalDelegationTask) {
  record(input)
  const { budget, input: items } = TurnStartParamsSchema.parse({
    threadId: 'local',
    clientRequestId: 'local',
    input: [{ type: 'text', text: input.task }, ...(input.input ?? [])],
    ...(input.budget === undefined ? {} : { budget: input.budget }),
  })
  return freeze({ targetAgentId: identity(input.targetAgentId), items, budget })
}

/** 新接纳与核对共用原调用查询；只在准备阶段调用可信配置端口。 */
export function createLocalDelegation(deps: Dependencies) {
  const {
    persistence,
    callerAccess,
    clock,
    ids,
    hostEpoch,
    admissionResolver,
    driverRegistry,
  } = deps

  function authorizeRead(
    caller: CallerContext,
    target: Pick<TurnExecutionIdentity, 'threadId' | 'turnId'>,
    options?: RuntimeReadOptions,
  ) {
    return callerAccess.resolve(
      caller,
      {
        method: 'turn/read',
        params: { threadId: target.threadId, turnId: target.turnId },
      },
      options,
    )
  }

  async function reconcile(
    inputCaller: CallerContext,
    input: LocalDelegationLookup,
    options?: RuntimeReadOptions,
  ) {
    const caller = captureCaller(inputCaller)
    record(input)
    const lookup = freeze({
      threadId: identity(input.threadId),
      turnId: identity(input.turnId),
      invocationId: identity(input.invocationId),
    })
    const query = readOptions(options)
    const access = await authorizeRead(caller, lookup, query)
    if (!access.ok) return { status: 'rejected' as const, error: access.error }
    const result = await persistence.read(
      access.value.scope,
      async (view) => {
        const edge = await view.delegations?.find(
          lookup.threadId,
          lookup.invocationId,
        )
        if (!edge || edge.parent.turnId !== lookup.turnId)
          return { status: 'not-observed' as const }
        const observed = await readLocalDelegationCommit(
          view,
          edge,
          access.value.scope.principal.profileId,
          () => query?.signal?.throwIfAborted(),
        )
        return freeze({
          status: 'confirmed' as const,
          ...receipt(edge, observed.admission),
          child: observed.child,
        })
      },
      query,
    )
    if (result.status !== 'confirmed') return result
    const childAccess = await authorizeRead(caller, result.execution, query)
    query?.signal?.throwIfAborted()
    return childAccess.ok
      ? result
      : { status: 'rejected' as const, error: childAccess.error }
  }

  async function admit(
    proof: Proof,
    task: ReturnType<typeof captureLocalDelegationTask>,
    parent:
      | {
          readonly context: TurnExecutionContext
          readonly configuration: TurnConfigurationSnapshot
        }
      | undefined,
    signal: AbortSignal,
    replayOnly: LocalDelegationPending | boolean,
    parentLive: () => boolean,
  ): Promise<Outcome> {
    const { snapshot, signal: toolSignal } = proof
    const { origin } = snapshot
    if (
      origin.source !== 'model' ||
      snapshot.intent.context.hostEpoch !== hostEpoch
    )
      return rejectLocalDelegation(
        HARNESS_ERROR_CODES.PERMISSION_DENIED,
        '委派要求本 Host 的模型工具调用',
      )
    const { turn, itemId } = origin
    const invocationId = snapshot.invocationId
    const principal = snapshot.intent.context.principal
    const caller = freeze({ type: 'internal' as const, hostEpoch, principal })
    const access = await authorizeRead(caller, turn)
    if (!access.ok) return { status: 'rejected', error: access.error }
    const profileId = principal.profileId
    const stale = () =>
      rejectLocalDelegation(
        HARNESS_ERROR_CODES.STALE_RESOURCE,
        '父调用已撤销、超限或不再运行',
      )
    const unknown = (pending: LocalDelegationPending) => ({
      status: 'unconfirmed' as const,
      pending,
      error: rejectLocalDelegation(
        HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
        '委派提交尚未确认，请按原父调用核对',
      ).error,
    })
    async function replay(view: PersistenceReadView): Promise<{
      child: TurnExecutionIdentity
      value: Extract<StoredOutcome, { status: 'replayed' | 'rejected' }>
    } | null> {
      const edge = await view.delegations?.find(turn.threadId, invocationId)
      if (!edge) return null
      const observed = await readLocalDelegationCommit(
        view,
        edge,
        profileId,
        () => {},
      )
      const original = observed.admission.request
      const matches =
        same(edge.parent, turn) &&
        edge.parentItemId === itemId &&
        edge.authorizationRevision === snapshot.revision &&
        edge.reference.targetAgentId === task.targetAgentId &&
        same(original.input, task.items) &&
        same(original.budget, task.budget)
      return {
        child: edge.child,
        value: matches
          ? { status: 'replayed', ...receipt(edge, observed.admission) }
          : rejectLocalDelegation(
              HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
              '原父工具调用已接纳不同的委派',
            ),
      }
    }
    async function authorizeReplay(
      child: TurnExecutionIdentity,
      value: Extract<StoredOutcome, { status: 'replayed' | 'rejected' }>,
    ) {
      const authorized = await authorizeRead(caller, child)
      return authorized.ok
        ? value
        : { status: 'rejected' as const, error: authorized.error }
    }
    const initial = await persistence.read(
      access.value.scope,
      async (view) => ({
        existing: await replay(view),
        parentItem: await view.items.read(turn.threadId, itemId),
        active:
          (await view.turns.read(turn.threadId, turn.turnId))?.turn.status ===
          'running',
      }),
    )
    if (initial.existing)
      return authorizeReplay(initial.existing.child, initial.existing.value)
    if (typeof replayOnly === 'object') return unknown(replayOnly)
    if (replayOnly)
      return rejectLocalDelegation(
        HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
        '子执行容量已满或 Host 已停止',
      )
    const parentItem = initial.parentItem
    if (
      !parent ||
      !same(parent.context.execution, turn) ||
      !same(parent.context.principal, principal) ||
      parent.context.lineage.type !== 'root' ||
      !initial.active ||
      parentItem?.turnId !== turn.turnId ||
      parentItem.payload.type !== 'tool_call' ||
      parentItem.payload.invocationId !== invocationId ||
      parentItem.payload.delegation
    )
      return stale()
    const { context: parentOwner, configuration: parentConfiguration } = parent
    const parentCard = { ...parentItem, payload: parentItem.payload }
    function stopped() {
      return (
        !parentLive() ||
        signal.aborted ||
        parentOwner.signal.aborted ||
        toolSignal.aborted ||
        activeToolDispatch(snapshot.intent) !== proof ||
        timestamp(clock.now()) >= proof.expiresAt
      )
    }
    if (stopped()) return stale()
    const child = await prepareChild()
    if (child.status === 'rejected') return child
    return commitChild(child)

    // 把固定配置和资源检查留在开启写事务前。
    async function prepareChild() {
      const binding = await deps.resolveBinding({
        hostEpoch,
        principal,
        source: 'delegation',
        parentConfiguration,
        agentDefinitionId: task.targetAgentId,
      })
      if (!binding.ok)
        return { status: 'rejected' as const, error: binding.error }
      if (binding.value.agentDefinitionId !== task.targetAgentId)
        return rejectLocalDelegation(
          HARNESS_ERROR_CODES.PERMISSION_DENIED,
          '当前策略未授权此委派目标',
        )
      if (stopped()) return stale()

      const execution = freeze({
        threadId: identity(ids.nextThreadId()),
        turnId: identity(ids.nextTurnId()),
        agentInstanceId: identity(ids.nextAgentInstanceId()),
      })
      const delegation = freeze({
        delegationId: crypto.randomUUID(),
        targetAgentId: task.targetAgentId,
        childThreadId: execution.threadId,
        childTurnId: execution.turnId,
      })
      const params = freeze(
        TurnStartParamsSchema.parse({
          threadId: execution.threadId,
          clientRequestId: crypto.randomUUID(),
          input: task.items,
          ...(task.budget === undefined ? {} : { budget: task.budget }),
        }),
      )
      const createdAt = timestamp(clock.now())
      const childThread = freeze(
        ThreadSchema.parse({
          threadId: execution.threadId,
          profileId,
          agentDefinitionId: binding.value.agentDefinitionId,
          driver: binding.value.driver.kind,
          title: '',
          archived: false,
          origin: {
            type: 'delegation',
            parentThreadId: turn.threadId,
            delegationId: delegation.delegationId,
          },
          createdAt,
          updatedAt: createdAt,
        }),
      )
      const childSignal = AbortSignal.any([
        signal,
        parentOwner.signal,
        toolSignal,
      ])
      const resolved = await admissionResolver
        .resolve(
          {
            caller,
            execution,
            params,
            thread: { thread: childThread, throughSeq: 1, activeTurnId: null },
            delegation: {
              approvedResources: snapshot.intent.resources,
              context: {
                hostEpoch,
                principal,
                execution: turn,
                authorization: parentOwner.authorization,
                budget: parentOwner.budget,
                deadlineAt: proof.expiresAt,
              },
              item: {
                ...parentCard,
                payload: { ...parentCard.payload, delegation },
              },
            },
          },
          childSignal,
        )
        .catch((cause: unknown) => {
          if (stopped()) return null
          throw cause
        })
      if (!resolved || stopped()) return stale()
      if (!resolved.ok)
        return { status: 'rejected' as const, error: resolved.error }
      const prepared = resolved.value
      // 只移交子 owner 的 signal；父与工具的撤销由 Controller 监督。
      const context = Object.freeze({ ...prepared.context, signal })
      const approved = snapshot.intent.resources
      const workspace = context.resources.workspace
      if (
        context.resources.scopeId === parentOwner.resources.scopeId ||
        (workspace !== null &&
          (!same(workspace, parentOwner.resources.workspace) ||
            !approved.some((ref) => same(ref, workspace)))) ||
        context.resources.references.some(
          (ref) =>
            !parentOwner.resources.references.some((allowed) =>
              same(ref, allowed),
            ) || !approved.some((allowed) => same(ref, allowed)),
        )
      )
        return rejectLocalDelegation(
          HARNESS_ERROR_CODES.PERMISSION_DENIED,
          '子资源超出父执行的授权范围',
        )
      const selected = driverRegistry.resolve(
        prepared.configuration.driver.kind,
        prepared.configuration.driver.capabilities,
      )
      if (!selected.ok)
        return { status: 'rejected' as const, error: selected.error }
      return {
        status: 'prepared' as const,
        prepared,
        context,
        childThread,
        childSignal,
        execution,
        delegation,
        params,
      }
    }

    // 同一写事务内完成两条流及私有预留，确认后才产生可移交的上下文。
    async function commitChild(
      child: Extract<
        Awaited<ReturnType<typeof prepareChild>>,
        { status: 'prepared' }
      >,
    ): Promise<Outcome> {
      const {
        prepared,
        context,
        childThread,
        childSignal,
        execution,
        delegation,
        params,
      } = child
      const pending = freeze({
        parent: { threadId: turn.threadId, turnId: turn.turnId, invocationId },
        delegation,
        child: {
          hostEpoch,
          principal,
          request: params,
          proposedExecution: execution,
        },
      })
      const inputItemId = identity(ids.nextItemId())
      const checkOwner = () => {
        if (
          stopped() ||
          (context.deadlineAt !== null &&
            timestamp(clock.now()) >= context.deadlineAt)
        )
          throw new Error('委派接纳已撤销或过期')
      }
      let called = false
      let decision:
        | { action: 'commit' | 'rollback'; value: StoredOutcome }
        | undefined
      let replayedChild: TurnExecutionIdentity | undefined
      let createdFact: Parameters<typeof observeTurnFact>[2] | undefined
      function decide(action: 'commit' | 'rollback', value: StoredOutcome) {
        decision = { action, value }
        return decision
      }
      const result = await persistence
        .write(
          prepared.persistenceScope,
          async (tx) => {
            if (called) throw new Error('委派接纳回调不能重跑')
            called = true
            if (
              !tx.delegations ||
              !tx.insertLocalDelegation ||
              tx.projectorVersion !== CORE_PROJECTOR_VERSION
            )
              return decide(
                'rollback',
                rejectLocalDelegation(
                  HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
                  '持久化后端不支持本地委派',
                ),
              )
            const existing = await replay(tx)
            if (existing) {
              replayedChild = existing.child
              return decide('rollback', existing.value)
            }
            const thread = await tx.threads.read(turn.threadId)
            const currentTurn = await tx.turns.read(turn.threadId, turn.turnId)
            const invocation = await tx.toolInvocations.read(invocationId)
            if (
              stopped() ||
              !thread ||
              thread.activeTurnId !== turn.turnId ||
              thread.thread.archived ||
              currentTurn?.turn.status !== 'running' ||
              !invocation ||
              (invocation.status !== 'authorized' &&
                invocation.status !== 'dispatched') ||
              !same(invocation.intent, snapshot.intent) ||
              !same(invocation.authorization, snapshot.authorization)
            )
              return decide('rollback', stale())
            const before = await loadTurnProjection(
              tx,
              thread,
              turn.turnId,
              checkOwner,
            )
            const item = before.items.find((entry) => entry.itemId === itemId)
            if (
              !item ||
              item.turnId !== turn.turnId ||
              item.payload.type !== 'tool_call' ||
              item.payload.invocationId !== invocationId ||
              item.payload.delegation
            )
              return decide('rollback', stale())
            const payload = item.payload
            const child = await stageThreadCreation(tx, childThread)
            const facts = await stageAdmissionFacts(
              tx,
              child,
              prepared,
              inputItemId,
              checkOwner,
            )
            const created = DelegationCreatedEventSchema.parse(
              await appendLifecycleFact(
                tx,
                thread,
                thread.throughSeq,
                (position) =>
                  DelegationCreatedEventSchema.parse({
                    ...position,
                    type: 'delegation/created',
                    turnId: turn.turnId,
                    itemId,
                    payload: { invocationId, delegation },
                  }),
              ),
            )
            const edge: PersistedLocalDelegation = {
              parent: turn,
              parentItemId: itemId,
              parentInvocationId: invocationId,
              authorizationRevision: snapshot.revision,
              reference: delegation,
              child: execution,
              childRequestId: params.clientRequestId,
              parentSeq: created.seq,
            }
            if (!(await tx.insertLocalDelegation(edge)))
              return decide('rollback', stale())
            const updated = await appendLifecycleFact(
              tx,
              thread,
              created.seq,
              (position) =>
                ItemUpdatedEventSchema.parse({
                  ...position,
                  type: 'item/updated',
                  turnId: turn.turnId,
                  itemId,
                  payload: {
                    item: {
                      ...item,
                      updatedAt: Math.max(
                        item.updatedAt,
                        Date.parse(position.occurredAt),
                      ),
                      lastSeq: position.seq,
                      payload: { ...payload, delegation },
                    },
                  },
                }),
            )
            const state = projectEvent(projectEvent(before, created), updated)
            await saveTurnProjection(
              tx,
              before,
              state,
              currentTurn.turn,
              currentTurn.turn,
              [created, updated],
            )
            checkOwner()
            createdFact = facts.createdFact
            return decide('commit', {
              status: 'accepted',
              ...receipt(edge, facts.admission),
              admission: facts.admission,
            })
          },
          { signal: childSignal },
        )
        .catch(() => null)
      const confirmation = captureWriteConfirmation(result)
      if (confirmation?.status === 'failed') {
        if (stopped()) return stale()
        throw confirmation.cause
      }
      if (
        !called ||
        !decision ||
        (decision.action === 'commit'
          ? confirmation?.status !== 'committed'
          : confirmation?.status !== 'rolled-back')
      )
        return unknown(pending)
      if (createdFact) observeTurnFact(deps.observability, context, createdFact)
      if (
        replayedChild &&
        (decision.value.status === 'replayed' ||
          decision.value.status === 'rejected')
      )
        return authorizeReplay(replayedChild, decision.value)
      return decision.value.status === 'accepted'
        ? { ...decision.value, context }
        : decision.value
    }
  }

  return { admit, reconcile }
}

export type LocalDelegation = ReturnType<typeof createLocalDelegation>
