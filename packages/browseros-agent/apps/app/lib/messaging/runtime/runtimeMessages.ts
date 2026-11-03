import type { ExpertEvidenceFile } from '@browseros/shared/finance-rag/evidence'
import { defineExtensionMessaging } from '@webext-core/messaging'

export const RuntimeMessageType = {
  getTabId: 'runtime.getTabId',
  toggleSidePanel: 'runtime.toggleSidePanel',
  showExpertEvidence: 'runtime.showExpertEvidence',
  closeExpertEvidence: 'runtime.closeExpertEvidence',
  authSuccess: 'runtime.authSuccess',
  stopAgent: 'runtime.stopAgent',
} as const

export interface RuntimeTabIdResponse {
  tabId?: number
}

export interface RuntimeStopAgentData {
  conversationId: string
}

export interface RuntimeSidePanelToggleResponse {
  opened: boolean
}

type RuntimeMessagesProtocol = {
  [RuntimeMessageType.getTabId](): RuntimeTabIdResponse
  [RuntimeMessageType.toggleSidePanel](): RuntimeSidePanelToggleResponse
  [RuntimeMessageType.showExpertEvidence](data: {
    requestId: string
    file: ExpertEvidenceFile
  }): void
  [RuntimeMessageType.closeExpertEvidence](data: { requestId: string }): void
  [RuntimeMessageType.authSuccess](): void
  [RuntimeMessageType.stopAgent](data: RuntimeStopAgentData): void
}

const { sendMessage, onMessage } =
  defineExtensionMessaging<RuntimeMessagesProtocol>()

export { onMessage as onRuntimeMessage, sendMessage as sendRuntimeMessage }
