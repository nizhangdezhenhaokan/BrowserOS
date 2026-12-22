/** 将单次模型监督接入原请求和结算事务，并从持久事实读取内部历史。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import {
  type ContextHistorySnapshot,
  type ContextHistoryUnit,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import {
  checkpointHistoryUnit,
  effectiveHistoryRevision,
} from '@browseros/harness-core-api/ports/context-data'
import type {
  ModelCallIdentity,
  ModelMessage,
  ModelPrepareRequest,
  ModelRequestSnapshot,
  ModelService,
} from '@browseros/harness-core-api/ports/model'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import type { Observability } from '@browseros/harness-core-api/ports/observability'
import type {
  HarnessPersistence,
  ModelAttemptTarget,
  PersistedModelHistoryFacts,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import type { ContextEvidence } from '@browseros/harness-protocol/app/inspection'
import { captureExecution, capturePrincipal } from '../access/execution-data'
import type { CoreClock } from '../core-dependencies'
import { createModelAttemptBudget } from '../loop/model-attempt-budget'
import {
  type ModelAttemptReport,
  type ModelRunOptions,
  superviseModelRun,
} from '../loop/model-run-supervisor'

import {
  observeOperation,
  observeUsage,
  turnTrace,
} from '../runtime/observations'

type WriteScope = Extract<PersistenceScope, { access: 'write' }>
type WriteStatus = PersistenceWriteResult<boolean>['status']
type HistoryAttempt = PersistedModelHistoryFacts['attempts'][number]
type HistoryTool = PersistedModelHistoryFacts['tools'][number]

type LedgerRunOptions = Omit<ModelRunOptions, 'recordRequest'> & {
  /** 组装完成后提供这份完整输入的 token 上界。 */
  readonly contextEvidence?: () => ContextEvidence
  readonly inputUpperBoundTokens?: (request: ModelRequestSnapshot) => number
  /** 可信预算检查与首次接纳共用写事务，拒绝时一起回滚。 */
  readonly authorizeAttempt?: (
    tx: PersistenceTransaction,
    request: ModelRequestSnapshot,
  ) => Promise<boolean>
}

/** 有效历史的提交前试算与持久重放使用同一 revision 编码。 */
export function historyDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function attemptKey(turnId: string, call: ModelCallIdentity) {
  return JSON.stringify([turnId, call.modelRequestId, call.attempt])
}

/** 截断结果保留在账本，正常停止或完整工具提议才可进入下一步。 */
function usableResponse(
  observation: Pick<ModelAttemptReport, 'status' | 'result'> | null,
) {
  const result = observation?.result
  return observation?.status === 'completed' &&
    result?.status === 'completed' &&
    (result.finishReason === 'stop' || result.finishReason === 'tool-calls')
    ? result
    : null
}

/** 普通步骤和压缩都须在原接纳的 running 槽位上继续。 */
export async function isActiveModelExecution(
  view: PersistenceReadView,
  context: TurnExecutionContext,
): Promise<boolean> {
  const { threadId, turnId } = context.execution
  const current = await view.turns.read(threadId, turnId)
  if (current?.turn.status !== 'running') return false
  const admission = await view.admissions.find(
    threadId,
    current.turn.clientRequestId,
  )
  const original = admission?.context
  return (
    original !== undefined &&
    original.hostEpoch === context.hostEpoch &&
    isDeepStrictEqual(original.principal, context.principal) &&
    isDeepStrictEqual(original.execution, context.execution) &&
    isDeepStrictEqual(original.lineage, context.lineage) &&
    isDeepStrictEqual(original.authorization, context.authorization) &&
    isDeepStrictEqual(original.budget, context.budget) &&
    original.deadlineAt === context.deadlineAt
  )
}

/** 只有完成的普通 step 可进入历史，所有工具提议都须配到原调用的已落盘反馈。 */
function modelUnit(
  attempt: HistoryAttempt,
  tools: readonly HistoryTool[],
  activeTurnId: string | null,
): ContextHistoryUnit | null {
  const { call, turnId, settlement } = attempt
  const result = usableResponse(settlement)
  if (call.purpose.type !== 'step' || result === null) return null
  const messages: [ModelMessage, ...ModelMessage[]] = [result.response]
  const sources: [
    ContextHistoryUnit['sources'][number],
    ...ContextHistoryUnit['sources'][number][],
  ] = [{ type: 'model-response', turnId, call, status: result.status }]
  let retention: ContextHistoryUnit['retention'] =
    activeTurnId === turnId ? 'required' : 'compactable'
  const matched = new Set<string>()
  const byProposal = new Map<string, HistoryTool>()
  for (const tool of tools) {
    if (
      !isDeepStrictEqual(tool.origin.call, call) ||
      byProposal.has(tool.origin.modelCallId)
    )
      throw new Error('内部历史工具调用与原模型尝试不一致')
    byProposal.set(tool.origin.modelCallId, tool)
  }
  for (const part of result.response.content) {
    if (part.type !== 'tool-call') continue
    if (matched.has(part.modelCallId))
      throw new Error('内部历史模型工具提议重复')
    matched.add(part.modelCallId)
    const tool = byProposal.get(part.modelCallId)
    if (tool === undefined || !('output' in tool)) return null
    if (tool.tool.toolName !== part.toolName)
      throw new Error('内部历史工具名称与原模型提议不一致')
    if (tool.status === 'indeterminate') retention = 'required'
    sources.push({
      type: 'tool-invocation',
      turnId,
      invocationId: tool.invocationId,
    })
    messages.push({
      role: 'tool',
      modelCallId: part.modelCallId,
      invocationId: tool.invocationId,
      status: tool.status,
      content: tool.output?.modelContent ?? [],
    })
  }
  if (matched.size !== byProposal.size)
    throw new Error('内部历史包含无原提议的工具调用')
  return {
    unitId: `model:${attemptKey(turnId, call)}`,
    retention,
    sources,
    messages,
  }
}

/** 未配对的尝试只有账本位置，缺少其他可见单元须拒绝整份历史。 */
function orderHistoryUnits(
  byId: Map<string, ContextHistoryUnit>,
  order: readonly string[],
  deferred: readonly HistoryAttempt[],
): ContextHistoryUnit[] {
  const pending = new Set(
    deferred.map(
      (attempt) => `model:${attemptKey(attempt.turnId, attempt.call)}`,
    ),
  )
  const units: ContextHistoryUnit[] = []
  for (const id of order) {
    const unit = byId.get(id)
    if (unit === undefined) {
      if (!pending.delete(id)) throw new Error('内部历史位置缺少有效单元')
      continue
    }
    units.push(unit)
    byId.delete(id)
  }
  if (byId.size) throw new Error('内部历史单元缺少原始顺序')
  return units
}

function projectHistory(
  facts: PersistedModelHistoryFacts,
  profileId: string,
  threadId: string,
): ContextHistorySnapshot {
  const tools = new Map<string, HistoryTool[]>()
  for (const tool of facts.tools) {
    const key = attemptKey(tool.origin.turn.turnId, tool.origin.call)
    const bucket = tools.get(key)
    if (bucket === undefined) tools.set(key, [tool])
    else bucket.push(tool)
  }
  const byId = new Map<string, ContextHistoryUnit>()
  const deferred: HistoryAttempt[] = []
  const steps = new Map<string, { step: number; id: string }[]>()
  for (const attempt of facts.attempts) {
    if (attempt.call.purpose.type !== 'step') continue
    const key = attemptKey(attempt.turnId, attempt.call)
    const paired = tools.get(key) ?? []
    const unit = modelUnit(attempt, paired, facts.activeTurnId)
    if (unit === null) {
      deferred.push(attempt)
      continue
    }
    tools.delete(key)
    byId.set(unit.unitId, unit)
    const bucket = steps.get(attempt.turnId) ?? []
    bucket.push({ step: attempt.call.purpose.step, id: unit.unitId })
    steps.set(attempt.turnId, bucket)
  }
  for (const bucket of steps.values()) {
    bucket.sort((a, b) => a.step - b.step)
    if (bucket.some((row, i) => row.step === bucket[i - 1]?.step))
      throw new Error('内部历史同一步有多个成功响应')
  }
  const originalOrder: string[] = []
  let activeInput: ContextHistorySnapshot['activeInput'] = null
  for (const input of facts.inputs) {
    if (input.seq > facts.throughSeq)
      throw new Error('内部历史输入超过事件水位')
    const unitId = `input:${input.seq}`
    if (facts.activeTurnId === input.turnId)
      activeInput = { turnId: input.turnId, unitId }
    byId.set(unitId, {
      unitId,
      retention:
        facts.activeTurnId === input.turnId ? 'required' : 'compactable',
      sources: [
        { type: 'events', afterSeq: input.seq - 1, throughSeq: input.seq },
      ],
      messages: [{ role: 'user', content: input.content }],
    })
    originalOrder.push(unitId)
    for (const row of steps.get(input.turnId) ?? []) originalOrder.push(row.id)
  }
  for (const checkpoint of facts.effective?.checkpoints ?? []) {
    const unit = checkpointHistoryUnit(checkpoint)
    byId.set(unit.unitId, unit)
  }
  const units = orderHistoryUnits(
    byId,
    facts.effective?.order ?? originalOrder,
    deferred,
  )
  const evidence = historyDigest({
    throughSeq: facts.throughSeq,
    activeTurnId: facts.activeTurnId,
    deferred,
    tools: [...tools.values()],
  })

  return {
    boundary: {
      profileId,
      threadId,
      throughSeq: facts.throughSeq,
      projectorVersion: MODEL_HISTORY_PROJECTOR_VERSION,
      // 普通步骤与工具事实可推进 revision，辅助摘要尝试保留在独立账本点查。
      revision: effectiveHistoryRevision(evidence, units, historyDigest),
    },
    activeInput,
    units,
  }
}

/** 在同一授权事务中将有效摘要和未覆盖的原事实投影为模型上下文。 */
export async function readModelHistory(
  view: PersistenceReadView,
  profileId: string,
  threadId: string,
  maxRecords: number,
): Promise<ContextHistorySnapshot | null> {
  const facts = await view.modelAttempts.history(
    threadId,
    maxRecords,
    'effective',
  )
  return facts && projectHistory(facts, profileId, threadId)
}

export function createModelExecutionLedger(
  persistence: HarnessPersistence,
  clock: CoreClock,
  observability?: Observability,
) {
  return {
    async readHistory(
      scope: PersistenceScope,
      threadId: string,
      maxRecords: number,
      options?: PersistenceOperationOptions,
    ) {
      const profileId = scope.principal.profileId
      return persistence.read(
        scope,
        (view) => readModelHistory(view, profileId, threadId, maxRecords),
        options,
      )
    },

    async run(
      inputScope: WriteScope,
      service: ModelService,
      prepare: ModelPrepareRequest,
      {
        authorizeAttempt,
        inputUpperBoundTokens,
        contextEvidence,
        ...options
      }: LedgerRunOptions,
    ) {
      const { context } = prepare
      const execution = captureExecution(context.execution)
      const principal = capturePrincipal(inputScope.principal)
      const { scopeId, policyRevision } = inputScope.authorization
      if (
        inputScope.access !== 'write' ||
        inputScope.hostEpoch !== context.hostEpoch ||
        !isDeepStrictEqual(principal, context.principal) ||
        scopeId !== context.authorization.scopeId ||
        policyRevision !== context.authorization.policyRevision
      )
        throw new Error('模型账本范围与原执行不一致')
      const scope: WriteScope = {
        access: 'write',
        hostEpoch: inputScope.hostEpoch,
        principal,
        authorization: { scopeId, policyRevision },
      }
      const signal = AbortSignal.any([context.signal, prepare.signal])
      const admit = createModelAttemptBudget(context)
      const record: { status: WriteStatus | null; at: number | null } = {
        status: null,
        at: null,
      }
      async function write(
        work: (tx: PersistenceTransaction) => Promise<boolean>,
        options?: PersistenceOperationOptions,
      ): Promise<WriteStatus> {
        try {
          const wrote = await persistence.write(
            scope,
            async (tx) =>
              (await work(tx))
                ? { action: 'commit', value: true }
                : { action: 'rollback', value: false },
            options,
          )
          return wrote.status === 'committed' && wrote.value !== true
            ? 'indeterminate'
            : wrote.status
        } catch {
          // 后端意外拒绝仍可能已提交，只允许针对原身份另行核对。
          return 'indeterminate'
        }
      }
      const report = await superviseModelRun(service, prepare, {
        ...options,
        async recordRequest(request) {
          const recordedAt = modelCount(clock.now())
          const upperBound = inputUpperBoundTokens?.(request)
          record.status = await write(
            async (tx) => {
              if (
                authorizeAttempt &&
                (await authorizeAttempt(tx, request)) !== true
              )
                return false
              if (signal.aborted) return false
              return admit(
                tx,
                { execution, recordedAt, request },
                upperBound,
                contextEvidence?.(),
              )
            },
            { signal },
          )
          if (record.status !== 'committed')
            throw new Error('模型请求尚未确认首次记录')
          record.at = recordedAt
          observeOperation(
            observability,
            { ...turnTrace(context), scope: 'model', call: request.call },
            'model/request',
            'requested',
            recordedAt,
          )
        },
      })
      const target: ModelAttemptTarget = { execution, call: report.call }
      const { status } = report
      // 独立于已取消的执行信号，保存已观察的结果和用量。
      let settledAt = 0
      const settlement =
        record.at === null || status === 'skipped'
          ? null
          : await write((tx) => {
              settledAt = Math.max(modelCount(clock.now()), record.at ?? 0)
              return tx.modelAttempts.settle(target, {
                settledAt,
                status,
                result: report.result,
              })
            })
      // 只有首次结算写入确认后才观察用量；核对和历史读取不会重计。
      if (settlement === 'committed') {
        observeOperation(
          observability,
          { ...turnTrace(context), scope: 'model', call: report.call },
          'model/request',
          status,
          settledAt,
          status === 'failed' || status === 'faulted',
        )
        if (report.result) observeUsage(observability, report.result.usage)
      }
      return {
        report,
        admission: record.status,
        settlement,
        canContinue:
          usableResponse(report) !== null &&
          settlement === 'committed' &&
          !signal.aborted,
      }
    },
  }
}
