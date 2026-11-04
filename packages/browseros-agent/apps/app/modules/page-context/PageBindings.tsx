import { TabPickerPopover } from '@/components/elements/tab-picker-popover'
import { usePageContext } from './PageContextProvider'

/** Persistent capture references remain visible after temporary chat attachments clear. */
export function PageBindings() {
  const { snapshot, bind, error } = usePageContext()
  const tabIds = snapshot?.tabIds ?? []
  const selectedTabs = tabIds.map((id) => {
    const page = snapshot?.pages.find((entry) => entry.tabId === id)
    return {
      id,
      title: page?.title,
      url: page?.url,
      windowId: page?.windowId,
    } as chrome.tabs.Tab
  })
  return (
    <details
      data-private
      data-sentry-mask
      className="ph-no-capture ph-mask max-h-48 shrink-0 overflow-auto border-b px-3 py-1 text-muted-foreground text-xs"
    >
      <summary className="cursor-pointer">
        本地采集页面 · {tabIds.length} 个绑定
      </summary>
      <p className="my-1">绑定保留至手动解除，发送聊天后继续保留。</p>
      <TabPickerPopover
        variant="selector"
        side="bottom"
        selectedTabs={selectedTabs}
        onToggleTab={(tab) => {
          if (tab.id === undefined) return
          bind(
            tabIds.includes(tab.id)
              ? tabIds.filter((id) => id !== tab.id)
              : [...tabIds, tab.id],
          )
        }}
      >
        <button type="button" className="my-1 underline">
          选择采集页面
        </button>
      </TabPickerPopover>
      {selectedTabs.map((tab) => (
        <div className="my-1 flex items-center gap-2" key={tab.id}>
          <span className="min-w-0 flex-1 truncate" title={tab.url}>
            {tab.title || tab.url || `标签页 ${tab.id}`}
          </span>
          <button
            type="button"
            className="shrink-0 underline"
            onClick={() => bind(tabIds.filter((id) => id !== tab.id))}
          >
            解除绑定
          </button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
