import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import { expertResults } from './expert-result'
import {
  describeExpertCancellation,
  describeExpertTurn,
  expertProgress,
} from './expert-task'
import { type ExpertObservation, verifyObservation } from './expert-turn'

type Phase = 'loading' | 'unavailable' | 'unsupported' | 'revoked'
type Summary =
  | { state: Phase }
  | {
      state: 'ready'
      expertId: string
      expertRevision: string
      first: string
      cancellation?: string
    }

/** 历史仅给 Shell 一个本地核对动作。三种只读投影同时切换，不把原请求、审批正文或 Task 句柄交给组件。 */
export function createThreadExpertTask(
  owner: AbortSignal,
  refresh: () => void,
) {
  const changes = new Notifier(() => {})
  const subscribe = (listener: () => void) => changes.subscribe(listener)
  let summary: Summary = { state: 'loading' }
  let results: ReturnType<typeof expertResults>
  let progress: ReturnType<typeof expertProgress>
  function clear(state: Phase) {
    results = undefined
    progress = undefined
    summary = { state }
    changes.markDirty()
  }
  owner.addEventListener('abort', () => clear('revoked'), { once: true })
  function show(observation: ExpertObservation) {
    if (owner.aborted) return
    const phase = verifyObservation(observation)
    if (phase.state !== 'ready') return clear('revoked')
    const { view, remote } = phase
    results = expertResults({ phase })
    const current = expertProgress({ phase, task: {}, busy: false })
    progress =
      current && !current.unavailable
        ? { ...current, canRefresh: false }
        : current
    const receipt =
      remote && remote !== 'unavailable'
        ? remote.cancellation?.receipt
        : undefined
    const first =
      view.reply?.kind === 'message'
        ? '已取得即时回复'
        : view.reply?.kind === 'task'
          ? '已取得首次任务回执'
          : describeExpertTurn(view)
    summary = {
      state: 'ready',
      expertId: view.expertId,
      expertRevision: view.expertRevision,
      first,
      ...(receipt && {
        cancellation: describeExpertCancellation(
          receipt,
          false,
          !!current && !current.unavailable && current.terminal,
        ),
      }),
    }
    changes.markDirty()
  }
  return {
    show,
    clear,
    source: Object.freeze({
      subscribe,
      getSnapshot: () => summary,
      result: Object.freeze({ subscribe, getSnapshot: () => results }),
      progress: Object.freeze({ subscribe, getSnapshot: () => progress }),
      refresh() {
        if (!owner.aborted && summary.state !== 'loading') refresh()
      },
    }),
  }
}
export type ThreadExpertTask = ReturnType<
  typeof createThreadExpertTask
>['source']
