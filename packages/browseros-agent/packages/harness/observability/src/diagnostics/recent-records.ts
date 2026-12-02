import type {
  DiagnosticRecord,
  RecentDiagnosticsReader,
} from '@browseros/harness-core-api/ports/observability'
import {
  DEFAULT_DIAGNOSTIC_ENTRIES,
  type DiagnosticEntry,
  DiagnosticStateSchema,
  MAX_DIAGNOSTIC_ENTRIES,
} from '@browseros/harness-protocol/app/diagnostics'
import { ItemRetainer } from './item-retainer'

export interface RecentDiagnosticsOptions {
  readonly maxRecords?: number
  readonly maxBytes?: number
  readonly retentionMs?: number
}

interface RetainedRecord {
  readonly key: string
  readonly entry: DiagnosticEntry
  readonly bytes: number
  readonly retainedAt: number
}

function scopeKey(
  hostEpoch: string,
  profileId: string,
  subjectId: string,
  threadId: string,
) {
  return JSON.stringify([hostEpoch, profileId, subjectId, threadId])
}

/** 仅从已经清洗的记录选择当前 Thread 的关联，省略内部来源和附带数据。 */
function project({
  context,
  observedAt,
  level,
  operation,
  message,
  error,
  event,
}: DiagnosticRecord) {
  const { scope } = context
  if (scope === 'host' || scope === 'profile') return
  // 独立外部 MCP 调用没有所属 Turn。
  const execution =
    scope === 'tool' && context.origin.source !== 'external-mcp'
      ? context.origin.turn
      : scope === 'turn' || scope === 'model'
        ? context.execution
        : undefined
  const threadId = scope === 'thread' ? context.threadId : execution?.threadId
  if (!threadId) return
  const { hostEpoch, principal } = context
  const state = DiagnosticStateSchema.safeParse(message)
  const entry: DiagnosticEntry = {
    observedAt,
    level,
    operation,
    state: state.success ? state.data : null,
    failed: error !== null,
    ...(execution && { turnId: execution.turnId }),
    ...(event && { event: { eventId: event.eventId, seq: event.seq } }),
    ...(scope === 'model' && {
      model: {
        modelRequestId: context.call.modelRequestId,
        attempt: context.call.attempt,
      },
    }),
    ...(scope === 'tool' && { invocationId: context.invocationId }),
  }
  return {
    key: scopeKey(
      hostEpoch,
      principal.profileId,
      principal.subjectId,
      threadId,
    ),
    entry,
  }
}

/** 每个 Host 的有界保留窗口独立于 sink 的队列和投递统计。 */
export function createRecentDiagnosticRecords(
  {
    maxRecords = 256,
    maxBytes = 256 * 1024,
    retentionMs = 15 * 60 * 1000,
  }: RecentDiagnosticsOptions,
  now: () => number,
) {
  if (
    [maxRecords, maxBytes, retentionMs].some(
      (value) => !Number.isSafeInteger(value) || value < 1,
    )
  )
    throw new Error('诊断窗口的容量和保留期必须为正安全整数')

  const records: RetainedRecord[] = []
  let bytes = 0
  let lastTime = 0

  function currentTime() {
    const time = now()
    if (!Number.isSafeInteger(time) || time < 0)
      throw new Error('诊断窗口时钟无效')
    lastTime = Math.max(lastTime, time)
    return lastTime
  }

  function evict() {
    const first = records.shift()
    if (first) bytes -= first.bytes
  }

  function expire(time: number) {
    for (
      let first = records[0];
      first && time - first.retainedAt >= retentionMs;
      first = records[0]
    )
      evict()
  }

  const read: RecentDiagnosticsReader = (
    { hostEpoch, principal },
    { threadId, limit = DEFAULT_DIAGNOSTIC_ENTRIES },
  ) => {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MAX_DIAGNOSTIC_ENTRIES
    )
      throw new Error('诊断快照读取超出条数上限')
    expire(currentTime())
    const key = scopeKey(
      hostEpoch,
      principal.profileId,
      principal.subjectId,
      threadId,
    )
    // 先按归属过滤，再从新到旧限制整条记录。只计算当前窗口内确知的省略。
    const retainer = new ItemRetainer<DiagnosticEntry>({
      kind: 'head',
      maxItems: limit,
    })
    for (let index = records.length - 1; index >= 0; index--) {
      const item = records[index]
      if (item?.key === key) retainer.push(item.entry)
    }
    const { items, omitted } = retainer.finish()
    return {
      threadId,
      coverage: 'retained-window',
      omittedInWindow: omitted.kind === 'exact' ? omitted.count : 0,
      entries: structuredClone(items),
    }
  }

  return {
    read,
    retain(record: DiagnosticRecord) {
      const value = project(record)
      if (!value) return
      const retainedAt = currentTime()
      expire(retainedAt)
      const size = Buffer.byteLength(
        JSON.stringify({ ...value, retainedAt }),
        'utf8',
      )
      if (size > maxBytes) return
      while (records.length >= maxRecords || bytes > maxBytes - size) evict()
      records.push({ ...value, retainedAt, bytes: size })
      bytes += size
    },
    clear() {
      records.length = 0
      bytes = 0
    },
  }
}
