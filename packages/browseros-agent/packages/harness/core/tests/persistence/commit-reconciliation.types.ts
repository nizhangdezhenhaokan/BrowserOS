/** 仅供 tsc 编译的只读核对消费者，不作为运行时测试执行。 */
import {
  type CommitReconciliation,
  type CommitReconciliationDependencies,
  createCommitReconciliation,
  type TurnAdmissionCommitEvidence,
  type TurnAdmissionReconciliation,
} from '@browseros/harness-core/persistence/commit-reconciliation'
import type { TurnAdmissionPending } from '@browseros/harness-core/runtime/turn-admission'
import type {
  HarnessPersistence,
  PersistenceOperationOptions,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'

/** 核对仅借用 read，三个结果成员独立可提取，不重新定义持久身份/请求。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type CommitReconciliationCoverage = [
  Assert<Same<keyof CommitReconciliation, 'reconcileTurnAdmission'>>,
  Assert<
    Same<keyof CommitReconciliationDependencies, 'hostEpoch' | 'persistence'>
  >,
  Assert<
    Same<
      CommitReconciliationDependencies['persistence'],
      Pick<HarnessPersistence, 'read'>
    >
  >,
  Assert<
    Same<
      Parameters<CommitReconciliation['reconcileTurnAdmission']>[0],
      PersistenceScope
    >
  >,
  Assert<
    Same<
      Parameters<CommitReconciliation['reconcileTurnAdmission']>[1],
      TurnAdmissionPending
    >
  >,
  Assert<
    Same<
      Parameters<CommitReconciliation['reconcileTurnAdmission']>[2],
      PersistenceOperationOptions | undefined
    >
  >,
  Assert<
    Same<
      TurnAdmissionReconciliation['status'],
      'confirmed' | 'conflict' | 'pending'
    >
  >,
  Assert<
    Same<
      Extract<TurnAdmissionReconciliation, { status: 'confirmed' }>['evidence'],
      TurnAdmissionCommitEvidence
    >
  >,
  Assert<
    Same<
      Extract<TurnAdmissionReconciliation, { status: 'conflict' }>['evidence'],
      TurnAdmissionCommitEvidence
    >
  >,
  Assert<
    Same<
      keyof Extract<TurnAdmissionReconciliation, { status: 'pending' }>,
      'status' | 'pending' | 'reason'
    >
  >,
]

/** 类型只约束接线；当前真实权限、同快照和未决登记仍须由 owner/Storage 落实。 */
export function rejectInvalidReconciliation(
  deps: CommitReconciliationDependencies,
  scope: PersistenceScope,
  pending: TurnAdmissionPending,
  result: TurnAdmissionReconciliation,
): void {
  const service = createCommitReconciliation(deps)
  void service.reconcileTurnAdmission(scope, pending, {
    signal: new AbortController().signal,
  })
  // @ts-expect-error pending 不是已授权持久化范围，不能省略当前授权。
  void service.reconcileTurnAdmission(pending)
  // @ts-expect-error 普通 Thread 定位缺少完整原请求与拟执行身份。
  void service.reconcileTurnAdmission(scope, { threadId: 't' })
  void service.reconcileTurnAdmission(
    // @ts-expect-error 当前范围不能缺少主体与授权关联。
    { hostEpoch: 'h', access: 'read' },
    pending,
  )
  // @ts-expect-error 只读依赖不提供事务写入口。
  void deps.persistence.write
  // @ts-expect-error 核对器不启动 Driver。
  service.execute()
  // @ts-expect-error 核对器没有服务实例关闭权。
  service.dispose()
  // @ts-expect-error 不提供原事务重试。
  service.retry()
  // @ts-expect-error 查询选项不接受旧 Turn 的资源/执行上下文。
  void service.reconcileTurnAdmission(scope, pending, { context: {} })
  // @ts-expect-error 服务不能由调用方替换方法。
  service.reconcileTurnAdmission = async () => result
  if (result.status === 'pending') {
    // @ts-expect-error null 观察不能提供已提交证据。
    void result.evidence
    // @ts-expect-error pending 也不是回滚或重做许可。
    void result.retryable
  }
  if (result.status === 'confirmed') {
    // @ts-expect-error 命中本次身份也不返回活执行上下文。
    void result.context
    // @ts-expect-error 证据不携带历史授权。
    void result.evidence.authorization
    // @ts-expect-error 原接纳凭据不可变。
    result.evidence.receipt.acceptedSeq = 99
  }
}
