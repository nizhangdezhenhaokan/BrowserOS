import { describe, expect, it } from 'bun:test'
import type { CdpBackend } from './backends/types'
import { Browser } from './browser'
import type { WindowInfo } from './core/windows'

function browserWithWindows(windows: WindowInfo[]) {
  const createWindowCalls: unknown[] = []
  const createTabCalls: unknown[] = []
  let tabWindowId: number
  const tab = {
    targetId: 'target-1',
    tabId: 11,
    url: 'https://example.com',
    title: 'Example',
    isActive: false,
    isLoading: false,
    loadProgress: 1,
    isPinned: false,
  }
  const cdp = {
    Browser: {
      getWindows: async () => ({ windows }),
      createWindow: async (params?: unknown) => {
        createWindowCalls.push(params)
        return {
          window: {
            windowId: 7,
            windowType: 'normal',
            bounds: {},
            isActive: true,
            isVisible: true,
            tabCount: 0,
          },
        }
      },
      createTab: async (params: { windowId: number }) => {
        createTabCalls.push(params)
        tabWindowId = params.windowId
        return { tab: { ...tab, windowId: tabWindowId } }
      },
      getTabInfo: async () => ({ tab: { ...tab, windowId: tabWindowId } }),
    },
    Target: {
      on: () => () => {},
    },
    isConnected: () => true,
    connectionEpoch: () => 1,
  } as unknown as CdpBackend
  return { browser: new Browser(cdp), createWindowCalls, createTabCalls }
}

describe('Browser', () => {
  it('creates a normal window for a foreground page when needed', async () => {
    const { browser, createWindowCalls, createTabCalls } = browserWithWindows(
      [],
    )
    await expect(
      browser.newPage('https://example.com', { background: false }),
    ).resolves.toBe(1)

    expect(createWindowCalls).toEqual([undefined])
    expect(createTabCalls).toEqual([
      {
        url: 'https://example.com',
        background: false,
        windowId: 7,
      },
    ])
  })

  it('uses an existing normal window for a background tab when minimized', async () => {
    const { browser, createWindowCalls, createTabCalls } = browserWithWindows([
      {
        windowId: 8,
        windowType: 'popup',
        bounds: {},
        isActive: true,
        isVisible: true,
        tabCount: 1,
      },
      {
        windowId: 9,
        windowType: 'normal',
        bounds: { windowState: 'minimized' },
        isActive: false,
        isVisible: false,
        tabCount: 2,
      },
    ])
    await expect(
      browser.newPage('about:blank', { background: true }),
    ).resolves.toBe(1)
    expect(createWindowCalls).toEqual([])
    expect(createTabCalls).toEqual([
      { url: 'about:blank', windowId: 9, background: true },
    ])
  })

  it('does not open a new window for a background tab without a normal window', async () => {
    const { browser, createWindowCalls, createTabCalls } = browserWithWindows(
      [],
    )
    await expect(
      browser.newPage('about:blank', { background: true }),
    ).rejects.toThrow('No browser window available for a background tab')
    expect(createWindowCalls).toEqual([])
    expect(createTabCalls).toEqual([])
  })
})
