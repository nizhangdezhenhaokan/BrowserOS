import { mountFinanceSidebarTrigger } from '@/lib/browseros/mountFinanceSidebarTrigger'
import { registerExpertEvidenceOverlay } from '@/lib/browseros/registerExpertEvidenceOverlay'
import { registerLocalPageCapture } from '@/lib/page-context/content'

export default defineContentScript({
  matches: ['*://*/*'],
  runAt: 'document_idle',
  main(ctx) {
    ctx.onInvalidated(registerLocalPageCapture())
    mountFinanceSidebarTrigger()
    const overlay = registerExpertEvidenceOverlay()
    ctx.onInvalidated(overlay.dispose)
    ctx.addEventListener(window, 'pagehide', overlay.close)
  },
})
