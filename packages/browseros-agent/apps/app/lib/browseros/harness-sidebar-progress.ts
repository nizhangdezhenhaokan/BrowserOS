import {
  type HarnessReceiptBinding,
  sameHarnessReceiptBinding,
} from './harness-session-receipt'

/** 共享扩展上下文的隐身窗口也可能报告 inIncognitoContext=false。提交前先确认承载窗口。 */
export async function isRegularHarnessWindow() {
  if (globalThis.chrome?.extension?.inIncognitoContext) return false
  try {
    return (await chrome.windows.getCurrent()).incognito === false
  } catch {
    return false
  }
}

/** 缓存面板可能只隐藏而不卸载。可见时仅发现入口，用户点击后才取票。 */
export function watchSidebarProgress<
  Receipt extends HarnessReceiptBinding,
  Task,
>(
  watch: (onChange: (saved: Receipt | null) => void) => { unwatch: () => void },
  bind: (saved: Receipt) => Task,
  offer: (task: Task | null) => void,
) {
  if (
    globalThis.chrome?.extension?.inIncognitoContext ||
    typeof globalThis.chrome?.browserOS?.getHarnessConnection !== 'function'
  )
    return () => {}
  let unwatch: (() => void) | undefined
  function hide() {
    unwatch?.()
    unwatch = undefined
    offer(null)
  }
  function sync() {
    if (document.hidden) return hide()
    if (unwatch) return
    let previous: HarnessReceiptBinding | null = null
    unwatch = watch((saved) => {
      // 仅同一身份下允许固定原任务。切代或切换主体时先撤销原视图及在途查询。
      if (previous && saved && !sameHarnessReceiptBinding(previous, saved))
        offer(null)
      previous = saved
      offer(saved ? bind(saved) : null)
    }).unwatch
  }
  document.addEventListener('visibilitychange', sync)
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', sync)
  sync()
  return () => {
    document.removeEventListener('visibilitychange', sync)
    window.removeEventListener('pagehide', hide)
    window.removeEventListener('pageshow', sync)
    unwatch?.()
  }
}
