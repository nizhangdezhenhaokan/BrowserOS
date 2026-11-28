/** Core 只投递已确认的关联与有限状态；事务、执行和重试都在观察调用之外。 */
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type { ModelUsage } from '@browseros/harness-core-api/ports/model'
import type {
  DiagnosticEventReference,
  Observability,
  ObservationOperation,
  TraceContext,
} from '@browseros/harness-core-api/ports/observability'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'

export function turnTrace({
  hostEpoch,
  principal,
  execution,
  lineage,
}: TurnExecutionContext) {
  return {
    scope: 'turn',
    span: null,
    hostEpoch,
    principal,
    execution,
    lineage,
  } as const
}

/** 逐条捕获异常。即使替换端口误返 Promise，也继续观察其迟到拒绝。 */
function deliver(send: () => unknown) {
  try {
    const result = send()
    if (result instanceof Promise) void result.catch(() => {})
  } catch {
    // 诊断故障不递归写回同一个 sink。
  }
}

export function observeOperation(
  observer: Observability | undefined,
  context: TraceContext,
  operation: ObservationOperation,
  message: string,
  observedAt: number,
  failed = false,
  event: DiagnosticEventReference | null = null,
) {
  if (!observer) return
  deliver(() =>
    observer.diagnostics.emit({
      observedAt,
      operation,
      context,
      message,
      level: failed ? 'error' : 'info',
      error: failed ? { code: 'operation-error', message: '操作异常' } : null,
      event,
    }),
  )
}

/** 只从刚获确认的事件取位置，禁止把事件正文传入日志端口。 */
export function observeTurnFact(
  observer: Observability | undefined,
  owner: TurnExecutionContext,
  fact: HarnessLifecycleEvent,
) {
  if (!observer) return
  let operation: ObservationOperation
  switch (fact.type) {
    case 'turn/created':
      operation = 'turn/admit'
      break
    case 'turn/started':
      operation = 'turn/execute'
      break
    case 'turn/status_changed':
      if (fact.payload.turn.status !== 'cancelling') return
      operation = 'turn/cancel'
      break
    case 'turn/settled':
      operation = 'turn/commit'
      break
    default:
      return
  }
  const { schemaVersion, eventId, profileId, threadId, seq } = fact
  observeOperation(
    observer,
    turnTrace(owner),
    operation,
    fact.payload.turn.status,
    Date.parse(fact.occurredAt),
    fact.payload.turn.error !== null,
    { schemaVersion, eventId, profileId, threadId, seq },
  )
}

/** 一次已提交的结算各投递一次已知输入、输出；缓存和推理已包含在总数中。 */
export function observeUsage(
  observer: Observability | undefined,
  usage: ModelUsage,
) {
  if (!observer) return
  for (const direction of ['input', 'output'] as const) {
    const value = direction === 'input' ? usage.inputTokens : usage.outputTokens
    if (value !== null)
      deliver(() =>
        observer.metrics.record({
          name: 'model.tokens',
          kind: 'counter',
          unit: 'tokens',
          labels: { direction },
          value,
        }),
      )
  }
}
