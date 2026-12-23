import { registerDiagnostics } from '@browseros/diagnostics/extension'
import { storage } from '@wxt-dev/storage'
import { BackgroundTaskLifecycle } from '@/lib/browseros/backgroundTaskLifecycle'
import { Capabilities } from '@/lib/browseros/capabilities'
import { createConversationPanelBroker } from '@/lib/browseros/conversationPanelBroker.browser'
import {
  getAgentServerUrl,
  getHealthCheckUrl,
  getMcpServerUrl,
} from '@/lib/browseros/helpers'
import {
  initializeSidePanelOptions,
  openSidePanel,
  prepareTabSidePanel,
  toggleSidePanel,
} from '@/lib/browseros/toggleSidePanel'
import { setupLlmProvidersBackupToBrowserOS } from '@/lib/llm-providers/storage'
import { fetchMcpTools } from '@/lib/mcp/client'
import {
  onRuntimeMessage,
  RuntimeMessageType,
} from '@/lib/messaging/runtime/runtimeMessages'
import { onServerMessage } from '@/lib/messaging/server/serverMessages'
import { onOpenSidePanelWithSearch } from '@/lib/messaging/sidepanel/openSidepanelWithSearch'
import { authRedirectPathStorage } from '@/lib/onboarding/onboardingStorage'
import { createScheduleSyncBroker } from '@/lib/schedules/scheduleSyncBroker.browser'
import { searchActionsStorage } from '@/lib/search-actions/searchActionsStorage'
import { selectedTextStorage } from '@/lib/selected-text/selectedTextStorage'
import { sentry } from '@/lib/sentry/sentry'
import { stopAgentStorage } from '@/lib/stop-agent/stop-agent-storage'
import { startLocalFirstMigration } from '@/modules/local-first-migration/start-local-first-migration'
import { registerRecorderBrowserEvents } from '@/modules/skill-recorder/browser-events'
import {
  getRecorderTab,
  removeRecorderTab,
} from '@/modules/skill-recorder/browser-tab'
import { commandRecorderPanel } from '@/modules/skill-recorder/client'
import { scheduledJobRuns } from './scheduledJobRuns'

const LEGACY_TOOL_APPROVAL_STORAGE_KEYS = [
  'local:tool-approval-config',
  'local:pending-tool-approvals',
  'local:approval-responses',
  'local:tool-execution-log',
] as const

/**
 * Removes persisted state for the unshipped Tool Approvals feature during extension updates.
 */
const cleanupLegacyToolApprovalStorage = async () => {
  await storage.removeItems([...LEGACY_TOOL_APPROVAL_STORAGE_KEYS])
}

export default defineBackground(() => {
  registerDiagnostics('browseros', getAgentServerUrl)
  let replayQueue = Promise.resolve()
  async function recordingSession(windowId: number) {
    if (!(await chrome.windows.get(windowId).catch(() => null))?.focused)
      return null
    const response = await fetch(
      `${await getAgentServerUrl()}/skill-recorder/replay?windowId=${windowId}`,
      { signal: AbortSignal.timeout(2000) },
    )
    if (!response.ok) return null
    const result = await response.json()
    return typeof result.session === 'string' ? result.session : null
  }

  function enqueueReplay(submit: () => Promise<boolean>) {
    const task = replayQueue.then(submit)
    replayQueue = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  async function submitReplay(
    windowId: number,
    session: string,
    event: unknown,
  ) {
    const response = await fetch(
      `${await getAgentServerUrl()}/skill-recorder/replay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, windowId, event }),
        signal: AbortSignal.timeout(2500),
      },
    )
    return response.ok
  }

  const recordTabRemoval = registerRecorderBrowserEvents((windowId, event) => {
    const capturedSession = recordingSession(windowId).catch(() => null)
    return enqueueReplay(async () => {
      const session = await capturedSession
      return session ? submitReplay(windowId, session, event) : false
    })
  })

  onServerMessage('replayRecordingSession', async ({ sender }) => {
    const tab = sender.tab
    return tab?.active ? recordingSession(tab.windowId) : null
  })
  onServerMessage('recordReplayAction', async ({ data, sender }) => {
    // 只信任浏览器给出的标签页及框架地址，按接收顺序提交操作。
    if (
      sender.tab?.id === undefined ||
      !sender.tab.active ||
      !sender.tab.url ||
      !sender.url
    )
      return false
    const url = sender.frameId ? sender.tab.url : sender.url
    const frame = sender.frameId ? sender.url : undefined
    const tab = sender.tab.id
    const windowId = sender.tab.windowId
    return enqueueReplay(async () => {
      if (!(await chrome.windows.get(windowId).catch(() => null))?.focused)
        return false
      return submitReplay(windowId, data.session, {
        ...data.action,
        tab,
        url,
        frame,
      })
    })
  })
  const tasks = new BackgroundTaskLifecycle((error, operation) => {
    sentry.captureException(error, { extra: { operation } })
  })
  chrome.runtime.onSuspend.addListener(() => tasks.stop())
  // One background broker owns the long-lived server subscription and all
  // panel-routing effects; individual React panels can come and go freely.
  const conversationPanelBroker = createConversationPanelBroker(
    (error, context) => {
      tasks.handleError(error, `conversation-panel:${context.phase}`)
    },
  )
  let brokerTask = Promise.resolve()
  const scheduleSyncBroker = createScheduleSyncBroker((error) => {
    tasks.handleError(error, 'scheduled-jobs:sync')
  })
  let scheduleSyncTask = Promise.resolve()
  let migrationTask = Promise.resolve()
  const startSubscriptions = () => {
    tasks.addCleanup(() => conversationPanelBroker.stop())
    tasks.addCleanup(() => scheduleSyncBroker.stop())
    tasks.addCleanup(
      setupLlmProvidersBackupToBrowserOS((error) => {
        tasks.handleError(error, 'providers:backup')
      }),
    )
    const previousTask = brokerTask
    brokerTask = tasks.run('conversation-panel:start', async (signal) => {
      await previousTask
      signal.throwIfAborted()
      await conversationPanelBroker.start()
    })
    const previousScheduleSync = scheduleSyncTask
    scheduleSyncTask = tasks.run('scheduled-jobs:subscribe', async (signal) => {
      await previousScheduleSync
      signal.throwIfAborted()
      await scheduleSyncBroker.start()
    })
    const previousMigration = migrationTask
    migrationTask = tasks.run('local-first:migration', async (signal) => {
      await previousMigration
      signal.throwIfAborted()
      await startLocalFirstMigration(signal)
    })
  }
  startSubscriptions()
  chrome.runtime.onSuspendCanceled.addListener(() => {
    if (tasks.resume()) startSubscriptions()
  })

  // Registration never opens a panel. Per-tab URLs let panels opened by the
  // native Alt+A shortcut identify their owner without following tab switches.
  const preparePanel = (tabId: number) => {
    void tasks.run('side-panel:prepare', () => prepareTabSidePanel(tabId))
  }
  void tasks.run('side-panel:initialize', async (signal) => {
    await initializeSidePanelOptions()
    signal.throwIfAborted()
    const tabs = await chrome.tabs.query({})
    signal.throwIfAborted()
    for (const tab of tabs) {
      if (tab.id !== undefined) preparePanel(tab.id)
    }
  })
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id !== undefined) preparePanel(tab.id)
  })

  function closeRecorderPanel(tabId: number, tabRemoved = false) {
    void tasks.run('skill-recorder:close-panel', async (signal) => {
      const context = await getRecorderTab(tabId)
      if (!context) return
      if (tabRemoved) await removeRecorderTab(tabId)
      const baseUrl = await getAgentServerUrl()
      await commandRecorderPanel(baseUrl, context.panelId, 'close', { signal })
    })
  }
  chrome.sidePanel.onClosed?.addListener(({ tabId }) => {
    if (tabId === undefined) return
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.active) closeRecorderPanel(tabId)
      })
      .catch(() => undefined)
  })

  void tasks.run('capabilities:initialize', () => Capabilities.initialize())

  void tasks.run('scheduled-jobs:initialize', scheduledJobRuns)

  chrome.action.onClicked.addListener((tab) => {
    if (typeof tab.id === 'number' && typeof tab.windowId === 'number') {
      const target = { tabId: tab.id, windowId: tab.windowId }
      void tasks.run('side-panel:toggle', () => toggleSidePanel(target))
    }
  })

  onOpenSidePanelWithSearch('open', async (messageData) => {
    const currentTab =
      messageData.sender.tab ??
      (
        await chrome.tabs.query({
          active: true,
          currentWindow: true,
        })
      )[0]
    if (
      typeof currentTab?.id === 'number' &&
      typeof currentTab.windowId === 'number'
    ) {
      const { opened } = await openSidePanel({
        tabId: currentTab.id,
        windowId: currentTab.windowId,
      })

      if (opened) {
        const action = { ...messageData.data, tabId: currentTab.id }
        setTimeout(() => {
          void tasks.run('search-actions:write', () =>
            searchActionsStorage.setValue(action),
          )
        }, 500)
      }
      return opened
    }
    return false
  })

  chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
      void tasks.run('side-panel:install', initializeSidePanelOptions)
    }

    if (details.reason === chrome.runtime.OnInstalledReason.UPDATE) {
      void tasks.run('tool-approvals:cleanup', cleanupLegacyToolApprovalStorage)
    }
  })

  onRuntimeMessage(RuntimeMessageType.getTabId, ({ sender }) => {
    return { tabId: sender.tab?.id }
  })

  onRuntimeMessage(RuntimeMessageType.toggleSidePanel, async ({ sender }) => {
    const tabId = sender.tab?.id
    const windowId = sender.tab?.windowId
    if (typeof tabId !== 'number' || typeof windowId !== 'number') {
      return { opened: false }
    }
    return openSidePanel({ tabId, windowId })
  })

  onRuntimeMessage(RuntimeMessageType.authSuccess, async ({ sender }) => {
    if (!sender.tab?.id) return

    const tabId = sender.tab.id

    try {
      const redirectPath = await authRedirectPathStorage.getValue()
      const hash = redirectPath || '/home'
      await chrome.tabs.update(tabId, {
        url: chrome.runtime.getURL(`app.html#${hash}`),
      })
      if (redirectPath) await authRedirectPathStorage.removeValue()
    } catch {
      await chrome.tabs.update(tabId, {
        url: chrome.runtime.getURL('app.html#/home'),
      })
    }
  })

  onRuntimeMessage(RuntimeMessageType.stopAgent, async ({ data }) => {
    await stopAgentStorage.setValue({
      conversationId: data.conversationId,
      timestamp: Date.now(),
    })
  })

  chrome.tabs.onRemoved.addListener((tabId, { windowId }) => {
    void recordTabRemoval(tabId, windowId).finally(() =>
      closeRecorderPanel(tabId, true),
    )
    void tasks.run('conversation-panel:remove-tab', () =>
      conversationPanelBroker.removeTab(tabId),
    )
    void tasks.run('selected-text:remove-tab', async (signal) => {
      const key = String(tabId)
      const map = await selectedTextStorage.getValue()
      signal.throwIfAborted()
      if (map[key]) {
        const { [key]: _, ...rest } = map
        await selectedTextStorage.setValue(rest)
      }
    })
  })

  onServerMessage('checkHealth', async () => {
    try {
      const url = await getHealthCheckUrl()
      const response = await fetch(url)
      return { healthy: response.ok }
    } catch {
      return { healthy: false }
    }
  })

  onServerMessage('fetchMcpTools', async () => {
    try {
      const url = await getMcpServerUrl()
      const tools = await fetchMcpTools(url)
      return { tools }
    } catch (err) {
      return {
        tools: [],
        error: err instanceof Error ? err.message : 'Failed to fetch tools',
      }
    }
  })
})
