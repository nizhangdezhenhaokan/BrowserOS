import type {
  AgentExpertSkillsParams,
  AgentExpertSkillsResult,
} from '@browseros/harness-protocol/app/agent'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { PresentationSource } from '../plugins/runtime'

/** 目录持有签名身份。组件只获得已经绑定本次选择的读取函数。 */
export interface ExpertSkillsTarget extends Readonly<AgentExpertSkillsParams> {
  readonly scope: string
  readonly catalogRevision: number
  readonly skillNames: readonly string[]
}

export type ExpertSkills = ReadonlyArray<
  Readonly<AgentExpertSkillsResult['skills'][number]>
>
export type ReadExpertSkills = (
  target: ExpertSkillsTarget,
  signal: AbortSignal,
  reconnecting: () => void,
) => Promise<ExpertSkills | 'unsupported' | 'stale'>

export type ReadSelectedSkills = (
  signal: AbortSignal,
  reconnecting: () => void,
) => Promise<ExpertSkills>

export interface ExpertTabSelection extends Readonly<AgentExpertSkillsParams> {
  readonly presentation?: PresentationSource
  readonly selectedId: string | undefined
  readonly readSkills: ReadSelectedSkills
  select(id: string | undefined): void
}

type SkillsView = 'loading' | 'reconnecting' | 'unavailable' | ExpertSkills

/** 一份状态只绑定一次选择。挂载及手动刷新各读取一次，最后一个订阅释放时清空正文。 */
export function createExpertSkills(read: ReadSelectedSkills) {
  const notifier = new Notifier(() => {})
  let view: SkillsView = 'loading'
  let active: AbortController | undefined
  let subscribers = 0

  function refresh() {
    if (!subscribers || active) return
    const request = new AbortController()
    active = request
    function update(next: SkillsView) {
      if (active !== request) return
      view = next
      notifier.markDirty()
    }
    update('loading')
    // StrictMode 的同轮试挂载不消耗一次性票据。
    queueMicrotask(async () => {
      if (active !== request) return
      try {
        update(await read(request.signal, () => update('reconnecting')))
      } catch {
        update('unavailable')
      } finally {
        if (active === request) active = undefined
      }
    })
  }
  return {
    getSnapshot: () => view,
    refresh,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(listener)
      if (++subscribers === 1) refresh()
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        unsubscribe()
        if (--subscribers) return
        active?.abort()
        active = undefined
        view = 'loading'
      }
    },
  }
}
