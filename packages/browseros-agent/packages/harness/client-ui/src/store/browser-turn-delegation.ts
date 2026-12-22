import type { BrowserDelegation } from './browser-turn-progress'
import { createTaskDetail } from './task-detail'

export const createBrowserTurnDelegation = createTaskDetail<BrowserDelegation>
