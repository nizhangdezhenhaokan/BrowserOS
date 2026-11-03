import {
  onRuntimeMessage,
  RuntimeMessageType,
} from '@/lib/messaging/runtime/runtimeMessages'
import { createExpertEvidenceOverlay } from './expertEvidenceOverlay'

export function registerExpertEvidenceOverlay() {
  const overlay = createExpertEvidenceOverlay()
  const stopOpen = onRuntimeMessage(
    RuntimeMessageType.showExpertEvidence,
    ({ data }) => {
      overlay.open(data.requestId, data.file)
    },
  )
  const stopClose = onRuntimeMessage(
    RuntimeMessageType.closeExpertEvidence,
    ({ data }) => overlay.close(data.requestId),
  )
  return {
    close: () => overlay.close(),
    dispose: () => {
      stopOpen()
      stopClose()
      overlay.destroy()
    },
  }
}
