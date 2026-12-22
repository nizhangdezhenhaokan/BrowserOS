import { createRoot } from 'react-dom/client'
import '../../tests/acceptance/workspace-socket.probe'
import { HarnessWorkspaceReadCard } from './HarnessWorkspaceReadCard'

// 新标签页挂载正式卡片，独立于原标签页中的任务数据。
const container = document.createElement('div')
container.id = 'harness-workspace-card-probe'
document.body.append(container)
createRoot(container).render(<HarnessWorkspaceReadCard />)
