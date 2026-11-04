import { afterEach, describe, expect, it, mock } from 'bun:test'
import { prerequisitePageRules } from './rules'
import {
  PAGE_CONTEXT_PORT,
  type PageContextCommand,
  type PageContextEvent,
} from './types'

const capture = mock(
  async (
    _type: string,
    data: { url: string; ruleId: string },
    _target: { tabId: number; frameId: number },
  ) => ({
    ok: true,
    url: data.url,
    title: 'Actual business page',
    dom: '<html>LOCAL_PRIVATE_DOM</html>',
    capturedAt: 99,
  }),
)
mock.module('./messages', () => ({ sendPageCapture: capture }))
const { registerLocalPageContext } = await import('./background')
const originalChrome = globalThis.chrome
afterEach(() => {
  globalThis.chrome = originalChrome
  capture.mockClear()
})

function event<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>()
  return {
    addListener: (listener: (...args: Args) => void) => {
      listeners.add(listener)
    },
    removeListener: (listener: (...args: Args) => void) => {
      listeners.delete(listener)
    },
    dispatch: (...args: Args) => {
      for (const listener of listeners) listener(...args)
    },
  }
}

function fixture() {
  const rule = prerequisitePageRules[0]
  const tab = {
    id: 7,
    windowId: 2,
    title: 'Business',
    url: `${rule.origin}${rule.pathname}#${rule.hashPath}`,
    status: 'complete',
  }
  let documentId = 'document-1'
  const onConnect = event<[chrome.runtime.Port]>()
  const onUpdated =
    event<[number, { url?: string; status?: string }, typeof tab]>()
  const onRemoved = event<[number]>()
  const navigation = () =>
    event<
      [{ tabId: number; frameId: number; url: string; documentId: string }]
    >()
  const webNavigation = {
    onBeforeNavigate: navigation(),
    onCommitted: navigation(),
    onCompleted: navigation(),
    onHistoryStateUpdated: navigation(),
    onReferenceFragmentUpdated: navigation(),
    onErrorOccurred: navigation(),
    getFrame: async () => ({ documentId, url: tab.url, errorOccurred: false }),
  }
  globalThis.chrome = {
    runtime: {
      id: 'test-extension',
      onConnect,
      getURL: (path: string) => `chrome-extension://test-extension/${path}`,
    },
    tabs: {
      get: async () => ({ ...tab }),
      onUpdated,
      onRemoved,
      onAttached: event<[number]>(),
    },
    webNavigation,
  } as unknown as typeof chrome
  registerLocalPageContext()
  const connect = (
    sender: chrome.runtime.MessageSender = {
      id: 'test-extension',
      url: 'chrome-extension://test-extension/sidepanel.html?tabId=7',
    },
  ) => {
    const onMessage = event<[PageContextCommand]>()
    const onDisconnect = event<[]>()
    const events: PageContextEvent[] = []
    const port = {
      name: PAGE_CONTEXT_PORT,
      sender,
      onMessage,
      onDisconnect,
      postMessage: (message: PageContextEvent) => events.push(message),
      disconnect: mock(() => onDisconnect.dispatch()),
    }
    onConnect.dispatch(port as unknown as chrome.runtime.Port)
    return { ...port, events }
  }
  return {
    tab,
    connect,
    onUpdated,
    onRemoved,
    webNavigation,
    reload: () => {
      documentId = 'document-2'
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('local extension messaging and lifecycle wiring', () => {
  it('opens the fixed owner, sends only metadata, and reads DOM explicitly over the local port', async () => {
    const { connect, tab } = fixture()
    const panel = connect()
    panel.onMessage.dispatch({ type: 'open', ownerTabId: 7 })
    await flush()
    expect(capture).toHaveBeenCalledWith(
      'localPageContext.capture',
      { url: tab.url, ruleId: 'icise-center-enter' },
      { tabId: 7, frameId: 0 },
    )
    expect(JSON.stringify(panel.events)).not.toContain('LOCAL_PRIVATE_DOM')
    panel.onMessage.dispatch({ type: 'read', tabId: 7, requestId: 'read-1' })
    expect(panel.events.at(-1)).toMatchObject({
      type: 'context',
      requestId: 'read-1',
      context: {
        documentId: 'document-1',
        status: 'captured',
        dom: '<html>LOCAL_PRIVATE_DOM</html>',
      },
    })
    panel.onMessage.dispatch({ type: 'read', tabId: 999, requestId: 'unbound' })
    expect(panel.events.at(-1)).toMatchObject({
      type: 'context',
      context: undefined,
    })
  })

  it('rejects content-script ports, external senders, and mismatched ownership', async () => {
    const { connect } = fixture()
    for (const sender of [
      {
        id: 'other-extension',
        url: 'chrome-extension://test-extension/sidepanel.html?tabId=7',
      },
      {
        id: 'test-extension',
        url: 'http://icise.sgcc.com.cn/',
        tab: { id: 7 } as chrome.tabs.Tab,
      },
    ])
      expect(connect(sender).disconnect).toHaveBeenCalledTimes(1)
    const panel = connect()
    panel.onMessage.dispatch({ type: 'open', ownerTabId: 8 })
    await flush()
    expect(capture).not.toHaveBeenCalled()
  })

  it('clears on reload, recaptures the new document, and ignores subframe navigation', async () => {
    const { connect, webNavigation, reload, tab } = fixture()
    const panel = connect()
    panel.onMessage.dispatch({ type: 'open', ownerTabId: 7 })
    await flush()
    const details = {
      tabId: 7,
      frameId: 0,
      url: tab.url,
      documentId: 'document-2',
    }
    webNavigation.onBeforeNavigate.dispatch(details)
    expect(panel.events.at(-1)).toMatchObject({
      type: 'snapshot',
      snapshot: { pages: [{ status: 'loading', domLength: 0 }] },
    })
    reload()
    webNavigation.onCommitted.dispatch(details)
    webNavigation.onCompleted.dispatch(details)
    await flush()
    expect(panel.events.at(-1)).toMatchObject({
      type: 'snapshot',
      snapshot: { pages: [{ status: 'captured', documentId: 'document-2' }] },
    })
    webNavigation.onBeforeNavigate.dispatch({ ...details, frameId: 10 })
    expect(capture).toHaveBeenCalledTimes(2)
  })

  it('clears matched DOM on hash navigation and preserves explicit unbind across panel remounts', async () => {
    const { connect, tab, webNavigation } = fixture()
    const panel = connect()
    panel.onMessage.dispatch({ type: 'open', ownerTabId: 7 })
    await flush()
    tab.url = tab.url.replace('/centerEnter', '/other')
    webNavigation.onReferenceFragmentUpdated.dispatch({
      tabId: 7,
      frameId: 0,
      url: tab.url,
      documentId: 'document-1',
    })
    await flush()
    expect(panel.events.at(-1)).toMatchObject({
      type: 'snapshot',
      snapshot: { pages: [{ status: 'unmatched', domLength: 0 }] },
    })
    panel.onMessage.dispatch({ type: 'bind', tabIds: [] })
    panel.disconnect()
    const reopened = connect()
    reopened.onMessage.dispatch({ type: 'open', ownerTabId: 7 })
    await flush()
    expect(reopened.events.at(-1)).toMatchObject({
      type: 'snapshot',
      snapshot: { tabIds: [], pages: [] },
    })
  })
})
