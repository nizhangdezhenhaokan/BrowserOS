import { expect, mock, test } from 'bun:test'
import { act, type ComponentProps, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { BrowserTurnSubmitPanel } from '../src/browser-progress'
import { SlotOutlet, SlotRegistry } from '../src/slots'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
let errors: unknown[]
setupReactRoot((r, c, caught) => {
  root = r
  container = c
  errors = caught
})
const tab = { id: 0, title: '<b>网页</b>', url: 'https://example.test/' }
function action(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === label,
  )
  if (!button) throw new Error(`缺少 ${label}`)
  return button
}

function setup() {
  const slots = new SlotRegistry()
  const stop = slots.declare('sidebar.footer')
  const callbacks = {
    onToggle: mock(() => {}),
    onRefresh: mock(() => {}),
    onSelect: mock((_value: string) => {}),
    onSubmit: mock(() => {}),
  }
  type Props = ComponentProps<typeof BrowserTurnSubmitPanel>
  let props: Props = {
    ...callbacks,
    open: false,
    choices: [tab],
    listFailed: false,
  }
  const register = () =>
    slots.activate('test', (access) =>
      access.register({
        name: 'sidebar.footer',
        id: 'submit',
        component: () => <BrowserTurnSubmitPanel {...props} />,
      }),
    )
  const release = register()
  async function render(next: Partial<Props> = {}) {
    props = { ...props, ...next }
    await act(async () =>
      root.render(
        <StrictMode>
          <SlotOutlet registry={slots} name="sidebar.footer" />
          <form>
            <textarea />
            <button type="submit">发送</button>
          </form>
          <button type="button">停止</button>
        </StrictMode>,
      ),
    )
  }
  return { ...callbacks, render, release, register, stop }
}

test('快捷操作位于聊天表单外，保留输入焦点与草稿，按 Escape 可收起', async () => {
  const ui = setup()
  await ui.render()
  const input = container.querySelector('textarea')
  if (!input) throw new Error('缺少草稿输入框')
  input.value = '原草稿'
  const trigger = action('网页摘要')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(container.querySelector('select')).toBeNull()
  const mousedown = new window.Event('mousedown', {
    bubbles: true,
    cancelable: true,
  })
  trigger.dispatchEvent(mousedown)
  expect(mousedown.defaultPrevented).toBe(true)
  trigger.click()
  expect(ui.onToggle).toHaveBeenCalledTimes(1)
  await ui.render({ open: true })
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelector('b')).toBeNull()
  expect(container.textContent).toContain(tab.title)
  const submit = action('授权并提交网页摘要')
  expect(submit.closest('form')).toBeNull()
  expect(submit.getAttribute('type')).toBe('button')
  expect(submit.disabled).toBe(true)
  submit.click()
  expect(ui.onSubmit).not.toHaveBeenCalled()
  const escapeKey = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Escape' },
  )
  submit.dispatchEvent(escapeKey)
  expect(escapeKey.defaultPrevented).toBe(true)
  expect(ui.onToggle).toHaveBeenCalledTimes(2)
  expect(container.querySelector('textarea')).toBe(input)
  expect(input?.value).toBe('原草稿')
})

test('选择仍有效时可显式提交，忙时锁住目标和刷新，聊天按钮保持可用', async () => {
  const ui = setup()
  await ui.render({ open: true, selectedId: 0 })
  const submit = action('授权并提交网页摘要')
  expect(submit.disabled).toBe(false)
  submit.click()
  expect(ui.onSubmit).toHaveBeenCalledTimes(1)
  await ui.render({ status: 'submitting' })
  expect(submit.disabled).toBe(true)
  expect(container.querySelector('select')?.disabled).toBe(true)
  expect(action('刷新标签页').disabled).toBe(true)
  expect(action('发送').disabled).toBe(false)
  expect(action('停止').disabled).toBe(false)
  await ui.render({ status: 'accepted', notice: '原任务 root', choices: [] })
  expect(submit.disabled).toBe(true)
  expect(container.textContent).toContain('已接纳')
  expect(container.textContent).toContain('原任务 root')
  expect(container.textContent).not.toContain('已完成')
  await ui.render({ open: false, hint: '回执未保存' })
  expect(container.textContent).toContain('已接纳 · 回执未保存')
  expect(container.querySelector('select')).toBeNull()
  expect(
    container.querySelector('[role="status"]')?.getAttribute('title'),
  ).toBe('原任务 root')
  expect(ui.onSubmit).toHaveBeenCalledTimes(1)
})

test('列表错误可刷新，本页未确认时不开放重复提交', async () => {
  const ui = setup()
  await ui.render({ open: true, choices: [], listFailed: true })
  expect(container.textContent).toContain('无法读取标签页列表')
  action('刷新标签页').click()
  expect(ui.onRefresh).toHaveBeenCalledTimes(1)
  await ui.render({
    listFailed: false,
    status: 'unconfirmed',
    notice: '<b>未确认</b>',
  })
  expect(container.textContent).toContain('接纳未确认')
  expect(container.querySelector('b')).toBeNull()
  expect(container.textContent).not.toContain('授权并提交网页摘要')
  await ui.render({ open: false })
  expect(container.textContent).toContain('接纳未确认')
  expect(ui.onSubmit).not.toHaveBeenCalled()
})

test('手动核对期间禁用页脚提交，收起与重挂不自动核对或影响 Shell', async () => {
  const ui = setup()
  const check = mock(() => {})
  const recovery = {
    busy: false,
    notice: '有网页摘要接纳未确认。',
    actions: [{ key: '1', label: '核对原回执', check }],
  }
  await ui.render({ open: true, selectedId: tab.id, recovery })
  expect(check).not.toHaveBeenCalled()
  const control = action('核对原回执')
  expect(control.type).toBe('button')
  expect(control.closest('form')).toBeNull()
  control.click()
  await ui.render({
    recovery: { ...recovery, busy: true, notice: '正在核对原接纳回执…' },
  })
  expect(action('核对原回执').disabled).toBe(true)
  expect(action('授权并提交网页摘要').disabled).toBe(true)
  expect(action('刷新标签页').disabled).toBe(true)
  expect(action('发送').disabled).toBe(false)
  expect(action('停止').disabled).toBe(false)
  await ui.render({ open: false })
  expect(container.textContent).not.toContain('核对原回执')
  await ui.render({ open: true, status: 'unconfirmed', recovery })
  expect(container.querySelector('select')).toBeNull()
  expect(action('核对原回执').disabled).toBe(false)
  expect(check).toHaveBeenCalledTimes(1)
  expect(ui.onSubmit).not.toHaveBeenCalled()
})

test('确认期间隐藏新提交，Escape 仅返回核对列表，聊天表单保持可用', async () => {
  const ui = setup()
  const check = mock(() => {})
  const cancel = mock(() => {})
  const confirm = mock(() => {})
  const recovery = {
    busy: false,
    notice: '',
    actions: [
      { key: '4', label: '核对原回执', check, requestDismiss: mock(() => {}) },
    ],
    confirmation: {
      key: '4',
      acknowledged: true,
      acknowledge: mock(() => {}),
      cancel,
      confirm,
    },
  }
  await ui.render({ open: true, recovery })
  expect(container.querySelector('select')).toBeNull()
  expect(action('发送').disabled).toBe(false)
  expect(action('停止').disabled).toBe(false)
  const checkbox = container.querySelector('input')
  if (!checkbox) throw new Error('缺少移除确认')
  const event = new window.Event('keydown', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'key', { value: 'Escape' })
  checkbox.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(ui.onToggle).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
  expect(check).not.toHaveBeenCalled()
  expect(ui.onSubmit).not.toHaveBeenCalled()
  await ui.render({
    recovery: { ...recovery, confirmation: undefined },
  })
  expect(action('授权并提交网页摘要').disabled).toBe(true)
  expect(action('核对原回执').disabled).toBe(false)
})

test('贡献撤销、重新挂载和局部异常不重建聊天表单', async () => {
  const ui = setup()
  await ui.render({ open: true })
  const input = container.querySelector('textarea')
  await act(async () => ui.release())
  expect(container.querySelector('section')).toBeNull()
  await act(async () => {
    ui.register()
  })
  expect(container.querySelectorAll('section')).toHaveLength(1)
  await ui.render({
    choices: [
      {
        ...tab,
        get title(): string {
          throw new Error('展示异常')
        },
      },
    ],
  })
  expect(errors).toHaveLength(1)
  expect(container.querySelector('section')).toBeNull()
  expect(container.querySelector('textarea')).toBe(input)
  expect(action('发送').disabled).toBe(false)
  expect(action('停止').disabled).toBe(false)
  await act(async () => ui.stop())
})
