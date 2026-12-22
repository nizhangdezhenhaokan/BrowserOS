import { ExpertTaskProgress } from '@browseros/harness-client-ui/expert-turn'
import type { SlotRegistrar } from '@browseros/harness-client-ui/slots'
import { useContext } from 'react'
import { ExpertProgressContext } from '@/components/layout/ExpertTurnShell'

function ExpertProgress() {
  const source = useContext(ExpertProgressContext)
  return source && <ExpertTaskProgress source={source} />
}

export function registerExpertTaskProgress(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  slots.inject(
    {
      name: 'sidebar.task-progress',
      id: 'browseros.expert-task',
      component: ExpertProgress,
    },
    onConflict,
  )
}
