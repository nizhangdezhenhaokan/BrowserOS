import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { NativeServices } from '@/screens/mcp-settings/NativeServices'
import './workspace-socket.probe'

const container = document.createElement('div')
container.id = 'harness-sidebar-progress-probe'
document.body.prepend(container)
const root = createRoot(container)
root.render(
  <StrictMode>
    <NativeServices />
  </StrictMode>,
)
Object.assign(globalThis, { unmountHarnessProgress: () => root.unmount() })
