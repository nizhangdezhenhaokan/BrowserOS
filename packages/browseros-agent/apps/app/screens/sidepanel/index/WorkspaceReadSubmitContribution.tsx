import type { SlotRegistrar } from '@browseros/harness-client-ui/slots'
import {
  type WorkspaceReadForm,
  WorkspaceReadSubmitPanel,
} from '@browseros/harness-client-ui/workspace-progress'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAgentShortcut } from '@/components/layout/AgentShortcuts'
import { isRegularHarnessWindow } from '@/lib/browseros/harness-sidebar-progress'
import {
  openSidebarWorkspaceRead,
  type PreparedWorkspaceTask,
  type WorkspaceSubmissionReceipt,
} from '@/lib/browseros/harness-workspace-submit'
import { hasHarnessWorkspacePicker } from '@/lib/browseros/harness-workspace-task'

function WorkspaceReadSubmit() {
  const [allowed, setAllowed] = useState(false)
  const [form, setForm] = useState<WorkspaceReadForm>()
  const [receipt, setReceipt] = useState<WorkspaceSubmissionReceipt>()
  const release = useRef<(() => void) | undefined>(undefined)
  const local = useRef<PreparedWorkspaceTask | undefined>(undefined)

  const close = useCallback(() => {
    release.current?.()
    release.current = undefined
    setForm(undefined)
  }, [])

  useEffect(() => {
    let disposed = false
    void isRegularHarnessWindow().then((regular) => {
      if (!disposed) setAllowed(regular)
    })
    function hide() {
      close()
      setReceipt(undefined)
    }
    function onVisibility() {
      if (document.hidden) hide()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', hide)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', hide)
      release.current?.()
      release.current = undefined
    }
  }, [close])

  function show() {
    if (release.current || document.hidden) return
    setReceipt(undefined)
    release.current = openSidebarWorkspaceRead(
      setForm,
      (accepted) => {
        setReceipt(accepted)
        close()
      },
      local,
    )
  }
  const toggleRef = useAgentShortcut('native-workspace-read', allowed, show)
  if (!allowed) return null
  return (
    <WorkspaceReadSubmitPanel
      toggleRef={toggleRef}
      form={form}
      receipt={receipt}
      onToggle={() => (release.current ? close() : show())}
    />
  )
}

export function registerWorkspaceReadSubmit(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  if (
    !hasHarnessWorkspacePicker() ||
    globalThis.chrome?.extension?.inIncognitoContext
  )
    return
  slots.inject(
    {
      name: 'sidebar.footer',
      id: 'browseros.workspace-submit',
      component: WorkspaceReadSubmit,
    },
    onConflict,
  )
}
