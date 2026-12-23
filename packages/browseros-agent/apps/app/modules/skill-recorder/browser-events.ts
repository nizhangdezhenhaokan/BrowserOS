import type { BrowserOperationInput } from '@browseros/shared/schemas/recorded-replay'

type SubmitOperation = (
  windowId: number,
  event: BrowserOperationInput,
) => Promise<boolean>

/** Observe committed navigation and tab lifecycle in the recording window. */
export function registerRecorderBrowserEvents(submit: SubmitOperation) {
  const send = (windowId: number, event: BrowserOperationInput) =>
    submit(windowId, event).catch(() => false)

  async function navigation(
    { frameId, tabId, url }: { frameId: number; tabId: number; url: string },
    operation: BrowserOperationInput['operation'],
  ) {
    if (frameId !== 0 || !/^https?:\/\//.test(url)) return
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (tab?.active) await send(tab.windowId, { operation, tab: tabId, url })
  }

  chrome.webNavigation.onCommitted.addListener((event) => {
    const operation = event.transitionQualifiers.includes('forward_back')
      ? 'history_traverse'
      : event.transitionType === 'reload'
        ? 'reload'
        : 'navigate'
    void navigation(event, operation)
  })
  chrome.webNavigation.onHistoryStateUpdated.addListener((event) => {
    void navigation(
      event,
      event.transitionQualifiers.includes('forward_back')
        ? 'history_traverse'
        : 'navigate',
    )
  })
  chrome.webNavigation.onReferenceFragmentUpdated.addListener((event) => {
    void navigation(
      event,
      event.transitionQualifiers.includes('forward_back')
        ? 'history_traverse'
        : 'navigate',
    )
  })
  chrome.tabs.onCreated.addListener(({ id, windowId }) => {
    if (id !== undefined)
      void send(windowId, { operation: 'create_tab', tab: id })
  })
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    void send(windowId, { operation: 'switch_tab', tab: tabId })
  })

  return (tabId: number, windowId: number) =>
    send(windowId, { operation: 'close_tab', tab: tabId })
}
