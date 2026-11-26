/** 持有一次准备与派发，直到该 attempt 的流、退出和准备句柄都已收尾。 */
import type {
  ModelCallIdentity,
  ModelConfigurationSnapshot,
  ModelPrepareRequest,
  ModelRequestSnapshot,
  ModelResult,
  ModelService,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelRecord,
  parseModelCall,
  parseModelConfiguration,
  parseModelRequest,
  parseModelSelection,
  parseModelSettings,
} from '@browseros/harness-core-api/ports/model-data'
import type { JsonObject } from '@browseros/harness-protocol/rpc/types'
import { awaitRunExit, UnconfirmedRunExitError } from '../runtime/run-exit'
import { captureToolJson, sameToolData } from '../tools/tool-json'
import { drainModelEvents } from './model-run-events'

export interface ModelRunOptions {
  readonly maxRequestBytes: number
  readonly maxStreamBytes: number
  readonly maxParts: number
  /** 只交付已校验的可追加正文前缀，等待消费后再拉取下一个模型事件。 */
  readonly onText?: (delta: string) => Promise<void>
  /** 组装借用已捕获的配置。返回 null 时释放准备句柄并结束本次预检。 */
  readonly assembleRequest: (
    call: ModelCallIdentity,
    configuration: ModelConfigurationSnapshot,
    signal: AbortSignal,
  ) => Promise<ModelRequestSnapshot | null>
  /** 由调用方确认原请求记录；失败或提交未确认时阻止派发。 */
  readonly recordRequest: (request: ModelRequestSnapshot) => Promise<void>
}

type FaultSource =
  | 'prepare'
  | 'assemble'
  | 'record'
  | 'execute'
  | 'protocol'
  | 'stream'
  | 'exit'
  | 'dispose'
type CleanupReport =
  | { readonly status: 'fulfilled' }
  | { readonly status: 'rejected'; readonly cause: unknown }

export interface ModelAttemptReport {
  readonly call: ModelCallIdentity
  readonly request: ModelRequestSnapshot | null
  /** 原结果与用量证据；取消后收到的合法结果只能用于核对与计量。 */
  readonly result: ModelResult | null
  readonly status: ModelResult['status'] | 'faulted' | 'skipped'
  /** 原异常只供内部诊断。退出和释放各自保留独立观察。 */
  readonly fault: {
    readonly source: FaultSource
    readonly cause: unknown
  } | null
  readonly exit: CleanupReport | null
  readonly disposal: CleanupReport | null
}

/** 普通步骤与辅助摘要都向外层 Turn 保留原退出和准备句柄释放失败。 */
export function requireModelRunCleanup(report: ModelAttemptReport): void {
  const failures = [report.exit, report.disposal].flatMap((item) =>
    item?.status === 'rejected' ? [item.cause] : [],
  )
  if (failures.length !== 0) throw new UnconfirmedRunExitError(failures)
}

function snapshot(value: unknown, maxBytes: number): JsonObject {
  const captured = captureToolJson(value, maxBytes)
  if (captured.status !== 'captured')
    throw new Error('模型请求不是有效的有限 JSON')
  return modelRecord(captured.value)
}

type PrepareData = Pick<ModelPrepareRequest, 'call' | 'model' | 'settings'>

/** 在准备等待前冻结 Core 提供的关联、选择和生成设置。 */
function prepareData(request: PrepareData, maxBytes: number): PrepareData {
  const data = snapshot(
    { call: request.call, model: request.model, settings: request.settings },
    maxBytes,
  )
  return {
    call: parseModelCall(data.call),
    model: parseModelSelection(data.model),
    settings: parseModelSettings(data.settings),
  }
}

function preparedConfiguration(
  raw: ModelConfigurationSnapshot,
  seed: PrepareData,
  maxBytes: number,
): ModelConfigurationSnapshot {
  const configuration = parseModelConfiguration(snapshot(raw, maxBytes))
  if (
    !sameToolData(seed.model, configuration.model) ||
    !sameToolData(seed.settings, configuration.settings)
  )
    throw new Error('准备句柄改变了模型选择或生成设置')
  return configuration
}

function captureRequest(
  raw: ModelRequestSnapshot,
  call: ModelCallIdentity,
  configuration: ModelConfigurationSnapshot,
  maxBytes: number,
): ModelRequestSnapshot {
  const request = parseModelRequest(snapshot(raw, maxBytes))
  if (
    !sameToolData(call, request.call) ||
    !sameToolData(configuration, request.configuration)
  )
    throw new Error('组装请求与已准备的调用或配置不一致')
  return request
}

export async function superviseModelRun(
  service: ModelService,
  prepare: ModelPrepareRequest,
  options: ModelRunOptions,
): Promise<ModelAttemptReport> {
  const {
    maxRequestBytes,
    maxStreamBytes,
    maxParts,
    assembleRequest,
    recordRequest,
  } = options
  for (const limit of [maxRequestBytes, maxStreamBytes, maxParts])
    modelCount(limit, 1)
  const seed = prepareData(prepare, maxRequestBytes)
  const { context } = prepare
  const cancellation = AbortSignal.any([context.signal, prepare.signal])
  const abortAttempt = new AbortController()
  const signal = AbortSignal.any([cancellation, abortAttempt.signal])
  const report: {
    request: ModelAttemptReport['request']
    result: ModelAttemptReport['result']
    fault: ModelAttemptReport['fault']
    exit: ModelAttemptReport['exit']
    disposal: ModelAttemptReport['disposal']
  } = { request: null, result: null, fault: null, exit: null, disposal: null }
  let prepared: PreparedModelCall | undefined
  let skipped = false
  function fail(source: FaultSource, cause: unknown): void {
    report.fault ??= Object.freeze({ source, cause })
    abortAttempt.abort()
  }

  async function observeCleanup(
    source: 'exit' | 'dispose',
    cleanup: () => Promise<void>,
  ): Promise<CleanupReport> {
    try {
      await awaitRunExit(cleanup)
      return Object.freeze({ status: 'fulfilled' })
    } catch (cause) {
      fail(source, cause)
      return Object.freeze({ status: 'rejected' as const, cause })
    }
  }

  async function runAttempt(): Promise<void> {
    let stage: FaultSource = 'prepare'
    try {
      if (signal.aborted) return
      // 准备可能在取消后交付句柄，仍等待原 Promise 并回收这次租约。
      prepared = await service.prepare(
        Object.freeze({ ...seed, context, signal }),
      )
      if (signal.aborted) return

      stage = 'assemble'
      const configuration = preparedConfiguration(
        prepared.configuration,
        seed,
        maxRequestBytes,
      )
      if (signal.aborted) return
      const assembled = await assembleRequest(seed.call, configuration, signal)
      if (signal.aborted) return
      if (assembled === null) {
        skipped = true
        return
      }
      const request = captureRequest(
        assembled,
        seed.call,
        configuration,
        maxRequestBytes,
      )
      if (signal.aborted) return
      report.request = request

      stage = 'record'
      await recordRequest(request)
      if (signal.aborted) return

      stage = 'execute'
      const run = prepared.execute(request)
      // 先接管真实退出 Promise，再读取有背压的事件。任一失败仍等待另一条通道。
      const exit = observeCleanup('exit', () => run.finished)
      const stream = drainModelEvents(
        run,
        maxStreamBytes,
        maxParts,
        fail,
        async (delta) => {
          if (signal.aborted) return
          try {
            await options.onText?.(delta)
          } catch (cause) {
            // 展示失败取消本次派发，仍排空并保留最终结果和用量证据。
            fail('stream', cause)
          }
        },
      )
      const [result, exitReport] = await Promise.all([stream, exit])
      report.result = result
      report.exit = exitReport
    } catch (cause) {
      if (
        !cancellation.aborted ||
        (stage !== 'prepare' && stage !== 'assemble')
      )
        fail(stage, cause)
    }
  }

  try {
    await runAttempt()
  } finally {
    const handle = prepared
    if (handle !== undefined)
      report.disposal = await observeCleanup('dispose', () => handle.dispose())
  }

  // 结算前再看调用方取消，保留晚到事实，同时阻止调用方继续下一步。
  const status =
    report.fault !== null
      ? 'faulted'
      : cancellation.aborted
        ? 'cancelled'
        : skipped
          ? 'skipped'
          : (report.result?.status ?? 'faulted')
  return Object.freeze({ call: seed.call, ...report, status })
}
