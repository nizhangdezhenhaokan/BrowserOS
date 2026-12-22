import {
  authorizeHistoryWatch,
  authorizeHistoryWindow,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type HistoryChanged,
  type HistoryWatchParams,
  HistoryWatchParamsSchema,
} from '@browseros/harness-protocol/app/history'
import {
  isDirectoryThread,
  type ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import {
  bindAuthorizedThreadRead,
  sameThreadGrant,
  staleThread,
} from './authorized-thread-read'
import { createCommitWake } from './thread-commit-wake'

type Connection = Extract<CallerContext, { type: 'connection' }>

/** 只核对原根 Thread 的提交水位。每次实际交付正文仍须另走 history/read。 */
export function bindThreadHistoryWatch(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read' | 'watchThreadCommits'>,
) {
  const watch = persistence.watchThreadCommits
  if (!watch) return null
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeHistoryWatch,
  )

  return async (
    caller: Connection,
    params: HistoryWatchParams,
    changed: (hint: HistoryChanged) => void,
    fail: () => void,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<{ close(): Promise<void> }>> => {
    const target = Object.freeze(HistoryWatchParamsSchema.parse(params))
    const inspect = async (reads: RuntimeReadOptions) => {
      const current = await read<ThreadSnapshot>(
        caller,
        target,
        reads,
        async (_, snapshot) => {
          if (
            !isDirectoryThread(snapshot.thread) ||
            snapshot.throughSeq < target.throughSeq
          )
            return staleThread()
          return { ok: true as const, value: snapshot }
        },
      )
      if (!current.ok) return current
      // 观察与正文独立授权。只保留正文授权引用供轮转比对，绝不在监听器中加载 Item。
      const window = await authorizeHistoryWindow(access, caller, target, reads)
      if (!window.ok) return window
      return {
        ok: true as const,
        value: { ...current.value, window: window.value },
      }
    }
    const initial = await inspect(options)
    options.signal?.throwIfAborted()
    if (!initial.ok) return initial
    const { scope, data, window } = initial.value
    const original = data.thread
    let confirmed = data.throughSeq
    const lifetime = new AbortController()
    const { signal } = lifetime
    let unwatch: (() => void) | undefined
    function detach() {
      if (signal.aborted) return
      lifetime.abort()
      unwatch?.()
    }
    const { wake, drained } = createCommitWake(
      signal,
      async () => {
        const next = await inspect({ signal })
        if (signal.aborted) return
        const row = next.ok ? next.value.data.thread : undefined
        if (
          !next.ok ||
          !row ||
          !sameThreadGrant(scope, next.value.scope) ||
          !sameThreadGrant(window, next.value.window) ||
          row.createdAt !== original.createdAt ||
          row.driver !== original.driver ||
          row.agentDefinitionId !== original.agentDefinitionId ||
          row.archived !== original.archived ||
          next.value.data.throughSeq < confirmed
        ) {
          detach()
          changed({ status: 'unavailable' })
          return
        }
        if (next.value.data.throughSeq === confirmed) return
        confirmed = next.value.data.throughSeq
        changed({ status: 'changed' })
      },
      () => {
        detach()
        fail()
      },
    )
    try {
      unwatch = watch(scope.principal.profileId, target.threadId, wake)
      // 首次查询与挂接之间也可能提交。交接前已领先原快照时先记一条待交付提示。
      if (confirmed > target.throughSeq) changed({ status: 'changed' })
      wake()
    } catch (error) {
      detach()
      throw error
    }
    return {
      ok: true,
      value: {
        async close() {
          detach()
          await drained()
        },
      },
    }
  }
}
