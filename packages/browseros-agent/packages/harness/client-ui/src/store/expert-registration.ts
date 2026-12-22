import type {
  AgentExpertCandidate,
  AgentExpertCandidates,
  AgentExpertRegistrationParams,
} from '@browseros/harness-protocol/app/agent'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'

export interface ExpertRegistrationTarget extends AgentExpertCandidate {
  readonly scope: string
  readonly afterDiscoveryId: string
}

export interface PendingExpertRegistration {
  readonly owner: string
  readonly request: Readonly<AgentExpertRegistrationParams>
}

export type ExpertRegistrationSnapshot =
  | { state: 'ready'; scope: string; candidates: AgentExpertCandidates }
  | { state: 'registered'; expert: AgentExpertCandidate }
  | { state: 'pending'; original: PendingExpertRegistration; missing: boolean }
  | { state: 'stale' | 'failed' | 'unsupported' | 'unavailable' }

type ReadMode = 'sync' | 'release'

export interface ExpertRegistrationActions {
  read(
    signal: AbortSignal,
    original?: PendingExpertRegistration,
    mode?: ReadMode,
  ): Promise<ExpertRegistrationSnapshot>
  register(
    target: ExpertRegistrationTarget,
    signal: AbortSignal,
  ): Promise<ExpertRegistrationSnapshot>
  subscribe(invalidated: (afterDiscoveryId: string) => void): () => void
}

type View =
  | ExpertRegistrationSnapshot
  | { state: 'loading' }
  | { state: 'submitting'; expert: AgentExpertCandidate }

/** 打开时绑定候选快照。迟到事件只触发一次补读，绝不用新配置替换用户已确认的目标。 */
export function createExpertRegistration(actions: ExpertRegistrationActions) {
  const notifier = new Notifier(() => {})
  let view: View = { state: 'loading' }
  let active: AbortController | undefined
  let invalidated: string | null | undefined
  let detach: (() => void) | undefined
  let listeners = 0
  let generation = 0

  function show(next: View) {
    view = next
    notifier.markDirty()
  }

  function affected(snapshot: View, id: string | null | undefined) {
    if (id === undefined) return false
    if (snapshot.state === 'ready')
      return id === null || snapshot.candidates.discoveryId === id
    return (
      snapshot.state === 'pending' &&
      (id === null || snapshot.original.request.afterDiscoveryId === id)
    )
  }

  function invalidate(id: string) {
    if (active) {
      invalidated = invalidated !== undefined && invalidated !== id ? null : id
    } else if (affected(view, id)) {
      void load(undefined, 'sync')
    }
  }

  async function load(
    target?: ExpertRegistrationTarget,
    mode?: ReadMode,
    original = view.state === 'pending' ? view.original : undefined,
  ) {
    if (active || !listeners) return
    const request = new AbortController()
    active = request
    invalidated = undefined
    show(
      target ? { state: 'submitting', expert: target } : { state: 'loading' },
    )
    try {
      const next = target
        ? await actions.register(target, request.signal)
        : await actions.read(request.signal, original, mode)
      if (active !== request) return
      if (affected(next, invalidated)) {
        // 另一页可能已核对并移除会话记录。仍需按本页持有的原键重读，不能认领后来的记录。
        active = undefined
        void load(
          undefined,
          'sync',
          next.state === 'pending' ? next.original : undefined,
        )
        return
      }
      show(next)
    } catch {
      if (active === request)
        show(
          original
            ? { state: 'pending', original, missing: false }
            : { state: 'unavailable' },
        )
    } finally {
      if (active === request) active = undefined
    }
  }

  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(() => listener())
      if (++listeners === 1) {
        const token = ++generation
        detach = actions.subscribe((id) => {
          if (token === generation) invalidate(id)
        })
        void load()
      }
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        unsubscribe()
        if (--listeners) return
        generation++
        detach?.()
        detach = undefined
        active?.abort()
        active = undefined
        view = { state: 'loading' }
      }
    },
    refresh(rendered: View, releaseMissing = false) {
      if (
        rendered !== view ||
        (releaseMissing && (view.state !== 'pending' || !view.missing))
      )
        return
      void load(undefined, releaseMissing ? 'release' : undefined)
    },
    confirm(rendered: View, expert: AgentExpertCandidate) {
      // 只接受当前面板展示的同一对象，不能按同名 ID 自动迁移到另一批次。
      if (
        rendered !== view ||
        view.state !== 'ready' ||
        view.candidates.discovering ||
        !view.candidates.items.includes(expert)
      )
        return
      void load({
        scope: view.scope,
        afterDiscoveryId: view.candidates.discoveryId,
        expertId: expert.expertId,
        configRevision: expert.configRevision,
      })
    },
  }
}
