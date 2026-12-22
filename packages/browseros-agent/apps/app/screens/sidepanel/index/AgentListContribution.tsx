import { AgentListPanel } from '@browseros/harness-client-ui/agent-list'
import type { SlotRegistrar } from '@browseros/harness-client-ui/slots'
import { useContext, useEffect, useState } from 'react'
import { AgentShortcuts } from '@/components/layout/AgentShortcuts'
import {
  harnessAgentDiscovery,
  watchHarnessAgentList,
} from '@/lib/browseros/harness-agent-list-watch'
import { isRegularHarnessWindow } from '@/lib/browseros/harness-sidebar-progress'

function AgentList() {
  const shortcuts = useContext(AgentShortcuts)
  const [viewKey, setViewKey] = useState(0)
  useEffect(() => {
    let generation = 0
    function hide() {
      generation++
      setViewKey(0)
    }
    function sync() {
      if (document.hidden) return hide()
      const current = ++generation
      void isRegularHarnessWindow().then((regular) => {
        // pagehide 与 pageshow 可能合并渲染，恢复时也必须重建原视图。
        if (generation === current)
          setViewKey((key) => (regular ? key || current : 0))
      })
    }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', sync)
    sync()
    return () => {
      generation++
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', sync)
    }
  }, [])
  if (!viewKey) return null
  return (
    <AgentListPanel
      key={viewKey}
      read={watchHarnessAgentList}
      actions={harnessAgentDiscovery}
      onOpen={(id) => shortcuts?.get(id)?.() ?? false}
    />
  )
}

export function registerAgentList(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  if (
    globalThis.chrome?.extension?.inIncognitoContext ||
    typeof globalThis.chrome?.browserOS?.getHarnessConnection !== 'function'
  )
    return
  slots.inject(
    {
      name: 'sidebar.agent-list',
      id: 'browseros.agent-list',
      component: AgentList,
    },
    onConflict,
  )
}
