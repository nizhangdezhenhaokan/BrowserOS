import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
  ExecutionResourceReference,
} from '@browseros/harness-core-api/execution-context'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import type { SandboxRequirement } from '@browseros/harness-sandbox/api'

/** 只有 Host 可登记本地根目录和读取上限。 */
export interface WorkspaceReadGrant {
  readonly workspace: ExecutionResourceReference
  readonly principal: ExecutionPrincipal
  readonly authorization: Pick<
    ExecutionAuthorization,
    'scopeId' | 'policyRevision'
  >
  readonly root: string
  readonly maxBytes: number
  readonly isolation: SandboxRequirement
}

export type WorkspaceReadIntent = Pick<
  ToolInvocationIntent,
  'origin' | 'context' | 'effects' | 'resources' | 'deadlineAt'
>

export type WorkspaceReadFailure =
  | 'authorization'
  | 'isolation'
  | 'outside-workspace'
  | 'unavailable'
  | 'not-file'
  | 'changed'
  | 'too-large'
  | 'not-text'
  | 'cancelled'

export type WorkspaceReadResult =
  | { readonly status: 'read'; readonly text: string; readonly bytes: number }
  | { readonly status: 'rejected'; readonly reason: WorkspaceReadFailure }

/** 域错误仅携带类别，避免真实路径和底层错误进入结果。 */
export class WorkspaceReadError extends Error {
  constructor(readonly code: WorkspaceReadFailure) {
    super(`工作区读取失败 (${code})`)
  }
}

export interface WorkspaceReadService {
  readonly grant: (
    input: WorkspaceReadGrant,
    bindRoot?: BindWorkspaceRoot,
  ) => Promise<{ readonly revoke: () => void }>
  readonly readText: (
    intent: WorkspaceReadIntent,
    relativePath: string,
    signal: AbortSignal,
  ) => Promise<WorkspaceReadResult>
}

/** 可信授予可在捕获根目录时核对原生选择凭据。 */
export type BoundWorkspaceRead = (
  relativePath: string,
  maxBytes: number,
  assertCurrent: () => void,
) => Promise<{ readonly text: string; readonly bytes: number }>

export type BindWorkspaceRoot = (
  path: string,
) => BoundWorkspaceRead | Promise<BoundWorkspaceRead>
