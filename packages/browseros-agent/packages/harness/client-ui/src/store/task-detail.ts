import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type {
  ReadTaskResult,
  TaskDetailUpdate,
  WatchTaskDetail,
} from './task-progress'

type View<T> = { state: 'closed' | 'loading' } | TaskDetailUpdate<T>

/** 仅展开时观察。连接中断不撤销 Shell，终态及旧 Host 保留单次刷新。 */
export function createTaskDetail<T>(
  read: ReadTaskResult<T> | null,
  watch?: WatchTaskDetail<T>,
) {
  const notifier = new Notifier(() => {})
  let view: View<T> = { state: 'closed' }
  let active: AbortController | undefined
  let follow: ReturnType<WatchTaskDetail<T>> | undefined
  let subscribers = 0

  function publish(next: View<T>) {
    view = next
    notifier.markDirty()
  }

  function release() {
    active?.abort()
    active = undefined
    follow = undefined
  }

  function close() {
    release()
    publish({ state: 'closed' })
  }

  async function load(manual?: 'manual' | 'ended') {
    if (!subscribers || active) return
    const request = new AbortController()
    active = request
    publish({ state: 'loading' })
    function update(next: TaskDetailUpdate<T>) {
      if (request.signal.aborted) return
      if (
        next.state === 'unavailable' ||
        (next.state === 'ready' && next.mode !== 'watching')
      )
        release()
      publish(next)
    }
    try {
      if (!manual && watch) {
        const handle = watch(request.signal, update)
        if (!request.signal.aborted) follow = handle
        return
      }
      if (!read) return update({ state: 'unavailable' })
      update({
        state: 'ready',
        detail: await read(request.signal),
        mode: manual ?? 'ended',
      })
    } catch {
      update({ state: 'unavailable' })
    }
  }

  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(() => listener())
      subscribers++
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        unsubscribe()
        if (--subscribers === 0) close()
      }
    },
    toggle() {
      if (view.state === 'closed') void load()
      else close()
    },
    refresh() {
      if (view.state === 'unavailable') void load()
      else if (view.state === 'ready') {
        if (view.mode !== 'watching') return void load(view.mode)
        if (!follow) return
        publish({ state: 'loading' })
        follow.refresh()
      }
    },
  }
}
