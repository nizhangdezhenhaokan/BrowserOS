/**
 * 文本块筛选取自 DeepSeek Harness tool-subagent/src/index.ts。
 *
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { isDeepStrictEqual } from 'node:util'
import type {
  HarnessPersistence,
  PersistedLocalDelegation,
  PersistenceEventPosition,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import { ThreadSnapshotSchema } from '@browseros/harness-protocol/app/thread'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  type DelegationSettledEvent,
  DelegationSettledEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import { projectEvent } from '../events/project-event'
import {
  appendLifecycleFact,
  captureWriteConfirmation,
  loadTurnProjection,
  saveTurnProjection,
} from '../persistence/projection-transaction'
import type {
  LocalDelegationLookup,
  LocalDelegationReceipt,
} from './local-delegation'

export const DELEGATE_AGENT = 'delegate_agent'
type Result = DelegationSettledEvent['payload']
const maxHistoryRecords = 256

/** 取 DeepSeek Harness tool-subagent 的文本块筛选规则，适配本地只读模型块。 */
function outputValueText(values: readonly unknown[]): string {
  return values
    .filter(
      (value): value is { type: 'text'; text: string } =>
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        'type' in value &&
        value.type === 'text' &&
        'text' in value &&
        typeof value.text === 'string',
    )
    .map(({ text }) => text)
    .join('')
}

/** UTF-8 限额不得截断字符；完整子历史仍由子 Thread 持有。 */
function truncateSummary(text: string) {
  let remaining = 1024
  let summary = ''
  for (const char of text) {
    remaining -= Buffer.byteLength(char, 'utf8')
    if (remaining < 0) return { summary, truncated: true }
    summary += char
  }
  return { summary, truncated: false }
}

/** 先读真实终态，再从该子 Turn 的已结算步骤选择最后一段文本。 */
async function collect(
  view: PersistenceReadView,
  edge: PersistedLocalDelegation,
  includeText: boolean,
): Promise<Result | null> {
  const child = await view.turns.read(edge.child.threadId, edge.child.turnId)
  if (!child || !isTerminalTurnStatus(child.turn.status)) return null
  const history = includeText
    ? await view.modelAttempts.history(edge.child.threadId, maxHistoryRecords)
    : null
  const steps = history?.attempts
    .filter((attempt) => attempt.turnId === edge.child.turnId)
    .flatMap(({ call, settlement }) =>
      call.purpose.type === 'step' && settlement?.result
        ? [
            {
              step: call.purpose.step,
              attempt: call.attempt,
              text: outputValueText(settlement.result.response.content),
            },
          ]
        : [],
    )
  const final = steps
    ?.sort((a, b) => b.step - a.step || b.attempt - a.attempt)
    .find(({ text }) => text.length !== 0)
  const { summary, truncated } = truncateSummary(final?.text ?? '')
  const unresolved: string[] = []
  if (!includeText) unresolved.push('子执行详情当前不可读取')
  if (truncated) unresolved.push('子回复已按字节上限裁剪')
  if (
    child.turn.status === 'interrupted' ||
    history?.tools.some(
      (tool) =>
        tool.origin.turn.turnId === edge.child.turnId &&
        tool.status === 'indeterminate',
    )
  )
    unresolved.push('部分子执行效果可能需要核对')
  return {
    invocationId: edge.parentInvocationId,
    delegation: edge.reference,
    status: child.turn.status,
    childThroughSeq: child.throughSeq,
    summary,
    error: child.turn.error,
    unresolved,
  }
}

function settlement(view: PersistenceReadView, edge: PersistedLocalDelegation) {
  if (!view.delegations?.settlement)
    throw new Error('持久化后端缺少委派结算读取')
  return view.delegations.settlement(edge)
}

function factFor(edge: PersistedLocalDelegation, payload: Result) {
  return (position: PersistenceEventPosition) =>
    DelegationSettledEventSchema.parse({
      ...position,
      type: 'delegation/settled',
      turnId: edge.parent.turnId,
      itemId: edge.parentItemId,
      payload,
    })
}

/** 工具等待结束后的独立短事务；提交未知只点查本次实际追加的事实。 */
export async function recordLocalDelegationResult(
  persistence: HarnessPersistence,
  scope: Extract<PersistenceScope, { access: 'write' }>,
  lookup: LocalDelegationLookup,
  receipt: LocalDelegationReceipt,
  includeText: boolean,
): Promise<Result | null> {
  const staged: {
    edge?: PersistedLocalDelegation
    event?: DelegationSettledEvent
  } = {}
  let invoked = false
  let rolledBack: { readonly payload: Result | null } | undefined
  const rollback = (payload: Result | null) => {
    rolledBack = { payload }
    return { action: 'rollback' as const, value: payload }
  }
  const result = await persistence
    .write(
      scope,
      async (tx) => {
        if (invoked) throw new Error('委派结算回调不能重跑')
        invoked = true
        const edge = await tx.delegations?.find(
          lookup.threadId,
          lookup.invocationId,
        )
        if (
          !edge ||
          edge.parent.turnId !== lookup.turnId ||
          !isDeepStrictEqual(edge.child, receipt.execution) ||
          !isDeepStrictEqual(edge.reference, receipt.delegation)
        )
          return rollback(null)
        const existing = await settlement(tx, edge)
        if (existing)
          return rollback(DelegationSettledEventSchema.parse(existing).payload)
        const payload = await collect(tx, edge, includeText)
        if (!payload) return rollback(null)
        const thread = ThreadSnapshotSchema.parse(
          await tx.threads.read(edge.parent.threadId),
        )
        if (thread.activeTurnId !== edge.parent.turnId) return rollback(null)
        const before = await loadTurnProjection(
          tx,
          thread,
          edge.parent.turnId,
          () => {},
        )
        const parent = before.turns.find(
          ({ turnId }) => turnId === edge.parent.turnId,
        )
        if (!parent) throw new Error('委派结算缺少原父 Turn')
        const event = await appendLifecycleFact(
          tx,
          thread,
          thread.throughSeq,
          factFor(edge, payload),
        )
        await saveTurnProjection(
          tx,
          before,
          projectEvent(before, event),
          parent,
          parent,
          [event],
        )
        staged.edge = edge
        staged.event = DelegationSettledEventSchema.parse(event)
        return { action: 'commit', value: payload }
      },
      { priority: 'control' },
    )
    .catch(() => null)
  const confirmation = captureWriteConfirmation(result)
  if (
    confirmation?.status === 'committed' &&
    staged.event &&
    isDeepStrictEqual(confirmation.events, [staged.event]) &&
    isDeepStrictEqual(confirmation.value, staged.event.payload)
  )
    return staged.event.payload
  if (
    confirmation?.status === 'rolled-back' &&
    rolledBack &&
    isDeepStrictEqual(confirmation.events, []) &&
    isDeepStrictEqual(confirmation.value, rolledBack.payload)
  )
    return rolledBack.payload
  if (confirmation?.status === 'failed') throw confirmation.cause
  const { edge, event } = staged
  if (!edge || !event) return null
  const observed = await persistence.read(
    scope,
    (view) => settlement(view, edge),
    { priority: 'control' },
  )
  return isDeepStrictEqual(observed, event) ? event.payload : null
}

/** 正常收尾与启动恢复使用同一事实工厂，仅补写产品工具的原子终态。 */
export async function missingDelegationResults(
  view: PersistenceReadView,
  parent: { readonly threadId: string; readonly turnId: string },
  check: () => void,
) {
  const factories: ReturnType<typeof factFor>[] = []
  const edges =
    (await view.delegations?.children(parent.threadId, parent.turnId)) ?? []
  for (const edge of edges) {
    check()
    const tool = await view.toolInvocations.read(edge.parentInvocationId)
    if (
      tool?.tool.toolName !== DELEGATE_AGENT ||
      (await settlement(view, edge))
    )
      continue
    // 恢复和必要收尾不读取子模型文本，仅发布已确认的状态。
    const payload = await collect(view, edge, false)
    if (payload) factories.push(factFor(edge, payload))
  }
  return factories
}
