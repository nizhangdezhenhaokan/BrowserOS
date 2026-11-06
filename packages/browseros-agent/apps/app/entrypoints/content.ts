import { mountFinanceSidebarTrigger } from '@/lib/browseros/mountFinanceSidebarTrigger'
import { registerExpertEvidenceOverlay } from '@/lib/browseros/registerExpertEvidenceOverlay'

export default defineContentScript({
  matches: ['*://*/*'],
  runAt: 'document_idle',
  main(ctx) {
    mountFinanceSidebarTrigger()
    const overlay = registerExpertEvidenceOverlay()
    ctx.onInvalidated(overlay.dispose)
    ctx.addEventListener(window, 'pagehide', overlay.close)
  },
})
