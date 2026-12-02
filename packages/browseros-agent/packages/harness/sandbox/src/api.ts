import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'

export type SandboxRequirement = 'trusted-local' | 'required'

/** 分别报告 Host 实际能落实的 OS 约束。 */
export interface SandboxCapabilities {
  readonly trustedLocal: boolean
  readonly osIsolation: {
    readonly fileRead: boolean
    readonly fileWrite: boolean
    readonly network: boolean
    readonly process: boolean
  }
}

export type SandboxIntent = Pick<ToolInvocationIntent, 'context' | 'origin'>

export interface SandboxLease extends Disposable {
  /** 原调用取消、领域授予撤销、Host 停止都会发出此信号。 */
  readonly signal: AbortSignal
  /** 在 I/O 边界复核原执行作用域和授予。 */
  readonly check: () => 'authorization' | 'cancelled' | null
}

export type SandboxAdmission =
  | { readonly status: 'acquired'; readonly lease: SandboxLease }
  | {
      readonly status: 'denied'
      readonly reason: 'authorization' | 'cancelled' | 'isolation' | 'stopped'
    }

/** 领域服务先核验资源授权，再用原授予的信号取得一份执行租约。 */
export interface SandboxService {
  readonly capabilities: SandboxCapabilities
  readonly acquire: (
    intent: SandboxIntent,
    requirement: SandboxRequirement,
    signal: AbortSignal,
    grantSignal: AbortSignal,
  ) => SandboxAdmission
  /** 可信 Driver 从真实 Turn 取得执行租约。 */
  readonly acquireTurn: (
    context: TurnExecutionContext,
    requirement: SandboxRequirement,
    signal: AbortSignal,
    grantSignal: AbortSignal,
  ) => SandboxAdmission
  readonly stop: () => void
  readonly drain: () => Promise<void>
}

import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
