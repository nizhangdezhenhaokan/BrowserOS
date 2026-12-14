import { randomUUID } from 'node:crypto'
import type {
  WorkspaceReadGrant,
  WorkspaceReadService,
} from '@browseros/harness-fs/api'
import { bindWindowsWorkspaceRoot } from '@browseros/harness-fs/backends/windows-read'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import type {
  NativeWorkspaceGrant,
  NativeWorkspaceRevoke,
} from '@browseros/harness-protocol/native/workspace-grant'

/** 每代 Host 只发布一份只读授予。候选失败时保留原授予。 */
export function createNativeWorkspace({
  hostEpoch,
  principal,
  authorization,
  service,
}: {
  readonly hostEpoch: string
  readonly principal: NativeProfileBinding
  readonly authorization: WorkspaceReadGrant['authorization']
  readonly service: Pick<WorkspaceReadService, 'grant'>
}) {
  let selected: { readonly id: string; readonly revoke: () => void } | undefined
  let revision = 0
  let closed = false
  let installing = false
  const listeners = new Set<() => void>()

  function publishChange() {
    for (const listener of listeners) listener()
  }

  function authorized(params: NativeWorkspaceGrant | NativeWorkspaceRevoke) {
    return (
      !closed &&
      params.hostEpoch === hostEpoch &&
      sameNativeProfileBinding(principal, params.profileBinding)
    )
  }

  return {
    /** 监听本代已生效的授予变化，连接关闭时释放。 */
    watchChanges(onChange: () => void) {
      if (!closed) listeners.add(onChange)
      return () => {
        listeners.delete(onChange)
      }
    },
    /** 只发布当前代已安装的 ID，等待写出期间复核同一份授予。 */
    readCurrent() {
      if (closed) return null
      const original = selected
      return {
        grant: { workspaceId: original?.id ?? null },
        canDeliver: () => !closed && selected === original,
      }
    },
    /** 只向原 Host 的接纳和策略查询回答不透明引用是否有效。 */
    isCurrent(workspaceId: string) {
      return !closed && selected !== undefined && selected.id === workspaceId
    },
    async install(params: NativeWorkspaceGrant) {
      if (!authorized(params) || installing || params.revision <= revision)
        return null
      installing = true
      revision = params.revision
      try {
        const id = randomUUID()
        const root = await service.grant(
          {
            workspace: { namespace: 'workspace', resourceId: id },
            principal,
            authorization,
            root: params.root,
            isolation: 'trusted-local',
            maxBytes: 1024 * 1024,
          },
          (path) => bindWindowsWorkspaceRoot(path, params.directoryIdentity),
        )
        // 管道关闭期间登记完成的原候选立即撤回，不向消费者发布。
        if (closed) {
          root.revoke()
          return null
        }
        selected?.revoke()
        selected = { id, revoke: root.revoke }
        publishChange()
        return { hostEpoch, revision, workspaceId: id }
      } catch {
        // 路径、原生身份及底层错误只留在授予边界内。
        return null
      } finally {
        installing = false
      }
    },
    revoke(params: NativeWorkspaceRevoke) {
      if (!authorized(params)) return null
      const revoked = selected?.id === params.workspaceId
      if (revoked) {
        selected?.revoke()
        selected = undefined
        publishChange()
      }
      return { hostEpoch, workspaceId: params.workspaceId, revoked }
    },
    close() {
      closed = true
      listeners.clear()
      selected?.revoke()
      selected = undefined
    },
  }
}

export type NativeWorkspace = ReturnType<typeof createNativeWorkspace>
