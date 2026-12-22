import type {
  BrowserDelegation,
  WatchTaskDetail,
} from '@browseros/harness-client-ui/browser-progress'
import type { createBrowserDelegationReader } from './harness-browser-delegation'
import type { createBrowserTurnWatch } from './harness-browser-turn-watch'

/** 展开只增加详情读取。根观察已结束或旧 Host 无订阅时，仍可独立核对原委派。 */
export function createBrowserDelegationWatch(
  source: ReturnType<typeof createBrowserTurnWatch>,
  read: ReturnType<typeof createBrowserDelegationReader>,
): (minimum: () => number) => WatchTaskDetail<BrowserDelegation> {
  return (minimum) => (signal, update) => {
    const mode = source.stopped
    if (!mode)
      return source.watch(
        (client, request, floor) => read(request, floor, client),
        minimum,
      )(signal, update)

    void read(signal, minimum()).then(
      (detail) => {
        if (!signal.aborted) update({ state: 'ready', detail, mode })
      },
      () => {
        if (!signal.aborted) update({ state: 'unavailable' })
      },
    )
    return { refresh() {} }
  }
}
