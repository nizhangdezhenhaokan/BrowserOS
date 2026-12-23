import type { ExpertEvidenceFile } from '@browseros/shared/finance-rag/evidence'
import type { ReplayEvent } from '@browseros/shared/schemas/recorded-replay'
import { defineExtensionMessaging } from '@webext-core/messaging'

export const RuntimeMessageType = {
  getTabId: 'runtime.getTabId',
  toggleSidePanel: 'runtime.toggleSidePanel',
  showExpertEvidence: 'runtime.showExpertEvidence',
  closeExpertEvidence: 'runtime.closeExpertEvidence',
  authSuccess: 'runtime.authSuccess',
  stopAgent: 'runtime.stopAgent',
  markRecordingPage: 'runtime.markRecordingPage',
  refreshRecordingSession: 'runtime.refreshRecordingSession',
  flushRecordingInput: 'runtime.flushRecordingInput',
} as const

export type ReplayMarkerKind = Extract<ReplayEvent, { action: 'mark' }>['kind']

export interface RuntimeTabIdResponse {
  tabId?: number
}

export interface RuntimeSidePanelToggleResponse {
  opened: boolean
}

export interface RuntimeStopAgentData {
  conversationId: string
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
  [RuntimeMessageType.markRecordingPage](kind: ReplayMarkerKind): boolean
  [RuntimeMessageType.refreshRecordingSession](): void
  [RuntimeMessageType.flushRecordingInput](): void
}

const { sendMessage, onMessage } =
  defineExtensionMessaging<RuntimeMessagesProtocol>()

export { onMessage as onRuntimeMessage, sendMessage as sendRuntimeMessage }
