/** 仅供 tsc 消费恢复契约，不作为运行时测试执行。 */
import {
  createStartupRecovery,
  type StartupRecovery,
  type StartupRecoveryCheck,
  type StartupRecoveryDependencies,
  type StartupRecoveryPending,
  type StartupRecoveryReconciliation,
  type StartupRecoveryResult,
} from '@browseros/harness-core/recovery/startup-recovery'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { HarnessCoreStartupCheck } from '../../src/create-harness-core'
import type { TurnAdmissionCommitEvidence } from '../../src/persistence/commit-reconciliation'
import type { TurnAdmissionPending } from '../../src/runtime/turn-admission'

/** 原接纳定位、提交证据与排空均复用，不声明执行或服务关闭权。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type StartupRecoveryCoverage = [
  Assert<Same<ReturnType<typeof createStartupRecovery>, StartupRecovery>>,
  Assert<
    Same<Parameters<StartupRecovery['recoverTurn']>[1], TurnAdmissionPending>
  >,
  Assert<Same<StartupRecoveryCheck['evidence'], TurnAdmissionCommitEvidence>>,
  Assert<Same<ReturnType<StartupRecovery['wait']>, Promise<void>>>,
  Assert<
    Same<
      Awaited<ReturnType<StartupRecoveryDependencies['verifyRecovery']>>,
      RuntimeResult<null>
    >
  >,
  Assert<
    Same<
      Extract<StartupRecoveryResult, { status: 'recovered' }>['status'],
      'recovered'
    >
  >,
  Assert<
    Same<
      Extract<StartupRecoveryResult, { status: 'unchanged' }>['status'],
      'unchanged'
    >
  >,
  Assert<
    Same<
      Extract<StartupRecoveryResult, { status: 'unconfirmed' }>['pending'],
      StartupRecoveryPending
    >
  >,
  Assert<
    Same<
      Extract<StartupRecoveryReconciliation, { status: 'confirmed' }>['status'],
      'confirmed'
    >
  >,
  Assert<
    Same<
      Extract<StartupRecoveryReconciliation, { status: 'pending' }>['status'],
      'pending'
    >
  >,
]

/** 真实消费：启动检查显式处理未决屏障；未决核对后仍交 Host 重新检查启动资格。 */
export function startupCheck(
  recovery: StartupRecovery,
  scope: StartupRecoveryCheck['scope'],
  admission: TurnAdmissionPending,
): HarnessCoreStartupCheck {
  return async (context) => {
    const result = await recovery.recoverTurn(scope, admission, {
      signal: context.signal,
    })
    if (result.status === 'unconfirmed') {
      await recovery.wait()
      throw new Error('原提交已核对，须重新检查启动资格')
    }
    if (result.status === 'blocked') throw new Error('恢复阻塞')
  }
}

/** 这些是 owner 内部入口，不能从业务参数取得写范围、恢复当前 Driver 或默认放行。 */
export function rejectInvalidRecovery(
  deps: StartupRecoveryDependencies,
  recovery: StartupRecovery,
  scope: StartupRecoveryCheck['scope'],
  admission: TurnAdmissionPending,
  pending: StartupRecoveryPending,
): void {
  // @ts-expect-error 旧 owner/资源/领域证据核对不能默认放行。
  createStartupRecovery({ ...deps, verifyRecovery: undefined })
  // @ts-expect-error 活动/未决容量必须显式提供。
  createStartupRecovery({ ...deps, maxOwnedRecoveries: undefined })
  // @ts-expect-error 不接收模型/Driver，也无派发恢复入口。
  createStartupRecovery({ ...deps, drivers: [] })
  // @ts-expect-error 恢复必须有启动 owner signal。
  void recovery.recoverTurn(scope, admission)
  // @ts-expect-error 只读范围不能恢复写入。
  void recovery.recoverTurn({ ...scope, access: 'read' }, admission, {
    signal: new AbortController().signal,
  })
  void recovery.recoverTurn(
    scope,
    // @ts-expect-error 只提供 Turn ID 不能替代原接纳和实例定位。
    { turnId: 'turn-1' },
    { signal: new AbortController().signal },
  )
  // @ts-expect-error 不能把查询释放或连接 signal 当成排空确认。
  void recovery.wait({ signal: new AbortController().signal })
  // @ts-expect-error 没有关闭借用后端的权限。
  recovery.dispose()
  // @ts-expect-error 不提供重新执行工具或 Driver 的入口。
  recovery.execute()
  // @ts-expect-error 不能通过删除本地定位伪造提交已确认。
  recovery.pending().pop()
  // @ts-expect-error 原事实嵌套只读。
  if (pending.events[0]) pending.events[0].seq = 999
  // @ts-expect-error 原身份不可替换。
  pending.admission.hostEpoch = 'replacement'
}
