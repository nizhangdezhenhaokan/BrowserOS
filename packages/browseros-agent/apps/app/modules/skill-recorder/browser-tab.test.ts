import { afterEach, expect, it, mock } from 'bun:test'

const openSidePanel = mock(async () => ({ opened: true }))
mock.module('@/lib/browseros/toggleSidePanel', () => ({ openSidePanel }))
mock.module('@/lib/messaging/runtime/runtimeMessages', () => ({
  RuntimeMessageType: {},
  sendRuntimeMessage: mock(),
}))

const { openRecorderTab, returnToAutomationTask } = await import(
  './browser-tab'
)
const originalChrome = globalThis.chrome
const appUrl = 'chrome-extension://extension/app.html'
const taskUrl = `${appUrl}#/skill-recorder?task=task-id`

function useTabs(tabs: Array<{ id: number; windowId: number; url?: string }>) {
  const getCurrent = mock(async () => tabs[0])
  const create = mock(async (_options: chrome.tabs.CreateProperties) => ({
    id: 10,
    windowId: 2,
  }))
  const update = mock(
    async (_id: number, _options: chrome.tabs.UpdateProperties) => {},
  )
  const focusWindow = mock(
    async (_id: number, _options: chrome.windows.UpdateInfo) => {},
  )
  const set = mock(async (_values: Record<string, unknown>) => {})
  globalThis.chrome = {
    tabs: {
      getCurrent,
      create,
      update,
      get: async (id: number) => {
        const tab = tabs.find((tab) => tab.id === id)
        if (!tab) throw new Error('Tab closed')
        return tab
      },
      query: async ({ windowId }: chrome.tabs.QueryInfo) =>
        tabs.filter((tab) => tab.windowId === windowId),
    },
    windows: { update: focusWindow },
    storage: { session: { set } },
    runtime: {
      getURL: (path: string) => `chrome-extension://extension/${path}`,
    },
  } as unknown as typeof chrome
  return { create, update, focusWindow, set }
}

afterEach(() => {
  globalThis.chrome = originalChrome
  openSidePanel.mockClear()
})

it('记录任务卡片和来源标签页供录制完成后返回', async () => {
  const browser = useTabs([{ id: 5, windowId: 2, url: taskUrl }])
  await openRecorderTab({
    id: 'task-id',
    name: '测试任务',
    url: 'https://example.test/',
  })

  expect(browser.create).toHaveBeenCalledWith({
    url: 'https://example.test/',
    active: true,
    windowId: 2,
  })
  expect(browser.set).toHaveBeenCalledWith({
    'skill-recorder-tab:10': {
      taskId: 'task-id',
      taskName: '测试任务',
      sourceTabId: 5,
      panelId: expect.any(String),
      initialUrl: 'https://example.test/',
    },
  })
  expect(openSidePanel).toHaveBeenCalledWith({ tabId: 10, windowId: 2 })
})

it('返回原任务标签页并保留其表单状态', async () => {
  const browser = useTabs([
    { id: 5, windowId: 3, url: taskUrl },
    { id: 10, windowId: 2, url: 'https://example.test/' },
  ])
  await returnToAutomationTask(10, { taskId: 'task-id', sourceTabId: 5 })

  expect(browser.update).toHaveBeenCalledWith(5, { active: true })
  expect(browser.focusWindow).toHaveBeenCalledWith(3, { focused: true })
  expect(browser.create).not.toHaveBeenCalled()
})

it('来源标签页已经离开时重新打开对应任务', async () => {
  const browser = useTabs([
    { id: 5, windowId: 2, url: `${appUrl}#/home` },
    { id: 10, windowId: 2, url: 'https://example.test/' },
  ])
  await returnToAutomationTask(10, { taskId: 'task-id', sourceTabId: 5 })

  expect(browser.create).toHaveBeenCalledWith({
    windowId: 2,
    url: taskUrl,
    active: true,
  })
  expect(browser.update).not.toHaveBeenCalled()
})
