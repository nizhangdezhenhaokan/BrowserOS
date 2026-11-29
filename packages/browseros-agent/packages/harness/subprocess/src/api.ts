import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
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
  readonly commandId: string
  readonly principal: ExecutionPrincipal
  readonly authorization: Pick<
    ExecutionAuthorization,
    'scopeId' | 'policyRevision'
  >
  readonly command: LocalCommand
  readonly timeoutMs: number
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
  readonly stop: () => void
  readonly drain: () => Promise<void>
}
