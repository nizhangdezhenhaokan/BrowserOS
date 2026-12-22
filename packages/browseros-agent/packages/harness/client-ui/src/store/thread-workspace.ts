import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { ReadTaskResult } from './task-progress'
import type { WorkspacePreview } from './workspace-task-progress'

/** 只提供这一行已核验的预览；正文及授予监听属于展开的预览组件。 */
export function createThreadWorkspace(
  owner: AbortSignal,
  read: ReadTaskResult<WorkspacePreview>,
) {
  const notifier = new Notifier(() => {})
  let ready = false
  function allow(next: boolean) {
    if (ready === next) return
    ready = next
    notifier.markDirty()
  }
  owner.addEventListener('abort', () => allow(false), { once: true })
  return {
    allow,
    source: {
      subscribe: (listener: () => void) => notifier.subscribe(listener),
      getSnapshot: () => ready && !owner.aborted,
      async read(signal: AbortSignal) {
        if (!ready || owner.aborted) throw new Error('工作区原任务未核实')
        const result = await read(signal)
        if (!ready || owner.aborted || result.invalidated.aborted)
          throw new Error('原工作区授权已失效')
        return result
      },
    },
  }
}
export type ThreadWorkspace = ReturnType<typeof createThreadWorkspace>['source']
