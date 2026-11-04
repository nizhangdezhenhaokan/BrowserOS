import { panelTabIdFromUrl } from '@/lib/browseros/panelTab'
import { LocalPageContextController } from './controller'
import { sendPageCapture } from './messages'
import {
  PAGE_CONTEXT_PORT,
  type PageContextCommand,
  type PageContextEvent,
} from './types'

const validTabIds = (ids: unknown): ids is number[] =>
  Array.isArray(ids) && ids.every((id) => Number.isSafeInteger(id) && id >= 0)

export function registerLocalPageContext() {
  const controller = new LocalPageContextController({
    getTab: (tabId) => chrome.tabs.get(tabId),
    getDocument: async (tabId) => {
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 })
      return frame?.documentId && !frame.errorOccurred
        ? { documentId: frame.documentId, url: frame.url }
        : undefined
    },
    capture: (tabId, url, ruleId) =>
      sendPageCapture(
        'localPageContext.capture',
        { url, ruleId },
        { tabId, frameId: 0 },
      ),
  })

  // Dedicated extension-only port: never routed through server messaging or diagnostics.
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PAGE_CONTEXT_PORT) return
    const sender = port.sender
    if (
      sender?.id !== chrome.runtime.id ||
      sender.tab ||
      !sender.url?.startsWith(chrome.runtime.getURL('sidepanel.html'))
    ) {
      port.disconnect()
      return
    }
    let ownerTabId: number | undefined
    const post = (event: PageContextEvent) => {
      try {
        port.postMessage(event)
      } catch {
        /* Panel disconnected; state remains in memory. */
      }
    }
    const snapshot = () => {
      if (ownerTabId !== undefined)
        post({ type: 'snapshot', snapshot: controller.snapshot(ownerTabId) })
    }
    const unsubscribe = controller.subscribe(snapshot)
    port.onDisconnect.addListener(unsubscribe)
    const handleBoundCommand = (owner: number, message: PageContextCommand) => {
      if (message.type === 'bind' && validTabIds(message.tabIds)) {
        void controller.bind(owner, message.tabIds).then(snapshot)
      } else if (message.type === 'refresh') {
        void controller.refreshOwner(owner).then(snapshot)
      } else if (message.type === 'snapshot') {
        snapshot()
      } else if (
        message.type === 'read' &&
        typeof message.requestId === 'string'
      ) {
        post({
          type: 'context',
          requestId: message.requestId,
          context: controller.read(owner, message.tabId),
        })
      }
    }
    port.onMessage.addListener((message: PageContextCommand) => {
      if (!message || typeof message !== 'object') return
      if (message.type === 'open') {
        const expected = panelTabIdFromUrl(sender.url ?? '')
        if (
          ownerTabId !== undefined ||
          !Number.isSafeInteger(message.ownerTabId) ||
          message.ownerTabId < 0 ||
          (message.tabIds !== undefined && !validTabIds(message.tabIds)) ||
          (expected !== undefined && expected !== message.ownerTabId)
        )
          return
        ownerTabId = message.ownerTabId
        void controller.open(ownerTabId, message.tabIds).then(snapshot)
        snapshot()
      } else if (ownerTabId !== undefined) {
        handleBoundCommand(ownerTabId, message)
      }
    })
  })

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === 'loading')
      controller.invalidate(tabId, change.url ?? tab.url)
    if (change.url || change.status === 'complete' || change.title) {
      void controller.refresh(tabId)
    }
  })
  chrome.tabs.onAttached.addListener((tabId) => {
    void controller.refresh(tabId)
  })
  chrome.tabs.onRemoved.addListener((tabId) => controller.closeTab(tabId))
  chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId === 0) controller.invalidate(details.tabId, details.url)
  })
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0)
      controller.invalidate(details.tabId, details.url, details.documentId)
  })
  const navigated = (details: { tabId: number; frameId: number }) => {
    if (details.frameId === 0) void controller.refresh(details.tabId)
  }
  chrome.webNavigation.onCompleted.addListener(navigated)
  const routeChanged = (details: {
    tabId: number
    frameId: number
    url: string
    documentId: string
  }) => {
    if (details.frameId !== 0) return
    controller.invalidate(details.tabId, details.url, details.documentId)
    void controller.refresh(details.tabId)
  }
  chrome.webNavigation.onHistoryStateUpdated.addListener(routeChanged)
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(routeChanged)
  chrome.webNavigation.onErrorOccurred.addListener((details) => {
    if (details.frameId === 0) controller.failNavigation(details.tabId)
  })
}
