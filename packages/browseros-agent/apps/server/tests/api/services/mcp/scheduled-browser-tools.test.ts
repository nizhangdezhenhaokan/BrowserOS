import { describe, expect, it, mock } from 'bun:test'
import type { BrowserSession } from '@browseros/browser-core/core/session'
import { createBrowserOutputFileAccess } from '@browseros/browser-mcp/output-file'
import type { ToolResult } from '@browseros/browser-mcp/tools/framework'
import { BrowserMcpModule } from '../../../../src/api/services/mcp/browser-mcp-module'

function scheduledTools(backgroundWindowId = async () => 7) {
  const openTab = mock(
    async (
      _url: string,
      options?: Parameters<BrowserSession['pages']['newPage']>[1],
    ) => {
      options?.onCreated?.(102)
      return 2
    },
  )
  const createWindow = mock(async () => ({}))
  const rawCdp = mock(async () => ({}))
  const associateTabs = mock(() => true)
  const trackTab = mock(() => {})
  const addCreatedPages = mock(() => {})
  const conversationId = 'scheduled-task'
  const browserMcp = new BrowserMcpModule({
    version: 'test',
    browserSession: {
      pages: { newPage: openTab, getTabId: () => 102 },
      windows: { backgroundWindowId, create: createWindow },
      cdp: rawCdp,
    } as unknown as BrowserSession,
    conversationRuns: {
      activeRun: () => ({
        conversationId,
        runId: 'scheduled-run',
        panelsVisible: false,
        tabGroup: undefined,
        signal: new AbortController().signal,
        associateTabs,
        onBackgroundTabCreated: trackTab,
      }),
    },
    tabGroups: { addCreatedPages },
  })
  const lease = browserMcp.createLease({
    conversationId,
    readOnly: false,
    outputFileAccess: createBrowserOutputFileAccess(),
  })
  const server = browserMcp.createMcpServer({ leaseToken: lease.token })
  const { _registeredTools: tools } = server as unknown as {
    _registeredTools: Record<
      string,
      { handler: (args: Record<string, unknown>) => Promise<ToolResult> }
    >
  }
  return {
    tools,
    openTab,
    createWindow,
    rawCdp,
    associateTabs,
    trackTab,
    addCreatedPages,
  }
}

describe('scheduled browser tools', () => {
  it('reports a missing tab host without opening a window', async () => {
    const { tools, openTab, createWindow } = scheduledTools(async () => {
      throw new Error('No browser window available for a background tab')
    })
    const result = await tools.tabs.handler({
      action: 'new',
      url: 'https://example.com/task',
    })
    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining('No browser window available'),
    })
    expect(openTab).not.toHaveBeenCalled()
    expect(createWindow).not.toHaveBeenCalled()
  })

  it('rejects blank tabs and opens explicit targets in the background', async () => {
    const { tools, openTab, associateTabs, trackTab, addCreatedPages } =
      scheduledTools()
    for (const args of [
      { action: 'new' },
      { action: 'new', url: 'about:blank#test' },
    ]) {
      expect((await tools.tabs.handler(args)).isError).toBe(true)
    }
    expect(
      (
        await tools.run.handler({
          code: 'await browser.pages.newPage("about:blank")',
        })
      ).isError,
    ).toBe(true)
    expect(openTab).not.toHaveBeenCalled()

    expect(
      (
        await tools.tabs.handler({
          action: 'new',
          url: 'https://example.com/task',
          background: false,
        })
      ).isError,
    ).toBeFalsy()
    expect(
      (
        await tools.run.handler({
          code: 'return await browser.pages.newPage("https://example.com/task")',
        })
      ).isError,
    ).toBeFalsy()
    expect(
      openTab.mock.calls.map(([url, options]) => [
        url,
        options?.background,
        options?.windowId,
      ]),
    ).toEqual([
      ['https://example.com/task', true, 7],
      ['https://example.com/task', true, 7],
    ])
    expect(trackTab).toHaveBeenCalledWith(102)
    expect(associateTabs).not.toHaveBeenCalled()
    expect(addCreatedPages).not.toHaveBeenCalled()
  })

  it('rejects creating windows through native tools and the browser SDK', async () => {
    const { tools, createWindow, rawCdp } = scheduledTools()
    expect((await tools.windows.handler({ action: 'create' })).isError).toBe(
      true,
    )
    expect(
      (await tools.run.handler({ code: 'await browser.windows.create()' }))
        .isError,
    ).toBe(true)
    expect(
      (
        await tools.run.handler({
          code: 'await browser.cdp("Target.createTarget", { url: "about:blank" })',
        })
      ).isError,
    ).toBe(true)
    expect(createWindow).not.toHaveBeenCalled()
    expect(rawCdp).not.toHaveBeenCalled()
  })
})
