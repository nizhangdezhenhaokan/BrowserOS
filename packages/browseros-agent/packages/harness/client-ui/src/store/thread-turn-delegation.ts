import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { BrowserDelegation, WatchOutline } from './browser-turn-progress'
import type { ReadTaskResult, WatchTaskDetail } from './task-progress'

/** 原执行通过专用接纳核验后才允许展示。详情的展开和刷新沿用进度区状态源。 */
export function createThreadTurnDelegation(
  lifetime: AbortSignal,
  read: ReadTaskResult<BrowserDelegation>,
  watch?: WatchTaskDetail<BrowserDelegation>,
) {
  const notifier = new Notifier(() => {})
  let verified = false
  let outline: WatchOutline | false | undefined
  function publish(next: boolean) {
    if (verified === next) return
    verified = next
    notifier.markDirty()
  }
  lifetime.addEventListener('abort', () => publish(false), { once: true })
  return {
    confirm(result?: WatchOutline | false) {
      if (!lifetime.aborted && !verified) {
        outline = result
        publish(true)
      }
    },
    source: {
      read,
      watch,
      getSnapshot: () => verified && !lifetime.aborted,
      get outline(): WatchOutline | false | undefined {
        return verified ? outline : undefined
      },
      subscribe: (listener: () => void) => notifier.subscribe(listener),
    },
  }
}
export type ThreadTurnDelegation = ReturnType<
  typeof createThreadTurnDelegation
>['source']
