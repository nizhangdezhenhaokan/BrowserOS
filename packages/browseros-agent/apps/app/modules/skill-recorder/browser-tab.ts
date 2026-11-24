import { openSidePanel } from '@/lib/browseros/toggleSidePanel'

export type RecorderTab = { panelId: string; taskName: string }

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

export async function openRecorderTab(task: { name: string; url?: string }) {
  if (!task.url) throw new Error('请先填写并保存初始 URL。')
  const url = new URL(task.url)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('初始 URL 须为有效的 HTTP 或 HTTPS 地址。')
  }

  const tab = await chrome.tabs.create({ url: url.href, active: true })
  if (tab.id === undefined || tab.windowId === undefined) {
    throw new Error('无法定位新打开的标签页。')
  }
  const context: RecorderTab = {
    panelId: crypto.randomUUID(),
    taskName: task.name,
  }
  await chrome.storage.session.set({ [storageKey(tab.id)]: context })
  const result = await openSidePanel({ tabId: tab.id, windowId: tab.windowId })
  if (!result.opened) throw new Error('录制面板未能打开，请在目标标签页重试。')
}
