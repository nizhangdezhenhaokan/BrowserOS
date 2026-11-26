import { openSidePanel } from '@/lib/browseros/toggleSidePanel'
import {
  type ReplayMarkerKind,
  RuntimeMessageType,
  sendRuntimeMessage,
} from '@/lib/messaging/runtime/runtimeMessages'

export type RecorderTab = {
  panelId: string
  taskName: string
  taskId?: string
  sourceTabId?: number
  initialUrl?: string
}

const storageKey = (tabId: number) => `skill-recorder-tab:${tabId}`

export async function getRecorderTab(
  tabId: number,
): Promise<RecorderTab | undefined> {
  const key = storageKey(tabId)
  const stored = await chrome.storage.session.get(key)
  return stored[key] as RecorderTab | undefined
}

export function removeRecorderTab(tabId: number) {
  return chrome.storage.session.remove(storageKey(tabId))
}

async function focusedRecordingTab(tabId: number) {
  const tab = await chrome.tabs.get(tabId)
  const window = await chrome.windows.get(tab.windowId, { populate: true })
  const activeTab = window.tabs?.find((candidate) => candidate.active)
  if (!window.focused || !activeTab) {
    throw new Error('请在要录制的浏览器窗口中重试。')
  }
  return activeTab
}

export async function focusedRecordingWindow(
  tabId: number,
  initialUrl?: string,
) {
  const tab = await focusedRecordingTab(tabId)
  const title = tab.title?.trim()
  if (!title) throw new Error('请等待当前网页加载后再开始录制。')
  const url = initialUrl ?? tab.url
  return {
    id: tab.windowId,
    tabId: tab.id,
    title: title.slice(0, 4096),
    initialUrl: url && /^https?:\/\//.test(url) ? url : undefined,
  }
}

export async function markRecordingPage(tabId: number, kind: ReplayMarkerKind) {
  const tab = await focusedRecordingTab(tabId)
  if (tab.id === undefined || !/^https?:\/\//.test(tab.url ?? '')) {
    throw new Error('请在当前浏览器窗口打开要标记的网页。')
  }
  const marked = await sendRuntimeMessage(
    RuntimeMessageType.markRecordingPage,
    kind,
    {
      tabId: tab.id,
      frameId: 0,
    },
  ).catch(() => false)
  if (!marked) throw new Error('未能保存采集标记，请确认录制仍在进行并重试。')
}

export async function refreshRecordingSession(tabId: number) {
  const tab = await focusedRecordingTab(tabId)
  if (tab.id !== undefined) {
    await sendRuntimeMessage(
      RuntimeMessageType.refreshRecordingSession,
      undefined,
      { tabId: tab.id },
    )
  }
}

export async function flushRecordingInput(tabId: number) {
  let timeout: number | undefined
  try {
    await Promise.race([
      focusedRecordingTab(tabId)
        .then((tab) =>
          tab.id === undefined
            ? undefined
            : sendRuntimeMessage(
                RuntimeMessageType.flushRecordingInput,
                undefined,
                { tabId: tab.id },
              ),
        )
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = window.setTimeout(resolve, 250)
      }),
    ])
  } finally {
    window.clearTimeout(timeout)
  }
}

export async function openRecorderTab(task: {
  id: string
  name: string
  url?: string
}) {
  if (!task.url) throw new Error('请先填写并保存初始 URL。')
  const url = new URL(task.url)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('初始 URL 须为有效的 HTTP 或 HTTPS 地址。')
  }

  const sourceTab = await chrome.tabs.getCurrent()
  const tab = await chrome.tabs.create({
    url: url.href,
    active: true,
    windowId: sourceTab?.windowId,
  })
  if (tab.id === undefined || tab.windowId === undefined) {
    throw new Error('无法定位新打开的标签页。')
  }
  const context: RecorderTab = {
    panelId: crypto.randomUUID(),
    taskName: task.name,
    taskId: task.id,
    sourceTabId: sourceTab?.id,
    initialUrl: url.href,
  }
  await chrome.storage.session.set({ [storageKey(tab.id)]: context })
  const result = await openSidePanel({ tabId: tab.id, windowId: tab.windowId })
  if (!result.opened) throw new Error('录制面板未能打开，请在目标标签页重试。')
}

export async function returnToAutomationTask(
  tabId: number,
  { taskId, sourceTabId }: Pick<RecorderTab, 'taskId' | 'sourceTabId'>,
) {
  const query = taskId ? `?${new URLSearchParams({ task: taskId })}` : ''
  const url = chrome.runtime.getURL(`app.html#/skill-recorder${query}`)
  const { windowId } = await chrome.tabs.get(tabId)
  const source =
    sourceTabId === undefined
      ? undefined
      : await chrome.tabs.get(sourceTabId).catch(() => undefined)
  const taskTab =
    source?.url === url
      ? source
      : (await chrome.tabs.query({ windowId })).find((tab) => tab.url === url)

  if (taskTab?.id === undefined) {
    await chrome.tabs.create({ windowId, url, active: true })
    return
  }

  await chrome.tabs.update(taskTab.id, { active: true })
  if (taskTab.windowId !== windowId) {
    await chrome.windows.update(taskTab.windowId, { focused: true })
  }
}
