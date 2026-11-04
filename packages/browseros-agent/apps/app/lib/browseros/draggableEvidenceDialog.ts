/** Move with the title bar, keeping the close button and text selection independent. */
export function draggableEvidenceDialog(
  dialog: HTMLDialogElement,
  handle: HTMLElement,
) {
  const margin = 12
  let drag:
    | { pointerId: number; x: number; y: number; left: number; top: number }
    | undefined
  const move = (left: number, top: number) => {
    const bounds = dialog.getBoundingClientRect()
    const x = Math.max(
      margin,
      Math.min(left, window.innerWidth - bounds.width - margin),
    )
    const y = Math.max(
      margin,
      Math.min(top, window.innerHeight - bounds.height - margin),
    )
    dialog.style.inset = `${y}px auto auto ${x}px`
  }
  const stop = () => {
    const current = drag
    drag = undefined
    handle.removeAttribute('data-dragging')
    if (current && handle.hasPointerCapture(current.pointerId))
      handle.releasePointerCapture(current.pointerId)
  }
  const start = (event: PointerEvent) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      (event.target instanceof Element && event.target.closest('button'))
    )
      return
    event.preventDefault()
    const bounds = dialog.getBoundingClientRect()
    drag = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: bounds.left,
      top: bounds.top,
    }
    handle.setPointerCapture(event.pointerId)
    handle.setAttribute('data-dragging', '')
    handle.focus({ preventScroll: true })
  }
  const update = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    event.preventDefault()
    move(drag.left + event.clientX - drag.x, drag.top + event.clientY - drag.y)
  }
  const finish = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) stop()
  }
  const constrain = () => {
    stop()
    const bounds = dialog.getBoundingClientRect()
    move(bounds.left, bounds.top)
  }
  const keydown = (event: KeyboardEvent) => {
    if (event.target !== handle) return
    const delta = {
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
      ArrowUp: [0, -10],
      ArrowDown: [0, 10],
    }[event.key]
    if (!delta) return
    event.preventDefault()
    const bounds = dialog.getBoundingClientRect()
    move(bounds.left + delta[0], bounds.top + delta[1])
  }
  handle.addEventListener('pointerdown', start)
  handle.addEventListener('pointermove', update)
  handle.addEventListener('pointerup', finish)
  handle.addEventListener('pointercancel', finish)
  handle.addEventListener('lostpointercapture', finish)
  handle.addEventListener('keydown', keydown)
  window.addEventListener('resize', constrain)
  constrain()
  return () => {
    stop()
    handle.removeEventListener('pointerdown', start)
    handle.removeEventListener('pointermove', update)
    handle.removeEventListener('pointerup', finish)
    handle.removeEventListener('pointercancel', finish)
    handle.removeEventListener('lostpointercapture', finish)
    handle.removeEventListener('keydown', keydown)
    window.removeEventListener('resize', constrain)
  }
}
