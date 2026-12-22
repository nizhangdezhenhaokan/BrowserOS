import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  AdmissionDismissConfirmation,
  type AdmissionDismissPrompt,
  useAdmissionDismissFocus,
} from '../src/workspace-progress'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((r, c) => {
  root = r
  container = c
})

function prompt() {
  return {
    key: '3',
    title: '移除工作区读取 #3 的待核对记录？',
    detail: '资料/<img src=x>.txt',
    acknowledged: false,
    acknowledge: mock((_value: boolean) => {}),
    cancel: mock(() => {}),
    confirm: mock(() => {}),
  }
}

function Panel({
  value,
  busy,
}: {
  value: AdmissionDismissPrompt | undefined
  busy: boolean
}) {
  const list = useAdmissionDismissFocus(value?.key)
  return (
    <div ref={list}>
      {value ? (
        <AdmissionDismissConfirmation confirmation={value} busy={busy} />
      ) : (
        <button type="button" data-dismiss-order="3">
          原行
        </button>
      )}
    </div>
  )
}

async function render(value?: AdmissionDismissPrompt, busy = false) {
  await act(async () =>
    root.render(
      <StrictMode>
        <button type="button" data-dismiss-order="3">
          其他贡献
        </button>
        <Panel value={value} busy={busy} />
      </StrictMode>,
    ),
  )
}

test('相对路径只呈现文本，勾选受控，忙碌时不允许确认和取消', async () => {
  const current = prompt()
  await render(current)
  const field = container.querySelector('fieldset')
  if (!field) throw new Error('缺少确认区域')
  expect(field.querySelector('legend')?.textContent).toBe(current.title)
  expect(field.querySelector('bdi')?.textContent).toBe(current.detail)
  expect(field.querySelector('img')).toBeNull()
  const buttons = Array.from(field.querySelectorAll('button'))
  expect(
    buttons.map((item) => [item.textContent, item.disabled, item.type]),
  ).toEqual([
    ['取消', false, 'button'],
    ['确认移除', true, 'button'],
  ])
  buttons[1]?.click()
  expect(current.confirm).not.toHaveBeenCalled()
  await render({ ...current, acknowledged: true }, true)
  expect(buttons.every((item) => item.disabled)).toBe(true)
  expect(field.querySelector('input')?.disabled).toBe(true)
  await render({ ...current, acknowledged: true })
  expect(field.querySelector('input')?.checked).toBe(true)
  buttons[1]?.click()
  expect(current.confirm).toHaveBeenCalledTimes(1)
  expect(current.cancel).not.toHaveBeenCalled()
})

test('取消或 Escape 只返回所属区域的原按钮，卸载不触发确认', async () => {
  const current = prompt()
  const focused: string[] = []
  const proto = window.HTMLElement.prototype
  const previous = proto.focus
  proto.focus = function () {
    focused.push(this.textContent || this.tagName)
  }
  try {
    await render(current)
    expect(focused.at(-1)).toBe('INPUT')
    const input = container.querySelector('input')
    const pressEscape = (isComposing: boolean) => {
      const e = Object.assign(
        new window.Event('keydown', { bubbles: true, cancelable: true }),
        { key: 'Escape', isComposing },
      )
      input?.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(pressEscape(true)).toBe(false)
    expect(current.cancel).not.toHaveBeenCalled()
    expect(pressEscape(false)).toBe(true)
    expect(current.cancel).toHaveBeenCalledTimes(1)
    await render()
    expect(focused.at(-1)).toBe('原行')
    expect(focused).not.toContain('其他贡献')
    await render({ ...current, acknowledged: true })
    await act(async () => root.render(null))
    expect(current.cancel).toHaveBeenCalledTimes(1)
    expect(current.confirm).not.toHaveBeenCalled()
  } finally {
    proto.focus = previous
  }
})
