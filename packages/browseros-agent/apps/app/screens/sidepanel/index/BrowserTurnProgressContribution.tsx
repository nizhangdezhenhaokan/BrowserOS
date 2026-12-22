import { BrowserTurnProgress } from '@browseros/harness-client-ui/browser-progress'
import type { SlotRegistrar } from '@browseros/harness-client-ui/slots'
import { useContext } from 'react'
import { BrowserProgressContext } from '@/components/layout/BrowserTurnShell'

function BrowserProgress() {
  const progress = useContext(BrowserProgressContext)
  return progress && <BrowserTurnProgress progress={progress} />
}

export function registerBrowserTurnProgress(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  slots.inject(
    {
      name: 'sidebar.task-progress',
      id: 'browseros.browser-summary',
      component: BrowserProgress,
    },
    onConflict,
  )
}
