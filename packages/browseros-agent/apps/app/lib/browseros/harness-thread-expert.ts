import {
  type BindThreadInterrupt,
  createThreadExpertTask,
  type ThreadDirectoryScope,
} from '@browseros/harness-client-ui/thread-history'
import { expertTaskVersion } from '@browseros/harness-protocol/app/expert-task'
import {
  type ExpertTurnTarget,
  ExpertTurnWatchResultSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import {
  readLocalExpertSnapshot,
  staleExpertSnapshot,
} from './harness-expert-turn'
import { matchesHarnessReceiptBinding } from './harness-session-receipt'
import { unsupportedHarnessCapability } from './harness-subscription'
import type { ThreadClient } from './harness-thread-controls'
import type { ThreadDetailSlot } from './harness-thread-detail-watch'
import { readThreadPresentation } from './harness-ui-contributions'

/** 已签名连接上的原接纳定位和本地快照。任务管理线程、凭据、可写方法和最近提交记录不进入历史。 */
export function bindThreadExpert(
  { turn, signal: owner }: Parameters<BindThreadInterrupt>[0],
  client: ThreadClient,
  binding: ThreadDirectoryScope,
  slot?: ThreadDetailSlot,
) {
  const { threadId, turnId, acceptedSeq } = turn
  const reference = { threadId, turnId, acceptedSeq }
  let current: ThreadTurnView | undefined
  let generation: AbortController | undefined
  let reload: ((hint?: boolean) => void) | undefined
  let proof: ExpertTurnTarget | undefined
  let rootWatermark = turn.throughSeq
  let taskWatermark = 0
  const state = createThreadExpertTask(owner, refresh)
  function refresh() {
    if (!current || owner.aborted) return
    if (reload) reload()
    else start()
  }
  function clear(issue: 'revoked' | 'unavailable' | 'unsupported' | 'loading') {
    generation?.abort()
    generation = undefined
    reload = undefined
    state.clear(issue)
  }
  function start() {
    clear('loading')
    if (!slot) return clear('unsupported')
    const local = new AbortController()
    generation = local
    const lifetime = AbortSignal.any([owner, local.signal])
    const matches = () =>
      matchesHarnessReceiptBinding(binding, client.initialization) &&
      !client.connectionSignal?.aborted
    let dirty = false
    let pending = false
    function fail(error: unknown) {
      if (!lifetime.aborted)
        clear(staleExpertSnapshot(error) ? 'revoked' : 'unavailable')
    }
    function install(
      snapshot: Awaited<ReturnType<typeof readLocalExpertSnapshot>>,
    ) {
      if (!current || !matches() || snapshot.state !== 'ready')
        return clear('revoked')
      const { view, remote } = snapshot
      if (
        view.throughSeq < Math.max(current.throughSeq, rootWatermark) ||
        (view.throughSeq === current.throughSeq &&
          view.status !== current.status)
      )
        return clear('unavailable')
      if (remote && remote !== 'unavailable') {
        const version = expertTaskVersion(remote)
        if (version < taskWatermark) return clear('unavailable')
        taskWatermark = version
      }
      rootWatermark = view.throughSeq
      state.show(snapshot)
    }
    async function read(target: ExpertTurnTarget) {
      dirty = true
      if (pending) return
      pending = true
      try {
        while (dirty && !lifetime.aborted) {
          dirty = false
          if (!matches()) return clear('revoked')
          const signal = AbortSignal.any([lifetime, AbortSignal.timeout(10000)])
          const snapshot = await readLocalExpertSnapshot(target, {
            client,
            signal,
            binding,
          })
          signal.throwIfAborted()
          if (!dirty && snapshot.state === 'ready')
            await readThreadPresentation(client, lifetime)
          signal.throwIfAborted()
          if (dirty) continue
          install(snapshot)
        }
      } finally {
        pending = false
      }
    }
    if (!matches()) return clear('revoked')
    void slot
      .run(lifetime, {
        open: (signal) =>
          client.request('expert/turn/watch', reference, { signal }),
        release: (watchId, signal) =>
          client.request(
            'expert/turn/unwatch',
            { ...reference, watchId },
            { signal },
          ),
        ready(receipt) {
          if (!receipt) return clear('unsupported')
          const { target } = ExpertTurnWatchResultSchema.parse(receipt)
          if (
            target.threadId !== threadId ||
            target.turnId !== turnId ||
            target.acceptedSeq !== acceptedSeq ||
            (proof &&
              (target.clientRequestId !== proof.clientRequestId ||
                target.textDigest !== proof.textDigest ||
                target.expertId !== proof.expertId ||
                target.expertRevision !== proof.expertRevision))
          )
            return clear('revoked')
          proof = target
          reload = (hint = false) => {
            if (pending && !hint) return
            void read(target).catch(fail)
          }
          reload()
        },
        changed(message, id) {
          if (
            message.method !== 'expert/turn/changed' ||
            message.params.watchId !== id
          )
            return
          if (message.params.status === 'revoked') clear('revoked')
          else reload?.(true)
        },
      })
      .catch((error) => {
        if (lifetime.aborted) return
        if (unsupportedHarnessCapability(error)) clear('unsupported')
        else fail(error)
      })
  }
  function update(next: ThreadTurnView | undefined) {
    if (owner.aborted) return
    const before = current
    current = next
    if (!next) return clear('loading')
    if (
      next.threadId !== threadId ||
      next.turnId !== turnId ||
      next.acceptedSeq !== acceptedSeq
    ) {
      current = undefined
      return clear('revoked')
    }
    if (!before) start()
    else if (before.throughSeq !== next.throughSeq) reload?.(true)
  }
  update(turn)
  return { expert: state.source, update }
}
