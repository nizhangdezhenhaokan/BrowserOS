import type { ReplayMarkerKind } from '@/lib/messaging/runtime/runtimeMessages'

export const replayMarkerKeys = {
  detail: 'F1',
  list: 'F2',
} as const satisfies Record<ReplayMarkerKind, string>

export function replayMarkerShortcut(
  event: KeyboardEvent,
): ReplayMarkerKind | undefined {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.metaKey ||
    event.isComposing
  )
    return
  if (event.code === replayMarkerKeys.detail) return 'detail'
  if (event.code === replayMarkerKeys.list) return 'list'
}
