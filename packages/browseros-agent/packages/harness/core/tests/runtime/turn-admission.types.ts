/** 仅供 tsc 编译的接纳消费者，不能作为运行时测试执行。 */

import type { CoreDependencies } from '@browseros/harness-core/core-dependencies'
import {
  createTurnAdmission,
  type TurnAdmission,
  type TurnAdmissionDependencies,
  type TurnAdmissionOutcome,
  type TurnAdmissionPending,
} from '@browseros/harness-core/runtime/turn-admission'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type { PersistedTurnAdmission } from '@browseros/harness-core-api/ports/persistence'

/** 各结果分支独立可提取；接纳记录与上下文直接复用端口，不重复声明 DTO。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type TurnAdmissionCoverage = [
  Assert<Same<keyof TurnAdmission, 'admit'>>,
  Assert<
    Same<
      TurnAdmissionOutcome['status'],
      'accepted' | 'replayed' | 'rejected' | 'unconfirmed'
    >
  >,
  Assert<
    Same<
      Extract<TurnAdmissionOutcome, { status: 'accepted' }>['context'],
      TurnExecutionContext
    >
  >,
  Assert<
    Same<
      Extract<TurnAdmissionOutcome, { status: 'accepted' }>['admission'],
      PersistedTurnAdmission
    >
  >,
  Assert<
    Same<
      keyof Extract<TurnAdmissionOutcome, { status: 'replayed' }>,
      'status' | 'receipt'
    >
  >,
  Assert<
    Same<
      keyof Extract<TurnAdmissionOutcome, { status: 'rejected' }>,
      'status' | 'error'
    >
  >,
  Assert<
    Same<
      Extract<TurnAdmissionOutcome, { status: 'unconfirmed' }>['pending'],
      TurnAdmissionPending
    >
  >,
  Assert<
    Same<
      TurnAdmissionDependencies['ids'],
      Pick<
        CoreDependencies['ids'],
        'nextTurnId' | 'nextAgentInstanceId' | 'nextItemId'
      >
    >
  >,
  Assert<
    Same<
      TurnAdmissionDependencies['admissionResolver'],
      CoreDependencies['admissionResolver']
    >
  >,
  Assert<
    Same<
      keyof TurnAdmissionPending,
      | 'hostEpoch'
      | 'principal'
      | 'request'
      | 'proposedExecution'
      | 'toolTaskFingerprint'
      | 'browserGrantFingerprint'
    >
  >,
]

/** 错误接线、权限入口及把历史凭据当作执行权都必须在消费处拒绝。 */
export function rejectInvalidAdmission(
  deps: TurnAdmissionDependencies,
  result: TurnAdmissionOutcome,
): void {
  const service = createTurnAdmission(deps)
  void service.admit(
    {} as never,
    {} as never,
    new AbortController().signal,
    // @ts-expect-error 只读重放模式是明确字面量，不能注入动态写入开关。
    'allow-write',
  )
  const caller = {
    type: 'internal' as const,
    hostEpoch: 'host-1',
    principal: { profileId: 'p', subjectId: 's' },
  }
  const params = {
    threadId: 't',
    clientRequestId: 'r',
    input: [{ type: 'text' as const, text: 'hello' }],
  }
  void service.admit(caller, params, new AbortController().signal)
  // @ts-expect-error 执行 owner 的 signal 必需，不能由服务隐式创建。
  void service.admit(caller, params)
  // @ts-expect-error 查询选项不能冒充执行取消句柄。
  void service.admit(caller, params, { signal: new AbortController().signal })
  void service.admit(
    caller,
    // @ts-expect-error 公共文本参数不允许选择 Profile。
    { ...params, profileId: 'other' },
    new AbortController().signal,
  )
  // @ts-expect-error 接纳器不持有 Driver 实例关闭权。
  service.dispose()
  // @ts-expect-error 接纳器不启动执行或持有 Controller 终态提交权。
  service.execute()
  // @ts-expect-error 持久化端口不是服务公开成员。
  void service.persistence
  // @ts-expect-error 方法不能由消费者替换。
  service.admit = async () => result
  // @ts-expect-error 不能缺省可信接纳解析器。
  createTurnAdmission({
    hostEpoch: deps.hostEpoch,
    callerAccess: deps.callerAccess,
    persistence: deps.persistence,
    clock: deps.clock,
    ids: deps.ids,
    driverRegistry: deps.driverRegistry,
  })
  if (result.status === 'accepted') {
    // @ts-expect-error 不允许修改原接纳凭据。
    result.admission.receipt.acceptedSeq = 99
    // @ts-expect-error 执行上下文不包含取消控制器。
    result.context.abort()
  }
  if (result.status === 'replayed') {
    // @ts-expect-error 重放不提供活上下文。
    void result.context
    // @ts-expect-error 重放不向消费者移交历史配置/授权记录。
    void result.admission
  }
  if (result.status === 'unconfirmed') {
    // @ts-expect-error 提交未确认不能启动执行。
    void result.context
    // @ts-expect-error 核对定位不保存 signal 或恢复 owner。
    void result.pending.signal
  }
}
