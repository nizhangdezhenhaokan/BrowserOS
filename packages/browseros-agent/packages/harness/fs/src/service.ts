import type { ExecutionResourceReference } from '@browseros/harness-core-api/execution-context'
import type { SandboxService } from '@browseros/harness-sandbox/api'
import {
  type BindWorkspaceRoot,
  type BoundWorkspaceRead,
  WorkspaceReadError,
  type WorkspaceReadGrant,
  type WorkspaceReadService,
} from './api'
import {
  type OpenWorkspaceFile,
  readLocalWorkspaceText,
} from './backends/local-read'
import { captureWorkspaceRoot } from './scope/workspace-root'

const MAX_FILE_BYTES = 1024 * 1024

export type { BindWorkspaceRoot, BoundWorkspaceRead } from './api'

type Options = {
  readonly hostEpoch: string
  readonly now: () => number
  readonly sandbox: Pick<SandboxService, 'acquire'>
} & (
  | { readonly bindRoot: BindWorkspaceRoot; readonly openFile?: never }
  | { readonly bindRoot?: never; readonly openFile?: OpenWorkspaceFile }
)

function grantKey(
  workspace: ExecutionResourceReference,
  {
    principal,
    authorization,
  }: Pick<WorkspaceReadGrant, 'principal' | 'authorization'>,
) {
  const parts = [
    workspace.namespace,
    workspace.resourceId,
    principal.profileId,
    principal.subjectId,
    authorization.scopeId,
    authorization.policyRevision,
  ]
  if (parts.some((part) => typeof part !== 'string' || !part.trim()))
    throw new WorkspaceReadError('authorization')
  return JSON.stringify(parts)
}

/** 保存 Host 授予，模型侧只持有原工作区引用与相对文件名。 */
export function createWorkspaceReadService({
  hostEpoch,
  sandbox,
  now,
  openFile,
  bindRoot = async (path) => {
    const root = await captureWorkspaceRoot(path)
    return (relativePath, maxBytes, assertCurrent) =>
      readLocalWorkspaceText(
        root,
        relativePath,
        maxBytes,
        assertCurrent,
        openFile,
      )
  },
}: Options): WorkspaceReadService {
  const grants = new Map<
    string,
    {
      readonly read: BoundWorkspaceRead
      readonly maxBytes: number
      readonly isolation: WorkspaceReadGrant['isolation']
      readonly revoked: AbortController
    }
  >()
  return Object.freeze<WorkspaceReadService>({
    async grant(input, bindSelection = bindRoot) {
      const key = grantKey(input.workspace, input)
      const { maxBytes, isolation } = input
      if (grants.has(key)) throw new WorkspaceReadError('authorization')
      if (
        !Number.isSafeInteger(maxBytes) ||
        maxBytes < 0 ||
        maxBytes > MAX_FILE_BYTES
      )
        throw new WorkspaceReadError('too-large')
      if (isolation !== 'trusted-local' && isolation !== 'required')
        throw new WorkspaceReadError('isolation')
      let read: BoundWorkspaceRead
      try {
        read = await bindSelection(input.root)
      } catch (cause) {
        if (cause instanceof WorkspaceReadError) throw cause
        throw new WorkspaceReadError('unavailable')
      }
      if (grants.has(key)) throw new WorkspaceReadError('authorization')
      const grant = {
        read,
        maxBytes,
        isolation,
        revoked: new AbortController(),
      }
      grants.set(key, grant)
      return Object.freeze({
        revoke() {
          if (grants.get(key) !== grant) return
          grants.delete(key)
          grant.revoked.abort()
        },
      })
    },
    async readText(intent, relativePath, signal) {
      try {
        const { context, origin } = intent
        const workspace = context.resources.workspace
        if (
          origin.source === 'external-mcp' ||
          context.hostEpoch !== hostEpoch ||
          workspace === null ||
          intent.effects.length !== 1 ||
          intent.effects[0] !== 'read' ||
          intent.resources.length !== 1 ||
          intent.resources[0]?.namespace !== workspace.namespace ||
          intent.resources[0]?.resourceId !== workspace.resourceId
        )
          throw new WorkspaceReadError('authorization')
        const key = grantKey(workspace, context)
        const grant = grants.get(key)
        if (!grant) throw new WorkspaceReadError('authorization')
        const admission = sandbox.acquire(
          intent,
          grant.isolation,
          signal,
          grant.revoked.signal,
        )
        if (admission.status === 'denied')
          throw new WorkspaceReadError(
            admission.reason === 'stopped' ? 'cancelled' : admission.reason,
          )
        // 原 I/O 和最后一次授权复核完成后才释放该租约。
        using lease = admission.lease

        const deadline = Math.min(
          intent.deadlineAt,
          context.deadlineAt ?? Number.MAX_SAFE_INTEGER,
        )
        const assertCurrent = () => {
          const at = now()
          if (
            !Number.isSafeInteger(at) ||
            !Number.isSafeInteger(deadline) ||
            at >= deadline
          )
            throw new WorkspaceReadError('cancelled')
          const rejected = lease.check()
          if (rejected) throw new WorkspaceReadError(rejected)
        }
        assertCurrent()
        const { text, bytes } = await grant.read(
          relativePath,
          grant.maxBytes,
          assertCurrent,
        )
        // 关闭句柄期间发生撤权时，仍禁止交付原读取结果。
        assertCurrent()
        // 文件身份只留在本地读取边界。
        return { status: 'read', text, bytes }
      } catch (cause) {
        return {
          status: 'rejected',
          reason:
            cause instanceof WorkspaceReadError ? cause.code : 'unavailable',
        }
      }
    },
  })
}
