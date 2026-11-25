import {
  type BrowserOperation,
  type BrowserOperationDetails,
  recordedFileName,
} from '@browseros/shared/schemas/recorded-replay'
import { targetOperationDetails } from './operation-details'

export type PageOperation = Omit<BrowserOperation, 'tab' | 'url'>
type Listen = <K extends keyof WindowEventMap>(
  type: K,
  listener: (event: WindowEventMap[K]) => void,
) => void

export function registerPageOperations(
  listen: Listen,
  targetFor: (event: Event) => Element | undefined,
  selectorFor: (element: Element) => string,
  record: (operation: PageOperation) => void,
  currentSession: () => string | null,
  onCleanup: (cleanup: () => void) => void,
) {
  function report(
    operation: PageOperation['operation'],
    target?: Element,
    details?: BrowserOperationDetails,
  ) {
    if (!currentSession()) return
    record({
      operation,
      ...(target && { selector: selectorFor(target) }),
      details: { ...(target && targetOperationDetails(target)), ...details },
    })
  }
  const fileNames = (files: FileList) =>
    Array.from(files)
      .slice(0, 10)
      .map(({ name }) => recordedFileName(name))
      .filter((name): name is string => Boolean(name))

  listen('dblclick', (event) => {
    if (event.isTrusted) report('double_click', targetFor(event))
  })
  listen('contextmenu', (event) => {
    if (event.isTrusted) report('right_click', targetFor(event))
  })
  for (const operation of ['copy', 'cut', 'paste'] as const) {
    listen(operation, (event) => {
      if (event.isTrusted) report(operation, targetFor(event))
    })
  }
  listen('change', (event) => {
    const target = targetFor(event)
    if (!event.isTrusted || !(target instanceof HTMLInputElement)) return
    if (target.type === 'checkbox')
      report(target.checked ? 'check' : 'uncheck', target)
    if (target.type === 'file' && target.files?.length)
      report('upload_file', target, { files: fileNames(target.files) })
  })

  let hoverTimer: number | undefined
  let hovering: Element | undefined
  const hoverable =
    'a,button,input,select,textarea,summary,[role],[tabindex],[title]'
  listen('pointerover', (event) => {
    const session = currentSession()
    if (!session || !event.isTrusted || event.pointerType !== 'mouse') return
    const target = targetFor(event)?.closest(hoverable)
    if (target === hovering) return
    window.clearTimeout(hoverTimer)
    hovering = target ?? undefined
    if (target) {
      hoverTimer = window.setTimeout(() => {
        if (session === currentSession()) report('hover', target)
      }, 450)
    }
  })
  listen('pointerout', (event) => {
    if (
      hovering &&
      (!(event.relatedTarget instanceof Node) ||
        !hovering.contains(event.relatedTarget))
    ) {
      window.clearTimeout(hoverTimer)
      hovering = undefined
    }
  })
  onCleanup(() => window.clearTimeout(hoverTimer))

  let lastScroll:
    | { target: EventTarget | null; time: number; session: string }
    | undefined
  listen('scroll', (event) => {
    const session = currentSession()
    if (!session || !event.isTrusted) return
    const time = performance.now()
    const same =
      lastScroll?.session === session && lastScroll.target === event.target
    const newGesture = !same || time - (lastScroll?.time ?? 0) > 250
    lastScroll = { target: event.target, time, session }
    if (newGesture) {
      const target = targetFor(event)
      const scroll = target
        ? { x: target.scrollLeft, y: target.scrollTop }
        : { x: window.scrollX, y: window.scrollY }
      report('scroll', target ?? document.documentElement, { scroll })
    }
  })

  let dragging: { source: Element; session: string } | undefined
  let pressed:
    | {
        source: Element
        pointerId: number
        x: number
        y: number
        session: string
      }
    | undefined
  listen('pointerdown', (event) => {
    const session = currentSession()
    const source = targetFor(event)
    if (
      event.isTrusted &&
      session &&
      source &&
      event.button === 0 &&
      event.pointerType !== 'touch'
    ) {
      pressed = {
        source,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        session,
      }
    }
  })
  listen('pointercancel', () => {
    pressed = undefined
  })
  listen('dragstart', (event) => {
    const session = currentSession()
    const source = targetFor(event)
    pressed = undefined
    if (event.isTrusted && session && source) dragging = { source, session }
  })
  listen('drop', (event) => {
    const target = targetFor(event)
    if (event.isTrusted && dragging && dragging.session === currentSession()) {
      record({
        operation: 'drag_and_drop',
        selector: selectorFor(dragging.source),
        ...(target && { destination: selectorFor(target) }),
        details: {
          label: targetOperationDetails(dragging.source)?.label,
          destinationLabel: target && targetOperationDetails(target)?.label,
        },
      })
    } else if (event.isTrusted && event.dataTransfer?.files.length) {
      const session = currentSession()
      const files = fileNames(event.dataTransfer.files)
      queueMicrotask(() => {
        if (session && session === currentSession() && event.defaultPrevented) {
          report('upload_file', target, { files })
        }
      })
    }
    dragging = undefined
  })
  listen('dragend', () => {
    dragging = undefined
  })
  listen('pointerup', (event) => {
    const start = pressed
    pressed = undefined
    if (
      !event.isTrusted ||
      !start ||
      start.pointerId !== event.pointerId ||
      start.session !== currentSession() ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) < 12
    )
      return
    const target = document.elementFromPoint(event.clientX, event.clientY)
    const source = start.source
    if (
      !target ||
      source === target ||
      document.getSelection()?.isCollapsed === false ||
      source.closest('input,textarea,[contenteditable=true]')
    )
      return
    record({
      operation: 'drag_and_drop',
      selector: selectorFor(source),
      destination: selectorFor(target),
      details: {
        label: targetOperationDetails(source)?.label,
        destinationLabel: targetOperationDetails(target)?.label,
      },
    })
  })

  let selectionSignature:
    | {
        target: Node
        start: number
        end: number
        tail?: Node | null
        session: string
      }
    | undefined
  function selectionChanged(
    target: Node,
    start: number,
    end: number,
    tail?: Node | null,
  ) {
    const session = currentSession()
    if (!session || (target === tail && start === end)) {
      selectionSignature = undefined
      return
    }
    const previous = selectionSignature
    if (
      previous?.session === session &&
      previous.target === target &&
      previous.tail === tail &&
      previous.start === start &&
      previous.end === end
    )
      return
    selectionSignature = { target, start, end, tail, session }
    report(
      'select_text',
      target instanceof Element ? target : (target.parentElement ?? undefined),
      { selection: { start, end } },
    )
  }
  let selectionTimer: number | undefined
  listen('selectionchange', (event) => {
    const session = currentSession()
    if (!session || !event.isTrusted) return
    window.clearTimeout(selectionTimer)
    selectionTimer = window.setTimeout(() => {
      if (session !== currentSession()) return
      const target = event.target
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      ) {
        const { selectionStart, selectionEnd } = target
        if (selectionStart != null && selectionEnd != null) {
          selectionChanged(target, selectionStart, selectionEnd, target)
        }
      } else {
        const selection = document.getSelection()
        if (selection?.anchorNode && !selection.isCollapsed) {
          selectionChanged(
            selection.anchorNode,
            selection.anchorOffset,
            selection.focusOffset,
            selection.focusNode,
          )
        } else selectionSignature = undefined
      }
    }, 200)
  })
  onCleanup(() => window.clearTimeout(selectionTimer))
}

export function operationKey(
  event: KeyboardEvent,
  target: Element,
): string | undefined {
  const { key, ctrlKey, altKey, metaKey, shiftKey } = event
  if (
    event.repeat ||
    event.getModifierState('AltGraph') ||
    ['Shift', 'Meta', 'Alt', 'Control', 'Dead', 'Unidentified'].includes(key)
  )
    return
  if (
    key.length === 1 &&
    !(ctrlKey || altKey || metaKey) &&
    target.closest(
      'input,textarea,[contenteditable]:not([contenteditable=false])',
    )
  )
    return
  return [
    ctrlKey && 'Ctrl',
    altKey && 'Alt',
    metaKey && 'Meta',
    shiftKey && 'Shift',
    key === ' ' ? 'Space' : key,
  ]
    .filter(Boolean)
    .join('+')
}
