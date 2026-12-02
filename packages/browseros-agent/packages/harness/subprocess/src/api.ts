import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
  TurnExecutionContext,
} from '@browseros/harness-core-api/execution-context'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import type { SandboxRequirement } from '@browseros/harness-sandbox/api'

/** Host 明确固定命令和每路输出的字节限额。 */
export interface LocalCommand {
  readonly executable: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly maxOutputBytes: number
}

export interface SubprocessGrant {
  /** 双向会话命令和普通工具命令分别授予。 */
  readonly mode?: 'stdio'
  readonly commandId: string
  readonly principal: ExecutionPrincipal
  readonly authorization: Pick<
    ExecutionAuthorization,
    'scopeId' | 'policyRevision'
  >
  readonly command: LocalCommand
  readonly timeoutMs: number
}

/** Driver 借用同一受控命令的活管道，仅原 close 证明进程与管道退出。 */
export interface LocalStdioProcess {
  readonly stdin: WritableStream<Uint8Array>
  readonly stdout: ReadableStream<Uint8Array>
  readonly started: Promise<number | null>
  readonly finished: Promise<LocalOutcome>
  readonly close: () => Promise<LocalOutcome>
}

export interface StdioProcess extends LocalStdioProcess {
  readonly cwd: string
  readonly signal: AbortSignal
  /** 启动、握手后及发送业务输入前复核原租约和期限。 */
  readonly authorized: () => boolean
}

export type StdioProcessAdmission =
  | { readonly status: 'opened'; readonly process: StdioProcess }
  | {
      readonly status: 'denied'
      readonly reason:
        | 'authorization'
        | 'isolation'
        | 'capacity'
        | 'stopped'
        | 'cancelled'
        | 'deadline'
        | 'unavailable'
    }

/** 可信工具只转交 Executor 已确认的身份与有效期限。 */
export type SubprocessIntent = Pick<
  ToolInvocationIntent,
  'origin' | 'context' | 'effects' | 'deadlineAt'
>

export interface ProcessOutput {
  readonly text: string
  readonly omittedBytes: number
}

export interface ProcessExit {
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: ProcessOutput
  readonly stderr: ProcessOutput
}

export type LocalOutcome =
  | { readonly status: 'exited'; readonly exit: ProcessExit }
  | { readonly status: 'failed'; readonly reason: 'spawn' | 'pipe' }

export type SubprocessResult =
  | LocalOutcome
  | { readonly status: 'failed'; readonly reason: 'control' }
  | {
      readonly status: 'cancelled' | 'timed-out'
      readonly exit: ProcessExit | null
    }
  | {
      readonly status: 'denied'
      readonly reason: 'authorization' | 'isolation' | 'capacity' | 'stopped'
    }

export interface SubprocessService {
  readonly grant: (grant: SubprocessGrant) => { readonly revoke: () => void }
  readonly execute: (
    intent: SubprocessIntent,
    commandId: string,
    isolation: SandboxRequirement,
    signal: AbortSignal,
  ) => Promise<SubprocessResult>
  readonly openStdio: (
    context: TurnExecutionContext,
    commandId: string,
    isolation: SandboxRequirement,
    signal: AbortSignal,
  ) => StdioProcessAdmission
  readonly stop: () => void
  readonly drain: () => Promise<void>
}
