import type { BrowserAdmissionChecks } from '@browseros/harness-client-ui/browser-progress'
import { useEffect, useEffectEvent, useState } from 'react'
import {
  type RecoveredBrowserTurn,
  watchBrowserAdmissionChecks,
} from '@/lib/browseros/harness-browser-admission'
import type { PendingBrowserAdmission } from '@/lib/browseros/harness-browser-pending-admission'

/** 设置卡片与页脚独占其查询，隐藏或卸载只释放监听和连接。 */
export function useHarnessBrowserAdmission(
  enabled: boolean,
  local: PendingBrowserAdmission | undefined,
  onAccepted: (turn: RecoveredBrowserTurn) => void,
  onCleared: () => void,
) {
  const [checks, publish] = useState<BrowserAdmissionChecks>()
  const accept = useEffectEvent(onAccepted)
  const cleared = useEffectEvent(onCleared)
  useEffect(() => {
    publish(undefined)
    if (!enabled) return
    let stop: (() => void) | undefined
    function hide() {
      stop?.()
      stop = undefined
      publish(undefined)
    }
    function sync() {
      if (document.hidden) return hide()
      stop ??= watchBrowserAdmissionChecks(local, publish, accept, cleared)
    }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pageshow', sync)
    window.addEventListener('pagehide', hide)
    sync()
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('pagehide', hide)
      stop?.()
    }
  }, [enabled, local])
  return enabled ? checks : undefined
}
