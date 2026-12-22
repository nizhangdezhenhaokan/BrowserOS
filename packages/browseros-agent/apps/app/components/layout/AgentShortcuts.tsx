import type { BuiltinAgent } from '@browseros/harness-protocol/app/agent'
import { createContext, useContext, useLayoutEffect, useRef } from 'react'

export type AgentShortcutMap = Map<BuiltinAgent, () => boolean>

/** 每个 Shell 只向目录提供已挂载的内置表单入口。没有授权、发送或审批接口。 */
export const AgentShortcuts = createContext<AgentShortcutMap | null>(null)

export function useAgentShortcut(
  id: BuiltinAgent,
  allowed: boolean,
  show: () => void,
) {
  const shortcuts = useContext(AgentShortcuts)
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!shortcuts || !allowed) return
    function open() {
      const button = bar.current?.querySelector('button')
      if (document.hidden || !button?.isConnected) return false
      show()
      button.focus()
      return true
    }
    shortcuts.set(id, open)
    return () => {
      if (shortcuts.get(id) === open) shortcuts.delete(id)
    }
  }, [shortcuts, id, allowed, show])
  return bar
}
