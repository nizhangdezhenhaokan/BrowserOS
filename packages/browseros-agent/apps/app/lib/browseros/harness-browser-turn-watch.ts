import type { WatchTaskDetail } from '@browseros/harness-client-ui/browser-progress'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import {
  type BrowserTurnClient,
  createHarnessBrowserTurnClient,
  shareBrowserObservation,
} from './harness-browser-turn'
import {
  unsupportedHarnessCapability,
  waitForHarnessReconnect,
} from './harness-subscription'

type Mode = 'watching' | 'manual' | 'ended'

function requestSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(10_000)])
}

/** 仅旧协议或明确缺少能力时回退。拒绝授权、错接纳及证据冲突不能绕过。 */
async function subscribe(
  client: BrowserTurnClient,
  initialization: InitializeResult,
  saved: BrowserTurnTarget,
  signal: AbortSignal,
): Promise<Mode> {
  if (!initialization.capabilities.transport.subscriptions) return 'manual'
  try {
    return (await client.watchDelegation(saved.receipt, requestSignal(signal)))
      .status
  } catch (error) {
    if (unsupportedHarnessCapability(error)) return 'manual'
    throw error
  }
}

type Generation<Client = BrowserTurnClient> = {
  client: Client
  signal: AbortSignal
  mode: Mode
  reconnect(): void
}
type Listener = {
  refresh(): void
  report(state: 'reconnecting' | 'unavailable'): void
}
type Read<T, Client = BrowserTurnClient> = (
  client: Client,
  signal: AbortSignal,
  floor: number,
) => Promise<T>

/** 同一代的根和详情各自串行补读。详情慢或收起时，审批、停止和根终态仍可推进。 */
export function createBrowserWatchReader<T, Client>(
  read: Read<T, Client>,
  minimum: () => number,
  terminal: ((value: T) => boolean) | undefined,
  update: Parameters<WatchTaskDetail<T>>[1],
  finish: () => void,
) {
  let pending: Generation<Client> | undefined
  let dirty = false

  async function readOnce(current: Generation<Client>, signal: AbortSignal) {
    const mode = current.mode
    const floor = minimum()
    let detail: T
    try {
      detail = await read(current.client, requestSignal(signal), floor)
    } catch (error) {
      if (signal.aborted) return
      // 取消回执可能先于旧查询到达，必须按新水位补读，不能回写旧控制。
      if (floor >= minimum()) throw error
      dirty = true
      return
    }
    if (signal.aborted) return
    // 读期间到达的结束提示需要新的签名回读。根读取自身可以推进水位。
    if (mode !== current.mode || (!terminal && floor < minimum())) {
      dirty = true
      return
    }
    if (terminal) {
      if (terminal(detail)) finish()
      else if (mode === 'ended') throw new Error('无法核对网页摘要终态')
    }
    update({ state: 'ready', detail, mode: current.mode })
  }

  return async (current: Generation<Client>, lifetime: AbortSignal) => {
    dirty = true
    if (pending === current) return
    pending = current
    const signal = AbortSignal.any([lifetime, current.signal])
    try {
      // 同一轮通知和连点只发起一次读取。等待 RPC 时的新提示仍合并为一次补查。
      await Promise.resolve()
      while (dirty && !signal.aborted) {
        dirty = false
        await readOnce(current, signal)
      }
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof DOMException && error.name === 'TimeoutError')
        current.reconnect()
      else update({ state: 'unavailable' })
    } finally {
      if (pending === current) pending = undefined
    }
  }
}

/** 每次点击查看绑定一个原接纳。沿用第十五片的取票与退避，订阅和断线恢复只做一次。 */
export function createBrowserTurnWatch(saved: BrowserTurnTarget) {
  const listeners = new Set<Listener>()
  const lifetime = new AbortController()
  let active: Generation | undefined
  let reconnecting = false
  let stopped: 'manual' | 'ended' | undefined

  function wake() {
    for (const listener of listeners) listener.refresh()
  }
  function finish() {
    if (!active || active.mode === 'ended') return
    stopped = active.mode = 'ended'
    wake()
  }

  async function generation() {
    const scope = new AbortController()
    const { signal } = scope
    const reconnect = () => scope.abort()
    let ended = false
    const client = createHarnessBrowserTurnClient((hint) => {
      if (signal.aborted || ended || active?.mode === 'ended') return
      if (hint.status === 'ended') ended = true
      if (ended) finish()
      else wake()
    })
    const { ready, release } = shareBrowserObservation(saved, client)
    let connected: AbortSignal | undefined
    function close() {
      lifetime.signal.removeEventListener('abort', reconnect)
      connected?.removeEventListener('abort', reconnect)
      active = undefined
      release()
    }
    lifetime.signal.addEventListener('abort', reconnect, { once: true })
    signal.addEventListener('abort', close, { once: true })
    try {
      const opened = await ready
      if (signal.aborted || !opened || opened.connected.aborted) return
      connected = opened.connected
      connected.addEventListener('abort', reconnect, { once: true })
      const result = await subscribe(client, opened.connection, saved, signal)
      if (signal.aborted) return
      const mode = ended ? 'ended' : result
      stopped = mode === 'watching' ? undefined : mode
      active = { client, signal, mode, reconnect }
      reconnecting = false
      // 先装好通知，再补查基线，覆盖握手及订阅期间的变化。
      const done = new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      wake()
      await done
    } catch (error) {
      if (
        !signal.aborted &&
        !(error instanceof DOMException && error.name === 'TimeoutError')
      )
        throw error
    } finally {
      scope.abort()
    }
  }

  async function observe() {
    for (let attempt = 0; !lifetime.signal.aborted; attempt++) {
      await generation()
      if (lifetime.signal.aborted) return
      if (attempt >= 3) break
      reconnecting = true
      for (const listener of listeners) listener.report('reconnecting')
      await waitForHarnessReconnect(attempt + 1, lifetime.signal)
    }
    if (!lifetime.signal.aborted) throw new Error('网页摘要连接已断开')
  }

  function watch<T>(
    read: Read<T>,
    minimum: () => number,
    terminal?: (value: T) => boolean,
  ): WatchTaskDetail<T> {
    return (signal, update) => {
      signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      const load = createBrowserWatchReader(
        read,
        minimum,
        terminal,
        (next) => {
          if (signal.aborted) return
          if (
            next.state === 'unavailable' ||
            (next.state === 'ready' && next.mode !== 'watching')
          )
            leave()
          update(next)
        },
        finish,
      )
      const listener: Listener = {
        refresh() {
          if (active && !signal.aborted && listeners.has(listener))
            void load(active, signal)
        },
        report(state) {
          if (state === 'unavailable') leave()
          if (!signal.aborted) update({ state })
        },
      }
      function leave() {
        signal.removeEventListener('abort', leave)
        listeners.delete(listener)
        if (!listeners.size) lifetime.abort()
      }
      signal.addEventListener('abort', leave, { once: true })
      listeners.add(listener)
      if (listeners.size === 1) {
        void observe().catch(() => {
          for (const item of listeners) item.report('unavailable')
        })
      } else if (reconnecting) listener.report('reconnecting')
      else listener.refresh()
      return { refresh: listener.refresh }
    }
  }
  return {
    watch,
    finish,
    get stopped() {
      return stopped
    },
  }
}
