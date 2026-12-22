import { createThreadTurnDelegation } from '@browseros/harness-client-ui/thread-history'
import { createBrowserDelegationReader } from './harness-browser-delegation'
import { watchBrowserOutline } from './harness-browser-outline'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import type { BrowserTurnClient } from './harness-browser-turn'
import {
  type ThreadDetailConnection,
  watchThreadDelegation,
} from './harness-thread-delegation-watch'

/** 只用展开行借来的连接和原接纳。审批、停止和手动读取共用父子水位。 */
export function bindThreadDelegation(
  browser: Pick<BrowserTurnClient, 'readDelegation'>,
  saved: BrowserTurnTarget,
  lifetime: AbortSignal,
  minimum: () => number,
  connection?: ThreadDetailConnection,
) {
  const inspect = createBrowserDelegationReader(saved, (data) => {
    if (data.purpose) saved.purpose = data.purpose
    detail.confirm(
      data.purpose
        ? connection
          ? watchBrowserOutline(saved, minimum, { connection, lifetime })
          : false
        : undefined,
    )
  })
  const detail = createThreadTurnDelegation(
    lifetime,
    read,
    connection &&
      watchThreadDelegation(connection, saved.receipt, lifetime, minimum, read),
  )
  async function read(signal: AbortSignal) {
    const request = AbortSignal.any([
      signal,
      lifetime,
      AbortSignal.timeout(10_000),
    ])
    const value = await inspect(request, minimum, browser)
    request.throwIfAborted()
    return value
  }
  return { source: detail.source, read }
}
