import { useEffect, useSyncExternalStore } from 'react'
import type { createTaskDetail } from '../store/task-detail'

export function useTaskDetail<T>(
  source: ReturnType<typeof createTaskDetail<T>>,
  expanded?: boolean,
) {
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  // 只恢复用户曾展开的意图。新连接、新挂载都必须重新取数。
  useEffect(() => {
    if (!expanded) return
    // StrictMode 会立即清理首轮挂载。等订阅稳定后恢复一次。
    let active = true
    queueMicrotask(() => {
      if (active && source.getSnapshot().state === 'closed') source.toggle()
    })
    return () => {
      active = false
    }
  }, [source, expanded])

  return view
}
