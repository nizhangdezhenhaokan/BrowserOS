import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserAdmissionActions,
  type BrowserAdmissionChecks,
} from '../src/browser-progress'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((r, c) => {
  root = r
  container = c
})

function action(label: string) {
  const found = Array.from(container.querySelectorAll('button')).find(
    (button) =>
      (button.getAttribute('aria-label') ?? button.textContent) === label,
  )
  if (!found) throw new Error(`缺少 ${label}`)
  return found
}

async function render(recovery?: BrowserAdmissionChecks) {
  await act(async () =>
    root.render(
      <StrictMode>
        {recovery && <BrowserAdmissionActions recovery={recovery} />}
      </StrictMode>,
    ),
  )
}

function setup() {
  const row = (key: string) => ({
    key,
    label: `核对网页摘要 #${key}`,
    check: mock(() => {}),
    requestDismiss: mock(() => {}),
  })
  const first = row('1')
  const second = row('2')
  const recovery = { busy: false, notice: '', actions: [second, first] }
  const confirmation = {
    key: first.key,
    acknowledged: false,
    acknowledge: mock((_value: boolean) => {}),
    cancel: mock(() => {}),
    confirm: mock(() => {}),
  }
  return { first, second, recovery, confirmation }
}

test('按登记序号区分两行，重连没有移除操作，忙时两种操作都禁用', async () => {
  const { first, second, recovery } = setup()
  await render(recovery)
  action('移除网页摘要 #1 的待核对记录').click()
  expect(first.requestDismiss).toHaveBeenCalledTimes(1)
  expect(second.requestDismiss).not.toHaveBeenCalled()
  expect(first.check).not.toHaveBeenCalled()
  await render({ ...recovery, busy: true })
  for (const button of Array.from(container.querySelectorAll('button'))) {
    expect(button.disabled).toBe(true)
    expect(button.type).toBe('button')
  }
  await render({
    ...recovery,
    actions: [{ key: 'retry', label: '重新连接', check: first.check }],
  })
  expect(container.querySelectorAll('button')).toHaveLength(1)
  action('重新连接').click()
  expect(first.check).toHaveBeenCalledTimes(1)
})

test('勾选前禁止确认，提示任务仍会继续，取消与卸载不执行移除', async () => {
  const { confirmation, recovery } = setup()
  await render({ ...recovery, confirmation })
  const checkbox = container.querySelector('input')
  if (!checkbox) throw new Error('缺少确认勾选框')
  expect(checkbox.type).toBe('checkbox')
  expect(checkbox.checked).toBe(false)
  expect(checkbox.getAttribute('aria-describedby')).toBe(
    container.querySelector('p')?.id ?? '',
  )
  expect(container.textContent).toContain('#1')
  expect(container.textContent).toContain('已接纳的任务仍会继续')
  expect(container.textContent).not.toContain('#2')
  const confirm = action('确认移除')
  expect(confirm.disabled).toBe(true)
  confirm.click()
  action('取消').click()
  expect(confirmation.cancel).toHaveBeenCalledTimes(1)
  await render()
  expect(confirmation.confirm).not.toHaveBeenCalled()
})

test('确认只提交受控的原动作，内存记录不展示虚构的登记序号', async () => {
  const { confirmation, recovery } = setup()
  const checked = { ...confirmation, key: '0', acknowledged: true }
  await render({ ...recovery, confirmation: checked, busy: true })
  expect(action('确认移除').disabled).toBe(true)
  await render({ ...recovery, confirmation: checked })
  expect(container.textContent).toContain('本页')
  expect(container.textContent).not.toContain('#0')
  expect(action('确认移除').disabled).toBe(false)
  expect(container.querySelector('input')?.checked).toBe(true)
  action('确认移除').click()
  expect(confirmation.confirm).toHaveBeenCalledTimes(1)
  expect(confirmation.cancel).not.toHaveBeenCalled()
})
