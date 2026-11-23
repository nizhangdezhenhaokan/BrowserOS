/** 将单次模型监督接入原请求和结算事务，并从持久事实读取内部历史。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  type ContextHistorySnapshot,
  type ContextHistoryUnit,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import type {
  ModelCallIdentity,
  ModelMessage,
  ModelPrepareRequest,
  ModelService,
} from '@browseros/harness-core-api/ports/model'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import type {
  HarnessPersistence,
  ModelAttemptSettlement,
  ModelAttemptTarget,
  PersistedModelHistoryFacts,
  PersistenceOperationOptions,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import { captureExecution, capturePrincipal } from '../access/execution-data'
import type { CoreClock } from '../core-dependencies'
import {
  type ModelRunOptions,
  superviseModelRun,
} from '../loop/model-run-supervisor'

type WriteScope = Extract<PersistenceScope, { access: 'write' }>
type WriteStatus = PersistenceWriteResult<boolean>['status']
type HistoryAttempt = PersistedModelHistoryFacts['attempts'][number]
type HistoryTool = PersistedModelHistoryFacts['tools'][number]

function attemptKey(turnId: string, call: ModelCallIdentity) {
  return JSON.stringify([turnId, call.modelRequestId, call.attempt])
}

/** 截断结果保留在账本，正常停止或完整工具提议才可进入下一步。 */
function usableResponse(
  observation: Pick<ModelAttemptSettlement, 'status' | 'result'> | null,
) {
  const result = observation?.result
  return observation?.status === 'completed' &&
    result?.status === 'completed' &&
    (result.finishReason === 'stop' || result.finishReason === 'tool-calls')
    ? result
    : null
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
  const steps = new Map<string, { step: number; unit: ContextHistoryUnit }[]>()
  for (const attempt of facts.attempts) {
    const unit = modelUnit(
      attempt,
      tools.get(attemptKey(attempt.turnId, attempt.call)) ?? [],
      facts.activeTurnId,
    )
    if (unit === null || attempt.call.purpose.type !== 'step') continue
    const row = { step: attempt.call.purpose.step, unit }
    const bucket = steps.get(attempt.turnId)
    if (bucket === undefined) steps.set(attempt.turnId, [row])
    else bucket.push(row)
  }
  const units: ContextHistoryUnit[] = []
  let activeInput: ContextHistorySnapshot['activeInput'] = null
  for (const input of facts.inputs) {
    if (input.seq > facts.throughSeq)
      throw new Error('内部历史输入超过事件水位')
    const unitId = `input:${input.seq}`
    if (facts.activeTurnId === input.turnId)
      activeInput = { turnId: input.turnId, unitId }
    units.push({
      unitId,
      retention:
        facts.activeTurnId === input.turnId ? 'required' : 'compactable',
      sources: [
        { type: 'events', afterSeq: input.seq - 1, throughSeq: input.seq },
      ],
      messages: [{ role: 'user', content: input.content }],
    })
    const turnSteps = steps.get(input.turnId) ?? []
    turnSteps.sort((left, right) => left.step - right.step)
    let lastStep = 0
    for (const { step, unit } of turnSteps) {
      if (step === lastStep) throw new Error('内部历史同一步有多个成功响应')
      lastStep = step
      units.push(unit)
    }
    steps.delete(input.turnId)
  }
  if (steps.size !== 0) throw new Error('内部历史模型响应缺少原接纳输入')
  return {
    boundary: {
      profileId,
      threadId,
      throughSeq: facts.throughSeq,
      projectorVersion: MODEL_HISTORY_PROJECTOR_VERSION,
      // 私有步骤或工具更新可能没有推进公共事件序号。
      revision: createHash('sha256')
        .update(JSON.stringify(facts))
        .digest('hex'),
    },
    activeInput,
    units,
  }
}

export function createModelExecutionLedger(
  persistence: HarnessPersistence,
  clock: CoreClock,
) {
  return {
    async readHistory(
      scope: PersistenceScope,
      threadId: string,
      maxRecords: number,
      options?: PersistenceOperationOptions,
    ) {
      const profileId = scope.principal.profileId
      const facts = await persistence.read(
        scope,
        (view) => view.modelAttempts.history(threadId, maxRecords),
        options,
      )
      return facts === null ? null : projectHistory(facts, profileId, threadId)
    },

    async run(
      inputScope: WriteScope,
      service: ModelService,
      prepare: ModelPrepareRequest,
      options: Omit<ModelRunOptions, 'recordRequest'>,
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
          record.status = await write(
            (tx) => tx.modelAttempts.admit({ execution, recordedAt, request }),
            { signal },
          )
          if (record.status !== 'committed')
            throw new Error('模型请求尚未确认首次记录')
          record.at = recordedAt
        },
      })
      const target: ModelAttemptTarget = { execution, call: report.call }
      // 独立于已取消的执行信号，保存已观察的结果和用量。
      const settlement =
        record.at === null
          ? null
          : await write((tx) =>
              tx.modelAttempts.settle(target, {
                settledAt: Math.max(modelCount(clock.now()), record.at ?? 0),
                status: report.status,
                result: report.result,
              }),
            )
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
