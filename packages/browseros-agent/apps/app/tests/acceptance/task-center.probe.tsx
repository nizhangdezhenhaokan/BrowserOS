import { TaskCenter } from '@browseros/harness-client-ui/background'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createHarnessTaskCenter } from '@/lib/browseros/harness-workflow'
import './workspace-socket.probe'

const container = document.createElement('div')
container.id = 'harness-sidebar-progress-probe'
document.body.prepend(container)
let current: ReturnType<typeof createRoot> | undefined
function mountTasks() {
  if (current) return
  current = createRoot(container)
  current.render(
    <StrictMode>
      <TaskCenter watch={createHarnessTaskCenter()} />
    </StrictMode>,
  )
}
Object.assign(globalThis, {
  mountTasks,
  unmountHarnessProgress: () => {
    current?.unmount()
    current = undefined
  },
})
mountTasks()
