import type { DiagnosticsReadResult } from '@browseros/harness-protocol/app/diagnostics'
import {
  type ContextReadResult,
  type InspectionAccess,
  type InspectionTarget,
  InspectionTargetSchema,
} from '@browseros/harness-protocol/app/inspection'
import {
  type ArtifactRef,
  ArtifactRefSchema,
} from '@browseros/harness-protocol/artifacts/reference'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'

type Kind = ArtifactRef['kind']
export interface InspectionReader {
  readonly connected: AbortSignal
  access(
    target: InspectionTarget,
    signal: AbortSignal,
  ): Promise<InspectionAccess>
  diagnostics(
    target: InspectionTarget,
    signal: AbortSignal,
  ): Promise<DiagnosticsReadResult>
  context(
    target: InspectionTarget,
    signal: AbortSignal,
  ): Promise<ContextReadResult>
  create(
    target: InspectionTarget,
    kind: Kind,
    signal: AbortSignal,
  ): Promise<ArtifactRef>
  release(target: InspectionTarget, ref: ArtifactRef): void
  download(
    target: InspectionTarget,
    artifact: ArtifactRef,
    signal: AbortSignal,
    progress: (n: number) => void,
  ): Promise<void>
}
type Transfer =
  | { phase: 'creating'; kind: Kind }
  | { phase: 'issued' | 'saving'; ref: ArtifactRef; received: number }
  | {
      phase: 'expired' | 'unconfirmed' | 'saved' | 'aborted' | 'failed' | 'full'
    }
type View = {
  state: 'closed' | 'loading' | 'ready' | 'offline' | 'unavailable'
  grant?: InspectionAccess
  context?: ContextReadResult
  diagnostics?: DiagnosticsReadResult
  transfer?: Transfer
  message?: string
}
function reason(error: unknown): string | undefined {
  return (error as { data?: { code?: string } } | undefined)?.data?.code
}
function describe(error: unknown) {
  switch (reason(error)) {
    case 'CAPABILITY_UNSUPPORTED':
      return '当前 Host 未启用诊断服务。'
    case 'PERMISSION_DENIED':
      return '没有此项查看权限。'
    case 'STALE_RESOURCE':
      return '原会话或执行证据不可核验。'
    default:
      return '未能核对诊断，请稍后刷新。'
  }
}

/** 显式展开后才读。一个原目标只有一个在途操作，不在刷新、重挂或换票时重放副作用。 */
export function createDiagnostics(
  reader: InspectionReader,
  raw: InspectionTarget,
) {
  const target = InspectionTargetSchema.parse(raw)
  const notifier = new Notifier(() => {})
  let view: View = { state: 'closed' }
  let active: AbortController | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  const publish = (next: View) => {
    view = next
    notifier.markDirty()
  }
  function stop() {
    clearTimeout(expiry)
    expiry = undefined
    const prior = active
    active = undefined
    prior?.abort()
  }
  function offline() {
    stop()
    publish({ state: 'offline' })
  }
  function abandon() {
    const { transfer: current } = view
    if (
      (current?.phase === 'issued' || current?.phase === 'saving') &&
      !reader.connected.aborted
    )
      reader.release(target, current.ref)
  }
  function close() {
    abandon()
    reader.connected.removeEventListener('abort', offline)
    stop()
    publish({ state: 'closed' })
  }
  function start() {
    stop()
    if (reader.connected.aborted) {
      offline()
      return
    }
    const current = new AbortController()
    active = current
    return current.signal
  }
  function fail(error: unknown) {
    stop()
    publish({ state: 'unavailable', message: describe(error) })
  }
  async function load() {
    if (
      view.state === 'loading' ||
      view.transfer?.phase === 'creating' ||
      view.transfer?.phase === 'saving'
    )
      return
    const signal = start()
    if (!signal) return
    reader.connected.addEventListener('abort', offline, { once: true })
    publish({ state: 'loading' })
    try {
      const grant = await reader.access(target, signal)
      if (signal.aborted) return
      // 保留同连接的在途容量，逐项取权，不并发抢占控制名额。
      const diagnostics = grant.diagnostics
        ? await reader.diagnostics(target, signal)
        : undefined
      if (signal.aborted) return
      const context = grant.context
        ? await reader.context(target, signal)
        : undefined
      if (signal.aborted) return
      publish({
        state: 'ready',
        grant,
        ...(diagnostics && { diagnostics }),
        ...(context && { context }),
      })
    } catch (error) {
      if (!signal.aborted) fail(error)
    }
  }
  function transfer(next: Transfer) {
    publish({ ...view, transfer: next })
  }
  function expire() {
    stop()
    transfer({ phase: 'expired' })
  }
  function schedule(ref: ArtifactRef) {
    const remaining = ref.expiresAt - Date.now()
    if (remaining <= 0) {
      expire()
      return
    }
    expiry = setTimeout(expire, Math.min(remaining, 300000))
  }
  function lost(error: unknown, phase: 'unconfirmed' | 'failed') {
    abandon()
    const code = reason(error)
    if (code === 'PERMISSION_DENIED' || code === 'STALE_RESOURCE') {
      fail(error)
      return
    }
    stop()
    transfer({ phase: code === 'RESOURCE_EXHAUSTED' ? 'full' : phase })
  }
  return {
    getSnapshot: () => view,
    subscribe: (fn: () => void) => notifier.subscribe(fn),
    toggle() {
      if (view.state === 'closed') return load()
      close()
    },
    close,
    refresh() {
      if (view.state !== 'closed' && view.transfer?.phase !== 'issued')
        return load()
    },
    async create(kind: Kind) {
      const { grant, transfer: prior } = view
      if (
        !grant?.download ||
        prior?.phase === 'creating' ||
        prior?.phase === 'saving' ||
        prior?.phase === 'issued' ||
        !(kind === 'thread-rollout'
          ? grant.rolloutExport
          : grant.diagnosticsExport)
      )
        return
      const signal = start()
      if (!signal) return
      transfer({ phase: 'creating', kind })
      try {
        const ref = ArtifactRefSchema.parse(
          await reader.create(target, kind, signal),
        )
        if (signal.aborted && !reader.connected.aborted)
          reader.release(target, ref)
        if (signal.aborted) return
        if (ref.kind !== kind) throw Error('导出用途不匹配')
        transfer({ phase: 'issued', ref, received: 0 })
        schedule(ref)
      } catch (error) {
        if (!signal.aborted) lost(error, 'unconfirmed')
      }
    },
    async download() {
      if (view.transfer?.phase !== 'issued' || !view.grant?.download) return
      const { ref } = view.transfer
      const signal = start()
      if (!signal) return
      transfer({ phase: 'saving', ref, received: 0 })
      schedule(ref)
      if (signal.aborted) return
      try {
        await reader.download(target, ref, signal, (n) => {
          if (!signal.aborted) transfer({ phase: 'saving', ref, received: n })
        })
        if (signal.aborted) return
        stop()
        transfer({ phase: 'saved' })
      } catch (error) {
        if (!signal.aborted) lost(error, 'failed')
      }
    },
    abort() {
      if (
        view.transfer?.phase !== 'saving' &&
        view.transfer?.phase !== 'issued'
      )
        return
      abandon()
      stop()
      transfer({ phase: 'aborted' })
    },
  }
}
export type DiagnosticsSource = ReturnType<typeof createDiagnostics>
