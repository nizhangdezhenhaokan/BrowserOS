import { isDeepStrictEqual } from 'node:util'
import {
  authorizeWorkspaceReadResult,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { trimTrailingPartialUtf8 } from '@browseros/harness-core-api/text/utf8-prefix'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import {
  WORKSPACE_READ_MAX_BYTES,
  WORKSPACE_READ_PREVIEW_BYTES,
  type WorkspaceReadResult,
} from '@browseros/harness-protocol/app/workspace-read'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindAuthorizedThreadRead } from './authorized-thread-read'

export interface WorkspaceReadResultOptions {
  readonly tool: ToolRegistrationReference
  readonly isWorkspaceThread: (thread: ThreadSnapshot['thread']) => boolean
  readonly isWorkspaceCurrent: (workspaceId: string) => boolean
}

const unavailable = {
  ok: false,
  error: {
    message: '工作区读取结果不可用',
    data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
  },
} as const

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** 只从固定任务的原结算取正文。发送队列使用同一份授予做最后核验。 */
export function bindWorkspaceReadResult(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  config: WorkspaceReadResultOptions | undefined,
) {
  if (!config) return null
  const { tool, isWorkspaceThread, isWorkspaceCurrent } = config
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeWorkspaceReadResult,
  )
  return async (
    caller: Extract<CallerContext, { type: 'internal' }>,
    params: TurnReadParams,
    options?: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<{
      readonly preview: WorkspaceReadResult
      readonly canDeliver: () => boolean
    }>
  > => {
    const { threadId, turnId } = params
    const result = await read(caller, params, options, async (view, thread) => {
      if (!isWorkspaceThread(thread.thread) || thread.thread.archived)
        return unavailable
      const turn = await view.turns.read(threadId, turnId)
      if (turn?.turn.status !== 'completed' || turn.turn.driver !== 'tool-task')
        return unavailable
      const invocations = await view.toolInvocations.readTask?.(
        threadId,
        turnId,
      )
      const original = invocations?.[0]
      if (invocations?.length !== 1 || !original?.claimed) return unavailable
      const { snapshot } = original
      if (
        snapshot.status !== 'succeeded' ||
        snapshot.dispatch !== 'dispatched' ||
        snapshot.origin.source !== 'tool-task' ||
        snapshot.origin.turn.threadId !== threadId ||
        snapshot.origin.turn.turnId !== turnId ||
        snapshot.intent.context.hostEpoch !== caller.hostEpoch ||
        !isDeepStrictEqual(snapshot.tool, tool)
      )
        return unavailable
      const workspace = snapshot.intent.context.resources.workspace
      if (
        workspace?.namespace !== 'workspace' ||
        !isWorkspaceCurrent(workspace.resourceId)
      )
        return unavailable
      const value = snapshot.output.value
      if (
        !value ||
        typeof value !== 'object' ||
        !('text' in value) ||
        typeof value.text !== 'string' ||
        !('bytes' in value) ||
        typeof value.bytes !== 'number' ||
        value.bytes > WORKSPACE_READ_MAX_BYTES ||
        value.text.length > value.bytes
      )
        return unavailable
      const originalBytes = encoder.encode(value.text)
      if (originalBytes.length !== value.bytes) return unavailable
      const prefix =
        originalBytes.length <= WORKSPACE_READ_PREVIEW_BYTES
          ? originalBytes
          : trimTrailingPartialUtf8(
              originalBytes.subarray(0, WORKSPACE_READ_PREVIEW_BYTES),
            )
      return {
        ok: true,
        value: {
          workspaceId: workspace.resourceId,
          preview: {
            threadId,
            turnId,
            text: decoder.decode(prefix),
            bytes: originalBytes.length,
            omittedBytes: originalBytes.length - prefix.length,
          },
        },
      }
    })
    if (!result.ok) return result
    const { workspaceId, preview } = result.value.data
    const canDeliver = () =>
      !options?.signal?.aborted && isWorkspaceCurrent(workspaceId)
    return canDeliver()
      ? { ok: true, value: { preview, canDeliver } }
      : unavailable
  }
}
