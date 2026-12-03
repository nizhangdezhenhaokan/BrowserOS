import {
  createStartupRecovery,
  type StartupRecovery,
  type StartupRecoveryDependencies,
} from '@browseros/harness-core/recovery/startup-recovery'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type {
  StartupTurnCursor,
  StartupTurnTarget,
} from '@browseros/harness-storage/api'
import type { CoreBootstrapOptions } from '../core-bootstrap'

type CheckStartup = CoreBootstrapOptions['core']['checkStartup']

type RecoveryScope = Parameters<StartupRecovery['recoverTurn']>[0]

export interface BootStartupRecoveryOptions
  extends Pick<
    StartupRecoveryDependencies,
    'clock' | 'verifyRecovery' | 'maxRecoveryFacts'
  > {
  readonly maxTargets: number
  /** Host 只为数据库发现的定位解析当前写范围，实际记录由授权读事务取得。 */
  readonly resolveScope: (
    target: Readonly<StartupTurnTarget>,
    context: Parameters<CheckStartup>[0],
  ) => Promise<RecoveryScope>
}

export interface BootStartupRecovery
  extends Pick<StartupRecovery, 'pending' | 'reconcile'> {
  readonly checkStartup: CheckStartup
}

/** 一次 Boot 对应一个恢复 owner，原批次的只读核对可独立于启动信号完成。 */
export function createBootStartupRecovery(
  options: BootStartupRecoveryOptions,
): BootStartupRecovery {
  const { clock, maxTargets, maxRecoveryFacts } = options
  if (!Number.isSafeInteger(maxTargets) || maxTargets < 1)
    throw new Error('启动恢复工作集上限无效')
  const resolveScope = options.resolveScope.bind(options)
  const verifyRecovery = options.verifyRecovery.bind(options)
  let recovery: StartupRecovery | undefined

  /** 当前授权只用于读取已发现的精确接纳。 */
  async function loadOriginal(
    target: StartupTurnTarget,
    context: Parameters<CheckStartup>[0],
    persistence: Parameters<CheckStartup>[1],
  ) {
    const { hostEpoch, signal } = context
    signal.throwIfAborted()
    const input = await resolveScope(Object.freeze(target), context)
    JsonValueSchema.parse(input)
    const scope = structuredClone(input)
    if (
      scope.access !== 'write' ||
      scope.hostEpoch !== hostEpoch ||
      scope.principal.profileId !== target.profileId
    )
      throw new Error('启动恢复写范围与数据库目标不一致')
    const record = await persistence.read(
      scope,
      (view) => view.admissions.find(target.threadId, target.clientRequestId),
      { signal },
    )
    if (!record || record.receipt.turnId !== target.turnId)
      throw new Error('启动恢复目标缺少匹配的原接纳')
    return { scope, record }
  }

  return Object.freeze<BootStartupRecovery>({
    async checkStartup(context, persistence, scanStartupTurns) {
      const { hostEpoch, signal } = context
      signal.throwIfAborted()
      if (recovery) throw new Error('启动恢复句柄已使用')
      const owner = createStartupRecovery({
        hostEpoch,
        persistence,
        clock,
        maxRecoveryFacts,
        maxOwnedRecoveries: 1,
        verifyRecovery,
      })
      recovery = owner
      try {
        const targets: StartupTurnTarget[] = []
        let after: StartupTurnCursor | undefined
        do {
          signal.throwIfAborted()
          const page = await scanStartupTurns(
            {
              ...(after && { after }),
              limit: Math.min(32, maxTargets - targets.length),
            },
            { signal },
          )
          if (page.targets.length + targets.length > maxTargets)
            throw new Error('启动恢复工作集超出上限')
          targets.push(...page.targets)
          after = page.next ?? undefined
          if (after && targets.length === maxTargets)
            throw new Error('启动恢复工作集超出上限')
        } while (after)

        const originals = []
        for (const target of targets) {
          originals.push(await loadOriginal(target, context, persistence))
        }
        // 先确认遗留子资源退出并写入中断，再结束父执行。
        originals.sort(
          (left, right) =>
            Number(left.record.context.lineage.type === 'root') -
            Number(right.record.context.lineage.type === 'root'),
        )
        for (const { scope, record } of originals) {
          signal.throwIfAborted()
          const {
            hostEpoch: previousHost,
            principal,
            execution,
          } = record.context
          const result = await owner.recoverTurn(
            scope,
            {
              hostEpoch: previousHost,
              principal,
              request: record.request,
              ...(record.toolTaskFingerprint === undefined
                ? {}
                : { toolTaskFingerprint: record.toolTaskFingerprint }),
              proposedExecution: execution,
            },
            { signal },
          )
          if (result.status === 'blocked')
            throw new Error(`启动恢复受阻：${result.reason}`)
          if (result.status === 'unconfirmed')
            throw new Error('启动恢复提交曾未确认，需要重新检查启动资格')
        }
        signal.throwIfAborted()
      } finally {
        // 共享屏障保留原批次。启动取消只停止后续目标，关闭仍等真实核对退出。
        await owner.wait()
      }
    },
    pending: () => recovery?.pending() ?? Object.freeze([]),
    async reconcile(...args) {
      if (!recovery) throw new Error('没有可核对的启动恢复实例')
      return recovery.reconcile(...args)
    },
  })
}
