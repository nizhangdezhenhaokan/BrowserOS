import { firstRunConfettiShownStorage } from '@/lib/onboarding/onboardingStorage'
import { isBrowserShutdownError } from './backgroundTaskLifecycle'
import {
  ConversationPanelBroker,
  type ConversationPanelBrokerDeps,
} from './conversationPanelBroker'
import { conversationPanelViewsStorage } from './conversationPanelStorage'
import { getAgentServerUrl } from './helpers'
import { openSidePanel } from './toggleSidePanel'

/** Binds the broker's narrow effects to extension APIs in the background realm. */
export function createConversationPanelBroker(
  reportError?: ConversationPanelBrokerDeps['reportError'],
): ConversationPanelBroker {
  return new ConversationPanelBroker({
    resolveServerUrl: getAgentServerUrl,
    fetch: (input, init) => fetch(input, init),
    getTab: (tabId) => chrome.tabs.get(tabId),
    openPanel: async (target) => {
      const result = await openSidePanel(target)
      if (!result.opened)
        throw new Error(`Panel did not open for tab ${target.tabId}`)
    },
    readViews: () => conversationPanelViewsStorage.getValue(),
    writeViews: (views) => conversationPanelViewsStorage.setValue(views),
    sendGlow: (tabId, message) => {
      return chrome.tabs.sendMessage(tabId, message).catch((error) => {
        if (isBrowserShutdownError(error)) throw error
      })
    },
    hasShownConfetti: () => firstRunConfettiShownStorage.getValue(),
    markConfettiShown: () => firstRunConfettiShownStorage.setValue(true),
    reportError: (error, context) => {
      reportError?.(error, context)
      if (isBrowserShutdownError(error)) return
      // biome-ignore lint/suspicious/noConsole: MV3 background failures otherwise have no durable diagnostic surface.
      console.warn('[conversation-panel-broker]', context, error)
    },
  })
}
