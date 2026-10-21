import { PAGE_SHORTCUTS } from '@/lib/constants/shortcuts'

type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  | 'key'
  | 'code'
  | 'altKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'shiftKey'
  | 'isComposing'
  | 'keyCode'
  | 'defaultPrevented'
>

export function getPageShortcut(event: ShortcutKeyEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.key === 'Dead' ||
    event.key === 'Process'
  ) {
    return undefined
  }
  return PAGE_SHORTCUTS.find(
    (shortcut) =>
      (event.code === `Key${shortcut.key}` ||
        event.key.toUpperCase() === shortcut.key) &&
      event.altKey === shortcut.alt &&
      event.shiftKey === shortcut.shift &&
      (event.ctrlKey || event.metaKey) === shortcut.primary &&
      !(event.ctrlKey && event.metaKey),
  )?.action
}
