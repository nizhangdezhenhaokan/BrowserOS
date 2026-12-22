import { isDeepStrictEqual } from 'node:util'
import {
  authorizeExpertTurn,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  ExpertTurnChanged,
  ExpertTurnTarget,
  ExpertTurnWatchParams,
} from '@browseros/harness-protocol/app/expert-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  bindAuthorizedThreadRead,
  sameThreadGrant,
  staleThread,
} from './authorized-thread-read'
import type { ExpertTaskWatermark } from './expert-task-control'
import type { bindExpertTasks } from './expert-tasks'
import type { ExpertTurnControls } from './expert-turn'
import { locateExpertTurn } from './expert-turn-evidence'
import { createCommitWake } from './thread-commit-wake'
import { bindThreadTurnRead } from './thread-turn-read'

type Handle = {
  target: ExpertTurnTarget
  canDeliver: () => boolean
  close(): Promise<void>
}
type Progress = {
  throughSeq: number
  task: Awaited<ReturnType<ExpertTaskWatermark>>
}

/** 单个已展开的专家根执行。内部管理执行只能唤醒本绑定，客户端收不到管理线程或事件。 */
export function bindExpertTurnWatch(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  tasks: ReturnType<typeof bindExpertTasks>,
  read: ExpertTurnControls['read'],
  watermark: ExpertTaskWatermark | undefined,
  watchPresentation?: import('./plugin-directory').PluginDirectory['watchPresentation'],
) {
  const root = bindThreadTurnRead(access, persistence)
  const locate = bindAuthorizedThreadRead<ExpertTurnWatchParams>(
    access,
    persistence,
    (_, caller, params, options) =>
      authorizeExpertTurn(
        access,
        caller,
        { method: 'expert/turn/watch', params },
        options,
      ),
  )
  return async (
    caller: CallerContext,
    params: ExpertTurnWatchParams,
    changed: (hint: Pick<ExpertTurnChanged, 'status'>) => void,
    fail: () => void,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<Handle>> => {
    const watch = persistence.watchThreadCommits
    if (caller.type !== 'connection' || !watch) return staleThread()
    const { threadId, turnId, acceptedSeq } = params
    async function verify(input: RuntimeReadOptions) {
      const original = await root(
        caller,
        { threadId, turnId, throughSeq: acceptedSeq },
        input,
      )
      if (!original.ok || original.value.acceptedSeq !== acceptedSeq)
        return staleThread()
      const result = await locate<ExpertTurnTarget>(
        caller,
        params,
        input,
        (view, thread, scope) => locateExpertTurn(view, thread, scope, params),
      )
      if (!result.ok) return result
      const { scope, data: target } = result.value
      const first = await read(caller, target, input)
      if (!first.ok || !first.value.canDeliver()) return staleThread()
      const { data } = first.value
      const task =
        watermark &&
        isTerminalTurnStatus(data.status) &&
        data.reply?.kind === 'task' &&
        data.decision?.decision === 'approve_once'
          ? await watermark(
              caller,
              { ...target, taskId: data.reply.taskId },
              input,
            )
          : undefined
      input.signal?.throwIfAborted()
      if (!first.value.canDeliver() || !tasks.canSend(scope, target))
        return staleThread()
      return {
        ok: true as const,
        value: {
          scope,
          target,
          progress: { throughSeq: data.throughSeq, task },
        },
      }
    }
    const initial = await verify(options)
    if (!initial.ok) return initial
    const { scope, target } = initial.value
    let previous: Progress = initial.value.progress
    const { profileId } = scope.principal
    const lifetime = new AbortController()
    const { signal } = lifetime
    const canDeliver = () =>
      !signal.aborted &&
      !options.signal?.aborted &&
      tasks.canSend(scope, target)
    let detachReader: (() => void) | undefined
    let detachRoot: (() => void) | undefined
    let detachPresentation: (() => void) | undefined
    let presentationDirty = false
    let detachBinding: (() => void) | undefined
    const { wake, drained } = createCommitWake(signal, check, () => {
      detach()
      fail()
    })
    function detach() {
      if (signal.aborted) return
      lifetime.abort()
      detachPresentation?.()
      detachReader?.()
      detachBinding?.()
      detachRoot?.()
    }
    function attachReader(next: Progress) {
      const id = next.task?.reader
      if (!id || detachReader || !watch) return
      detachReader = watch(profileId, id, wake)
      wake()
    }
    async function check() {
      const result = await verify({ signal })
      if (signal.aborted) return
      if (
        !result.ok ||
        !canDeliver() ||
        !sameThreadGrant(scope, result.value.scope) ||
        !isDeepStrictEqual(target, result.value.target)
      ) {
        detach()
        changed({ status: 'revoked' })
        return
      }
      const next = result.value.progress
      if (
        (previous.task?.reader && previous.task.reader !== next.task?.reader) ||
        next.throughSeq < previous.throughSeq ||
        (previous.task?.version ?? 0) > (next.task?.version ?? 0)
      ) {
        detach()
        changed({ status: 'revoked' })
        return
      }
      attachReader(next)
      if (presentationDirty || !isDeepStrictEqual(previous, next)) {
        presentationDirty = false
        previous = next
        changed({ status: 'changed' })
      }
    }
    try {
      options.signal?.throwIfAborted()
      detachPresentation = watchPresentation?.(scope, () => {
        presentationDirty = true
        wake()
      })
      detachRoot = watch(profileId, threadId, wake)
      detachBinding = tasks.watchBinding(profileId, params, wake)
      attachReader(previous)
      // 处理初次读取至正式安装之间的提交、首次 reader 关联和原版本撤回。
      wake()
      return {
        ok: true,
        value: {
          target,
          canDeliver,
          async close() {
            detach()
            await drained()
          },
        },
      }
    } catch (error) {
      detach()
      throw error
    }
  }
}
