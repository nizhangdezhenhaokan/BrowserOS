import type {
  OutlineView,
  WatchOutline,
} from '@browseros/harness-client-ui/browser-progress'
import {
  BrowserTurnDelegationReadResultSchema,
  type BrowserTurnInterruptParams,
  BrowserTurnOutlineReadResultSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import { createBrowserWatchReader } from './harness-browser-turn-watch'
import type { ThreadDetailConnection } from './harness-thread-detail-watch'
import { watchThreadConnection } from './harness-thread-watch-connection'

type Client = ThreadDetailConnection['client']

/** 当前目录水位可以继续前移。子执行已结算，结果与本次读取的原子水位必须完全一致。 */
export async function readBrowserOutline(
  client: Client,
  target: BrowserTurnInterruptParams,
  signal: AbortSignal,
  minimum: number,
): Promise<OutlineView> {
  const evidence = BrowserTurnDelegationReadResultSchema.parse(
    await client.request('browser/turn/delegation/read', target, { signal }),
  )
  signal.throwIfAborted()
  const same = (v: BrowserTurnInterruptParams) =>
    v.threadId === target.threadId &&
    v.turnId === target.turnId &&
    v.acceptedSeq === target.acceptedSeq
  if (!same(evidence) || !evidence.purpose || evidence.throughSeq < minimum)
    throw new Error('原提纲接纳不匹配')
  const { outline } = BrowserTurnOutlineReadResultSchema.parse(
    await client.request('browser/turn/outline/read', target, { signal }),
  )
  signal.throwIfAborted()
  if (!outline) return null
  const record = evidence.delegation
  if (
    !same(outline) ||
    outline.throughSeq < evidence.throughSeq ||
    record?.approval !== 'approve_once' ||
    record.status !== 'succeeded' ||
    !record.child?.settled ||
    record.child.status !== 'completed' ||
    record.child.axStatus !== 'succeeded' ||
    record.child.throughSeq !== outline.childThroughSeq ||
    outline.settledSeq >= evidence.throughSeq
  )
    throw new Error('提纲结算证据不匹配')
  return { text: outline.text, truncated: outline.truncated }
}

/** 正文只在结果授权观察仍有效时交付。历史借第二个名额，进度入口复用已结束的根观察释放的连接。 */
export function watchBrowserOutline(
  saved: BrowserTurnTarget,
  minimum: () => number,
  borrow?: { connection: ThreadDetailConnection; lifetime: AbortSignal },
): WatchOutline {
  const { threadId, turnId, acceptedSeq } = saved.receipt
  const target = { threadId, turnId, acceptedSeq }
  return (lifetime, update) => {
    const stop = new AbortController()
    const active = AbortSignal.any([lifetime, stop.signal])
    let refresh = () => {}
    const unavailable = () => {
      if (active.aborted) return
      stop.abort()
      update({ state: 'unavailable' })
    }
    const load = createBrowserWatchReader<OutlineView, Client>(
      (client, signal, floor) =>
        readBrowserOutline(client, target, signal, floor),
      minimum,
      undefined,
      (next) => {
        if (next.state === 'unavailable') unavailable()
        else if (!active.aborted) update(next)
      },
      () => {},
    )
    function observe(
      { client, slot }: ThreadDetailConnection,
      connected: AbortSignal,
    ) {
      const signal = AbortSignal.any([active, connected])
      const current = {
        client,
        signal,
        reconnect: slot.reconnect,
        mode: 'watching' as const,
      }
      void slot
        .run(signal, {
          open: (deadline) =>
            client.request(
              'browser/turn/delegation/watch',
              { ...target, releasable: true, observeResult: true },
              { signal: deadline },
            ),
          release: (watchId, deadline) =>
            client.request(
              'browser/turn/delegation/unwatch',
              { ...target, watchId },
              { signal: deadline },
            ),
          ready(receipt) {
            if (receipt?.status !== 'watching' || !receipt.watchId)
              return unavailable()
            refresh = () => {
              if (!signal.aborted) void load(current, signal)
            }
            refresh()
          },
          changed(message, id) {
            if (
              message.method !== 'browser/turn/delegation/changed' ||
              message.params.watchId !== id
            )
              return
            if (message.params.status === 'ended') unavailable()
            else refresh()
          },
        })
        .catch(() => {
          if (!signal.aborted) unavailable()
        })
    }
    if (borrow) {
      if (borrow.lifetime.aborted) unavailable()
      else {
        borrow.lifetime.addEventListener('abort', unavailable, {
          once: true,
          signal: active,
        })
        observe(borrow.connection, borrow.lifetime)
      }
    } else
      void watchThreadConnection(saved, active, {
        method: 'detail',
        ready(client, _watching, connected, _scope, slot) {
          if (!slot) return unavailable()
          observe({ client, slot }, connected)
        },
        reconnecting() {
          if (!active.aborted) update({ state: 'reconnecting' })
        },
        unavailable,
      }).catch(unavailable)
    return { refresh: () => refresh() }
  }
}
