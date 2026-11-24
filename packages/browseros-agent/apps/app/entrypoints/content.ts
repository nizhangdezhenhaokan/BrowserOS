import { registerExpertEvidenceOverlay } from '@/lib/browseros/registerExpertEvidenceOverlay'

export default defineContentScript({
  matches: ['*://*/*'],
  runAt: 'document_idle',
  main(ctx) {
    const overlay = registerExpertEvidenceOverlay()
    ctx.onInvalidated(overlay.dispose)
    ctx.addEventListener(window, 'pagehide', overlay.close)
  },
})
