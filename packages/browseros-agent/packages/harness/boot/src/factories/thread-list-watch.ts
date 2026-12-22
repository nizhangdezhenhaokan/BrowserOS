import {
  authorizeThreadDirectory,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  isDirectoryThread,
  type ThreadListChanged,
  type ThreadListWatchParams,
  ThreadListWatchParamsSchema,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import { sameThreadGrant } from './authorized-thread-read'
import { createCommitWake } from './thread-commit-wake'

type Connection = Extract<CallerContext, { type: 'connection' }>
// 两次核对之间按不同 Thread 限制暂存和单次事务点查，不按原始事件数累积。
const candidateLimit = 256

/** 仅观察本 Profile，首次订阅和重连由面板在收到回执后重读首页，覆盖挂接前的提交。 */
export function bindThreadListWatch(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read' | 'watchThreadDirectoryCommits'>,
) {
  const watch = persistence.watchThreadDirectoryCommits
  if (!watch) return null
  return async (
    caller: Connection,
    params: ThreadListWatchParams,
    changed: (hint: ThreadListChanged) => void,
    fail: () => void,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<{ close(): Promise<void> }>> => {
    ThreadListWatchParamsSchema.parse(params)
    const grants = async (reads: RuntimeReadOptions) => {
      const observer = await authorizeThreadDirectory(
        access,
        caller,
        'thread/list/watch',
        reads,
      )
      if (!observer.ok) return observer
      const directory = await authorizeThreadDirectory(
        access,
        caller,
        'thread/list',
        reads,
      )
      if (!directory.ok) return directory
      return {
        ok: true as const,
        value: { observer: observer.value, directory: directory.value },
      }
    }
    const initial = await grants(options)
    options.signal?.throwIfAborted()
    if (!initial.ok) return initial
    const { observer, directory } = initial.value
    const lifetime = new AbortController()
    const { signal } = lifetime
    let unwatch: (() => void) | undefined
    let pending = new Map<string, number>()
    let overflow = false
    function detach() {
      if (signal.aborted) return
      lifetime.abort()
      unwatch?.()
      pending.clear()
    }
    async function authorized() {
      const result = await grants({ signal })
      return (
        result.ok &&
        sameThreadGrant(observer, result.value.observer) &&
        sameThreadGrant(directory, result.value.directory)
      )
    }
    function unavailable() {
      if (signal.aborted) return
      detach()
      changed({ status: 'unavailable' })
    }

    async function inspect() {
      const candidates = pending
      const incomplete = overflow
      pending = new Map()
      overflow = false
      if (!(await authorized())) return unavailable()
      // 在事务外合并唤醒，事务内只点查受影响的线程。未确认且未落盘的提交不产生提示。
      const visible = await persistence.read(
        directory,
        async (view) => {
          for (const [id, seq] of candidates) {
            signal.throwIfAborted()
            const raw = await view.threads.read(id)
            if (!raw) continue
            const { thread, throughSeq } = ThreadSnapshotSchema.parse(raw)
            if (
              thread.threadId !== id ||
              thread.profileId !== directory.principal.profileId
            )
              throw new Error('目录快照归属异常')
            if (isDirectoryThread(thread) && throughSeq >= seq) return true
          }
          return false
        },
        { signal },
      )
      if (signal.aborted) return
      if (!(await authorized())) return unavailable()
      // 一条可见变化足以失效整个目录。只看到不可见候选且有缺口时断开补查，不能猜测或静默漏报。
      if (!visible && incomplete) throw new Error('目录提交积压超出核对预算')
      if (visible && !signal.aborted) changed({ status: 'changed' })
    }
    const { wake, drained } = createCommitWake(signal, inspect, () => {
      detach()
      fail()
    })
    unwatch = watch(directory.principal.profileId, (id, throughSeq) => {
      if (signal.aborted) return
      // 取最早候选。随后一次提交未获确认，不能遮住前一次已落盘的变化。
      const previous = pending.get(id)
      if (previous === undefined && pending.size >= candidateLimit)
        overflow = true
      else pending.set(id, Math.min(throughSeq, previous ?? throughSeq))
      wake()
    })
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
