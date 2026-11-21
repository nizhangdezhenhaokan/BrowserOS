/** 仅供 tsc 编译的监督消费者，不执行 .types.ts。 */
import {
  type DriverExitReport,
  type DriverProgressEvent,
  type DriverProgressHandler,
  type DriverRunFault,
  type DriverRunReport,
  type DriverRunSupervision,
  type DriverRunViolation,
  type DriverStreamReport,
  superviseDriverRun,
} from '@browseros/harness-core/runtime/driver-run-supervisor'
import type {
  DriverEvent,
  DriverResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'

/** 所有边界直接消费原契约；两条通道和异常/结果不能合并成 Turn 终态。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type DriverSupervisionCoverage = [
  Assert<Same<DriverProgressEvent, Exclude<DriverEvent, { type: 'settled' }>>>,
  Assert<Same<Parameters<DriverProgressHandler>[0], DriverProgressEvent>>,
  Assert<Same<DriverStreamReport['result'], DriverResult | null>>,
  Assert<Same<DriverRunSupervision['stream'], Promise<DriverStreamReport>>>,
  Assert<Same<DriverRunSupervision['exit'], Promise<DriverExitReport>>>,
  Assert<Same<DriverRunSupervision['fault'], Promise<DriverRunFault | null>>>,
  Assert<Same<DriverRunSupervision['finished'], Promise<DriverRunReport>>>,
  Assert<Same<Extract<DriverStreamReport, { status: 'eof' }>['status'], 'eof'>>,
  Assert<
    Same<Extract<DriverStreamReport, { status: 'failed' }>['status'], 'failed'>
  >,
  Assert<
    Same<
      Extract<DriverRunViolation, { code: 'duplicate-result' }>['code'],
      'duplicate-result'
    >
  >,
]

/** 不允许把结果当普通进展、把监督当执行/取消/实例收尾或修改已有观察。 */
export function rejectInvalidSupervision(
  run: DriverRun,
  onProgress: DriverProgressHandler,
  report: DriverRunReport,
  fault: DriverRunFault,
): void {
  const supervision = superviseDriverRun(run, onProgress)
  void onProgress({
    // @ts-expect-error 明确结果只由监督器保存，不交给普通进展回调。
    type: 'settled',
    result: {
      status: 'completed',
      error: null,
      indeterminateInvocationIds: [],
    },
  })
  // @ts-expect-error 进展交付必须显式注入，不能悄悄丢弃。
  superviseDriverRun(run)
  // @ts-expect-error 不接收请求/连接取消或用其代替退出监督。
  superviseDriverRun(run, onProgress, new AbortController().signal)
  // @ts-expect-error 实例关闭权不属于单轮监督器。
  supervision.dispose()
  // @ts-expect-error 取消控制器仍由执行 owner 持有。
  supervision.abort()
  // @ts-expect-error 不允许自动重跑原执行。
  supervision.retry()
  // @ts-expect-error 监督器只消费已经取得的 DriverRun。
  supervision.execute()
  // @ts-expect-error execute 返回前失败与已有 DriverRun 的监督分开。
  superviseDriverRun(Promise.resolve(run), onProgress)
  // @ts-expect-error 句柄属性只读。
  supervision.exit = Promise.resolve({ status: 'fulfilled' })
  if (report.stream.result !== null) {
    // @ts-expect-error 业务结果状态保持四种终态，且不能改写原观察。
    report.stream.result.status = 'running'
    // @ts-expect-error Driver 结果不是活执行上下文。
    void report.stream.result.context
  }
  if (report.stream.status === 'eof') {
    // @ts-expect-error 正常 EOF 不提供流异常 cause。
    void report.stream.cause
  }
  if (report.exit.status === 'fulfilled') {
    // @ts-expect-error fulfilled 只说明本次屏障，不带回滚或错误证明。
    void report.exit.cause
  }
  if (fault.source === 'protocol') {
    // @ts-expect-error 协议异常从 violation 解读，不能假装成业务失败。
    void fault.cause
  }
}
