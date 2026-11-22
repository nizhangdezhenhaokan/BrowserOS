import {
  createStartupRecovery,
  type StartupRecovery,
  type StartupRecoveryDependencies,
} from '@browseros/harness-core/recovery/startup-recovery'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { CoreBootstrapOptions } from '../core-bootstrap'

type CheckStartup = CoreBootstrapOptions['core']['checkStartup']

export interface BootStartupRecoveryTarget {
  readonly scope: Parameters<StartupRecovery['recoverTurn']>[0]
  readonly admission: Parameters<StartupRecovery['recoverTurn']>[1]
}

export interface BootStartupRecoveryOptions
  extends Pick<
    StartupRecoveryDependencies,
    'clock' | 'verifyRecovery' | 'maxRecoveryFacts'
  > {
  readonly maxTargets: number
  /** Host 在获得写入资格后提供完整的已授权工作集。 */
  readonly loadTargets: (
    ...args: Parameters<CheckStartup>
  ) => Promise<readonly BootStartupRecoveryTarget[]>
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
  const loadTargets = options.loadTargets.bind(options)
  const verifyRecovery = options.verifyRecovery.bind(options)
  let recovery: StartupRecovery | undefined

  return Object.freeze<BootStartupRecovery>({
    async checkStartup(context, persistence) {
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
        const input = await loadTargets(context, persistence)
        signal.throwIfAborted()
        if (!Array.isArray(input) || input.length > maxTargets)
          throw new Error('启动恢复工作集无效或超出上限')
        JsonValueSchema.parse(input)
        // 先捕获整个工作集，后续等待期间 Host 修改原数组也不会替换目标。
        const targets = structuredClone(input)
        for (const { scope, admission } of targets) {
          signal.throwIfAborted()
          const result = await owner.recoverTurn(scope, admission, { signal })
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
