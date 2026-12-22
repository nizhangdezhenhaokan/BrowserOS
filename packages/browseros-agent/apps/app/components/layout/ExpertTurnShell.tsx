import {
  createExpertTurn,
  ExpertComposerShell,
  type ExpertTaskProgressSource,
  ExpertTurnPanel,
} from '@browseros/harness-client-ui/expert-turn'
import type { SlotRegistry } from '@browseros/harness-client-ui/slots'
import { createContext, type ReactNode, useState } from 'react'
import {
  expertComposerActions,
  watchExpertTask,
} from '@/lib/browseros/harness-expert-turn'

import { expertResultBindings } from '@/screens/sidepanel/index/ExpertResultContribution'

export const ExpertProgressContext =
  createContext<ExpertTaskProgressSource | null>(null)

/** 输入只挂在当前概览。审批、停止及原回执独立于目录 Slot 与所选标签的生命周期。 */
export function ExpertTurnShell({
  registry,
  onConflict,
  children,
  progress,
}: {
  registry: SlotRegistry
  onConflict: (error: unknown) => void
  children: ReactNode
  progress: ReactNode
}) {
  const [source] = useState(() => createExpertTurn(watchExpertTask))
  return (
    <>
      <ExpertComposerShell value={expertComposerActions}>
        {children}
      </ExpertComposerShell>
      <ExpertTurnPanel
        source={source}
        renderers={{ registry, bindings: expertResultBindings, onConflict }}
      />
      <ExpertProgressContext.Provider value={source.progress}>
        {progress}
      </ExpertProgressContext.Provider>
    </>
  )
}
