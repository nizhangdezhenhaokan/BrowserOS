/** 仅在模态窗口的首尾接管 Tab。每次从当前 DOM 读取，避免保留卸载或撤权的控件。 */
export function cycleDialogFocus(dialog: HTMLElement, event: KeyboardEvent) {
  if (
    event.key !== 'Tab' ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229
  )
    return
  const doc = dialog.ownerDocument
  const current = doc.activeElement
  // Portals 中的确认框管理自己的焦点，不能让外层历史接管。
  const activeDialog = current?.closest('[role="dialog"],[role="alertdialog"]')
  if (activeDialog && activeDialog !== dialog) return
  const controls = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'a[href],button,input,textarea,select,summary,[tabindex],[contenteditable="true"]',
    ),
  ).filter(
    (control) =>
      control.tabIndex >= 0 &&
      !control.matches(':disabled') &&
      !control.closest('[hidden],[inert]') &&
      control.checkVisibility?.({ visibilityProperty: true }) !== false,
  )
  const first = controls.at(0)
  const last = controls.at(-1)
  if (!first || !last) return
  if (
    current === (event.shiftKey ? first : last) ||
    !dialog.contains(current)
  ) {
    event.preventDefault()
    const next = event.shiftKey ? last : first
    next.focus()
  }
}
