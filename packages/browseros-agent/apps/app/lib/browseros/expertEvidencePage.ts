import type { ExpertEvidenceFile } from '@browseros/shared/finance-rag/evidence'
import { resolvePanelTabId } from './panelTab'

/** Target the panel's owning tab, never another window's active business page. */
export async function openExpertEvidenceOnPage(
  file: ExpertEvidenceFile,
  isCurrent = () => true,
) {
  const { RuntimeMessageType, sendRuntimeMessage } = await import(
    '@/lib/messaging/runtime/runtimeMessages'
  )
  const tabId = await resolvePanelTabId()
  if (tabId === undefined) throw new Error('没有可用的网页')
  if (!isCurrent()) return async () => {}
  const requestId = crypto.randomUUID()
  const target = { tabId, frameId: 0 }
  await sendRuntimeMessage(
    RuntimeMessageType.showExpertEvidence,
    { requestId, file },
    target,
  )
  return async () => {
    // Navigation or closing the tab already disposes its content script.
    await sendRuntimeMessage(
      RuntimeMessageType.closeExpertEvidence,
      { requestId },
      target,
    ).catch(() => undefined)
  }
}
