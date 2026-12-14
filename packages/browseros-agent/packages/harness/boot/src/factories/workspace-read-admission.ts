import {
  authorizeWorkspaceReadAdmission,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import { findRootToolTaskAdmission } from '@browseros/harness-core/runtime/turn-admission'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  WorkspaceReadAdmissionResult,
  WorkspaceReadStartParams,
} from '@browseros/harness-protocol/app/workspace-read'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { WorkspaceReadResultOptions } from './workspace-read-result'

/** 在同一授权读视图中确认专用 Thread 和已提交的原回执。 */
export function bindWorkspaceReadAdmission(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  config:
    | Pick<WorkspaceReadResultOptions, 'tool' | 'isWorkspaceThread'>
    | undefined,
) {
  if (!config) return null
  const { tool, isWorkspaceThread } = config
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeWorkspaceReadAdmission,
  )
  return async (
    caller: Extract<CallerContext, { type: 'internal' }>,
    params: WorkspaceReadStartParams,
    options?: RuntimeReadOptions,
  ): Promise<RuntimeResult<WorkspaceReadAdmissionResult>> => {
    const { threadId, clientRequestId, workspaceId, path } = params
    const result = await read(caller, params, options, (view, thread) =>
      isWorkspaceThread(thread.thread)
        ? findRootToolTaskAdmission(view, {
            principal: caller.principal,
            threadId,
            clientRequestId,
            tool,
            arguments: { path },
            workspace: { namespace: 'workspace', resourceId: workspaceId },
          })
        : Promise.resolve(staleThread()),
    )
    return result.ok
      ? { ok: true, value: { receipt: result.value.data } }
      : result
  }
}
