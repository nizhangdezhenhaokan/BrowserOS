/** Host 拥有队列与 sink。Core 只取得同步的观察面。 */
import type {
  DiagnosticRecord,
  MetricSample,
  Observability,
  ObservabilityController,
  ObservabilityDrainOptions,
  ObservabilityDrainResult,
  ObservabilityStats,
  ObservationDelivery,
} from '@browseros/harness-core-api/ports/observability'
import { classifyFailure } from '@browseros/harness-protocol/app/diagnostics'
import { diagnosticRecord, metricSample } from './diagnostic-record'
import {
  createRecentDiagnosticRecords,
  type RecentDiagnosticsOptions,
} from './diagnostics/recent-records'
import { createShutdownTask } from './shutdown-task'

/** write 的返回表示本条本地处理结束。异步传输或阻塞应由 sink 自行调度。 */
export interface LocalObservationSink {
  readonly write: (
    record: DiagnosticRecord | MetricSample,
  ) => void | Promise<void>
  /** 有内部缓存的 sink 在此完成调用时边界的本地处理。 */
  readonly flush?: () => void | Promise<void>
  readonly shutdown?: () => void | Promise<void>
}

export interface ObservabilityOptions {
  readonly sink?: LocalObservationSink
  readonly maxRecords?: number
  readonly maxBytes?: number
  /** 启用独立的本地 Thread 诊断窗口。 */
  readonly recentDiagnostics?: RecentDiagnosticsOptions
}

type DropReason = Extract<ObservationDelivery, { status: 'dropped' }>['reason']

export function createObservabilityController(
  {
    sink,
    maxRecords = 256,
    maxBytes = 256 * 1024,
    recentDiagnostics,
  }: ObservabilityOptions = {},
  now: () => number = Date.now,
): ObservabilityController {
  for (const limit of [maxRecords, maxBytes]) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('诊断容量必须为正安全整数')
  }
  const recent =
    recentDiagnostics && createRecentDiagnosticRecords(recentDiagnostics, now)
  let closed = false
  let droppedRecords = 0
  let lossUnknown = false
  let bytes = 0
  let pending = 0
  let accepted = 0n
  let finished = 0n
  let flushedThrough = 0n
  const flushSink = sink?.flush?.bind(sink)
  let tail = Promise.resolve()
  const waiter = (task: Promise<void>) =>
    createShutdownTask(() => task, now, { retryFailed: false })
  let lastFlush:
    | { task: Promise<void>; wait: ReturnType<typeof waiter> }
    | undefined
  let waitForClose: ReturnType<typeof waiter> | undefined

  function readStats(): ObservabilityStats {
    // 缺口统计独立于业务时钟，资源收尾即使时钟失败仍可报告。
    let observedAt = Date.now()
    try {
      const at = now()
      if (Number.isSafeInteger(at) && at >= 0) observedAt = at
    } catch {
      /* 保留本地快照时间。 */
    }
    return { observedAt, droppedRecords, sampledOutRecords: 0, lossUnknown }
  }
  function drop(reason: DropReason): ObservationDelivery {
    if (droppedRecords < Number.MAX_SAFE_INTEGER) droppedRecords++
    else lossUnknown = true
    return { status: 'dropped', reason }
  }
  function enqueue(
    materialize: () => DiagnosticRecord | MetricSample,
  ): ObservationDelivery {
    if (closed) return drop('closed')
    if (!sink) return drop('disabled')
    if (pending >= maxRecords) return drop('capacity')
    try {
      const record = materialize()
      const size = Buffer.byteLength(JSON.stringify(record), 'utf8')
      if (closed) return drop('closed')
      if (pending >= maxRecords || size > maxBytes - bytes)
        return drop('capacity')
      bytes += size
      pending++
      accepted++
      // 已进入 write 的记录仍占容量；失败只结清本条，后续记录继续交付。
      tail = tail.then(async () => {
        try {
          await sink.write(record)
        } catch {
          lossUnknown = true
          drop('sink-unavailable')
        } finally {
          bytes -= size
          pending--
          finished++
        }
      })
      lastFlush = undefined
      return { status: 'queued' }
    } catch {
      return drop('invalid')
    }
  }

  function emit(input: DiagnosticRecord): ObservationDelivery {
    if (!recent || closed) return enqueue(() => diagnosticRecord(input))
    let record: DiagnosticRecord
    try {
      record = diagnosticRecord(input)
    } catch {
      return drop('invalid')
    }
    // 只有通过原脱敏的记录进入窗口，并且窗口故障不能中止原投递。
    try {
      if (!closed) {
        const category =
          recentDiagnostics?.includeFailureCategory && record.error
            ? classifyFailure(input.error?.code)
            : undefined
        recent.retain(record, category)
      }
    } catch {
      // 本地保留是尽力观察。
    }
    return enqueue(() => record)
  }

  const observability: Observability = Object.freeze({
    diagnostics: {
      emit,
    },
    metrics: {
      record: (sample: MetricSample) => enqueue(() => metricSample(sample)),
    },
    // 此本地后端关闭细粒度 span；缺口仍进入同一份独立统计。
    tracer: {
      start() {
        drop(closed ? 'closed' : 'disabled')
        return null
      },
    },
  })

  // 在写入链中插入屏障。后来的写入排在 flush 之后，相同边界共用一次底层调用。
  function captureFlush() {
    if (lastFlush) return lastFlush
    const boundary = accepted
    const task = tail.then(async () => {
      try {
        await flushSink?.()
        flushedThrough = boundary
      } catch {
        // 后端异常可能带有原文，共享等待只保留固定错误。
        throw new Error('诊断后端排空失败')
      }
    })
    tail = task.catch(() => {
      lossUnknown = true
      if (!closed && lastFlush?.task === task) lastFlush = undefined
    })
    lastFlush = { task, wait: waiter(task) }
    return lastFlush
  }

  async function drain(
    options: ObservabilityDrainOptions,
    shutdown: boolean,
  ): Promise<ObservabilityDrainResult> {
    if (
      !Number.isSafeInteger(options.deadlineAt) ||
      options.deadlineAt < 0 ||
      !(options.signal instanceof AbortSignal)
    )
      throw new Error('诊断收尾需要绝对期限与独立 signal')
    const boundary = accepted
    if (shutdown) {
      closed = true
      recent?.clear()
    }
    const flush = captureFlush()
    if (shutdown && !waitForClose) {
      // 所有 write 都已退出才调用一次后端关闭，超时的调用方可独立再次等待。
      waitForClose = createShutdownTask(
        async () => {
          try {
            try {
              await flush.task
            } finally {
              await sink?.shutdown?.()
            }
          } catch {
            lossUnknown = true
            throw new Error('诊断后端收尾失败')
          }
        },
        now,
        { retryFailed: false },
      )
    }
    const result = await (waitForClose ?? flush.wait)(options)
    if (result.status === 'closed')
      return { status: 'drained', remainingRecords: 0, stats: readStats() }
    lossUnknown = true
    const reason =
      result.reason === 'deadline' || result.reason === 'cancelled'
        ? result.reason
        : 'sink-unavailable'
    return {
      status: 'incomplete',
      reason,
      remainingRecords:
        reason === 'sink-unavailable' ||
        (flushSink && finished > flushedThrough && boundary > flushedThrough)
          ? null
          : Number(boundary > finished ? boundary - finished : 0n),
      stats: readStats(),
    }
  }

  return Object.freeze<ObservabilityController>({
    observability,
    readStats,
    ...(recent && { readRecentDiagnostics: recent.read }),
    flush: (options) => drain(options, false),
    shutdown: (options) => drain(options, true),
  })
}
