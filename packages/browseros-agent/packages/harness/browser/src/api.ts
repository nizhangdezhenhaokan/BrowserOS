import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import type {
  ExecutionPrincipal,
  ExecutionResourceReference,
} from '@browseros/harness-core-api/execution-context'

export const BROWSER_TAB_NAMESPACE = 'harness.browser.tab'
export const BROWSER_SNAPSHOT_CAPABILITY = 'harness.browser.snapshot'

/** 后端只借出当前 Tab 的只读句柄。打开或执行拒绝时也须等待原 I/O 退出。 */
export interface BrowserTabBackend {
  readonly openTab: (
    target: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly snapshot: (
      maxBytes: number,
      signal: AbortSignal,
    ) => Promise<string>
    readonly close: () => Promise<void>
  }>
}

export interface BrowserTabGrant {
  readonly reference: ExecutionResourceReference
  readonly expiresAt: number
}

/** ready 等待原打开操作，close 确认原操作和物理句柄均已退出。 */
export interface BrowserTabLease {
  readonly grant: BrowserTabGrant
  readonly lifetime: AbortSignal
  readonly ready: Promise<void>
  readonly close: () => Promise<void>
  readonly snapshot: (
    maxBytes: number,
    signal: AbortSignal,
    verify: () => Promise<void>,
    markEntered: () => void,
  ) => Promise<string>
}

export interface BrowserServiceOptions {
  readonly hostEpoch: string
  readonly scopes: ScopeRegistry
  readonly now: () => number
  readonly scheduleDeadline: (at: number, onDue: () => void) => () => void
  readonly backend: BrowserTabBackend
}

export interface BrowserTabGrantRequest {
  readonly principal: ExecutionPrincipal
  /** 可信 Host 的后端定位。实际后端须验证其当前 Tab 身份。 */
  readonly target: string
  readonly expiresAt: number
}
