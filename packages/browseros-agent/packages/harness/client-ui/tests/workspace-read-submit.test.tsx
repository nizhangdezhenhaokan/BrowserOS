import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { SlotOutlet, SlotRegistry } from '../src/slots'
import {
  type WorkspaceReadForm,
  WorkspaceReadSubmitPanel,
} from '../src/workspace-progress'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
let errors: unknown[]
setupReactRoot((r, c, caught) => {
  root = r
  container = c
  errors = caught
})

function action(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === label,
  )
  if (!button) throw new Error(`缺少 ${label}`)
  return button
}
function setup() {
  const registry = new SlotRegistry()
  const stop = registry.declare('sidebar.footer')
  const toggle = mock(() => {})
  const choose = mock(() => {})
  const submit = mock(() => {})
  const revoke = mock(() => {})
  const check = mock(() => {})
  const back = mock(() => {})
  const refresh = mock(() => {})
  const edit = mock((_value: string) => {})
  const initial = {
    path: '',
    checks: [],
    notice: '',
    prepared: false,
    grant: '已有工作区授权',
    hasGrant: true,
    locked: false,
    busy: false,
    canSubmit: false,
    choose,
    submit,
    edit,
  }
  let form: WorkspaceReadForm | undefined
  let receipt: { turnId: string; hint: string } | undefined
  const register = () =>
    registry.activate('workspace', (slots) =>
      slots.register({
        name: 'sidebar.footer',
        id: 'workspace',
        component: () => (
          <WorkspaceReadSubmitPanel
            form={form}
            receipt={receipt}
            onToggle={toggle}
          />
        ),
      }),
    )
  const release = register()
  registry.activate('browser', (slots) =>
    slots.register({
      name: 'sidebar.footer',
      id: 'browser',
      component: () => <button type="button">网页摘要</button>,
    }),
  )
  async function render(
    data?: Partial<WorkspaceReadForm>,
    accepted?: typeof receipt,
  ) {
    form = data ? { ...initial, ...data } : undefined
    receipt = accepted
    await act(async () =>
      root.render(
        <StrictMode>
          <SlotOutlet registry={registry} name="sidebar.footer" />
          <form>
            <textarea />
            <button type="submit">发送</button>
          </form>
          <button type="button">停止</button>
          <button type="button">批准一次</button>
        </StrictMode>,
      ),
    )
  }
  const field = () => container.querySelector('input')
  return {
    render,
    release,
    stop,
    register,
    choose,
    submit,
    toggle,
    revoke,
    check,
    back,
    refresh,
    field,
  }
}

test('两项快捷入口独立，展开不提交草稿，Escape 只收起读取面板', async () => {
  const ui = setup()
  await ui.render()
  const trigger = action('工作区读取')
  expect(trigger.closest('form')).toBeNull()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(ui.field()).toBeNull()
  const draft = container.querySelector('textarea')
  if (!draft) throw new Error('缺少草稿')
  draft.value = '未发送的消息'
  const down = new window.Event('mousedown', {
    bubbles: true,
    cancelable: true,
  })
  trigger.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  trigger.click()
  expect(ui.toggle).toHaveBeenCalledTimes(1)
  await ui.render({ path: '公司/文件名.txt', canSubmit: true })
  const input = ui.field()
  expect(input?.getAttribute('aria-label')).toBe('文件相对路径')
  expect(input?.value).toBe('公司/文件名.txt')
  expect(input?.closest('form')).toBeNull()
  expect(action('提交读取').getAttribute('type')).toBe('button')
  const escapeKey = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Escape' },
  )
  input?.dispatchEvent(escapeKey)
  expect(escapeKey.defaultPrevented).toBe(true)
  expect(ui.toggle).toHaveBeenCalledTimes(2)
  expect(ui.submit).not.toHaveBeenCalled()
  expect(action('网页摘要').disabled).toBe(false)
  expect(draft.value).toBe('未发送的消息')
})

test('无授权时只提供选择，握手失败只提供重新查询，授权成功后可更换或撤销', async () => {
  const ui = setup()
  await ui.render({ hasGrant: false, grant: '当前没有工作区授权' })
  expect(ui.field()).toBeNull()
  action('选择工作区').click()
  expect(ui.choose).toHaveBeenCalledTimes(1)
  await ui.render({ grant: '连接已断开', hasGrant: false, refresh: ui.refresh })
  expect(container.textContent).not.toContain('选择工作区')
  action('重新查询授权').click()
  expect(ui.refresh).toHaveBeenCalledTimes(1)
  await ui.render({ revoke: ui.revoke })
  action('更换工作区').click()
  action('撤销工作区授权').click()
  expect(ui.choose).toHaveBeenCalledTimes(2)
  expect(ui.revoke).toHaveBeenCalledTimes(1)
  expect(action('提交读取').disabled).toBe(true)
})

test('读取忙时锁住授权、路径和提交，发送、停止与审批始终可用', async () => {
  const ui = setup()
  const ready = { path: 'a.txt', canSubmit: true, revoke: ui.revoke }
  await ui.render(ready)
  action('提交读取').click()
  expect(ui.submit).toHaveBeenCalledTimes(1)
  await ui.render({ ...ready, busy: true })
  expect(ui.field()?.disabled).toBe(true)
  for (const name of ['更换工作区', '撤销工作区授权', '提交读取'])
    expect(action(name).disabled).toBe(true)
  for (const name of ['发送', '停止', '批准一次', '网页摘要'])
    expect(action(name).disabled).toBe(false)
  await ui.render(undefined, { turnId: 'turn1', hint: '可在上方查看进度' })
  expect(container.textContent).toContain('已接纳 · 可在上方查看进度')
  expect(container.textContent).not.toContain('已完成')
  expect(ui.field()).toBeNull()
})

test('原请求只读，核对与显式重试相互独立，撤权后只能核对', async () => {
  const ui = setup()
  const target = {
    prepared: true,
    locked: true,
    path: '<b>file</b>',
    check: ui.check,
    back: ui.back,
    notice: '接纳未确认',
  }
  await ui.render(target)
  expect(ui.field()?.disabled).toBe(true)
  expect(action('重试原请求').disabled).toBe(true)
  action('核对原回执').click()
  expect(ui.check).toHaveBeenCalledTimes(1)
  expect(ui.submit).not.toHaveBeenCalled()
  await ui.render({ ...target, canSubmit: true })
  action('重试原请求').click()
  expect(ui.submit).toHaveBeenCalledTimes(1)
  await ui.render({ ...target, hasGrant: false, grant: '原工作区授权已失效' })
  expect(action('重试原请求').disabled).toBe(true)
  expect(action('核对原回执').disabled).toBe(false)
  expect(container.querySelector('b')).toBeNull()
  await ui.render({
    ...target,
    path: '',
    hasGrant: false,
    refresh: ui.refresh,
    grant: '连接已断开',
  })
  expect(ui.field()).toBeNull()
  expect(action('核对原回执').disabled).toBe(false)
  action('返回待核对列表').click()
  expect(ui.back).toHaveBeenCalledTimes(1)
})

test('多条记录绑定各自操作，路径只按文本展示，重排不重放', async () => {
  const ui = setup()
  const second = mock(() => {})
  const first = { key: '1', path: '文档.txt', check: ui.check }
  const next = { key: '2', path: '<img src=x>', check: second }
  await ui.render({ checks: [first, next] })
  action('核对第 2 条读取 · <img src=x>').click()
  expect(container.querySelector('img')).toBeNull()
  await ui.render({ checks: [next, first] })
  expect(ui.check).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledTimes(1)
  action('核对第 2 条读取 · 文档.txt').click()
  expect(ui.check).toHaveBeenCalledTimes(1)
})

test('按原行和本页分别确认，返回、核对与移除不混用，保留草稿与 Shell 控制', async () => {
  const ui = setup()
  const first = mock(() => {})
  const second = mock(() => {})
  const checks = [
    { key: '1', path: 'a.txt', check: ui.check, requestDismiss: first },
    { key: '2', path: 'b.txt', check: ui.check, requestDismiss: second },
  ]
  await ui.render({ checks })
  const draft = container.querySelector('textarea')
  if (!draft) throw new Error('缺少聊天输入')
  draft.value = '未发出的内容'
  action('移除第 2 条待核对记录').click()
  expect(second).toHaveBeenCalledTimes(1)
  expect(first).not.toHaveBeenCalled()
  const cancel = mock(() => {})
  const confirm = mock(() => {})
  await ui.render({
    checks,
    confirmation: {
      key: '2',
      title: '移除本页记录？',
      acknowledged: true,
      acknowledge: mock(() => {}),
      cancel,
      confirm,
    },
  })
  expect(container.textContent).not.toContain('提交读取')
  expect(container.textContent).not.toContain('核对第')
  const event = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Escape' },
  )
  ui.field()?.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(confirm).not.toHaveBeenCalled()
  expect(ui.toggle).not.toHaveBeenCalled()
  for (const name of ['发送', '停止', '批准一次', '网页摘要'])
    expect(action(name).disabled).toBe(false)
  await ui.render({
    prepared: true,
    locked: true,
    check: ui.check,
    requestDismiss: first,
  })
  action('移除待核对记录').click()
  expect(first).toHaveBeenCalledTimes(1)
  expect(ui.check).not.toHaveBeenCalled()
  expect(ui.submit).not.toHaveBeenCalled()
  expect(ui.revoke).not.toHaveBeenCalled()
  expect(draft.value).toBe('未发出的内容')
  await ui.render({ checks, busy: true })
  expect(action('移除第 1 条待核对记录').disabled).toBe(true)
  await ui.render({ retryList: ui.refresh, notice: '暂时无法读取待核对记录。' })
  action('重新读取待核对记录').click()
  expect(ui.refresh).toHaveBeenCalledTimes(1)
  expect(container.textContent).not.toContain('移除待核对记录')
})

test('工作区贡献卸载、重新挂载和失败降级都不改变聊天框或另一贡献', async () => {
  const ui = setup()
  await ui.render({})
  const input = container.querySelector('textarea')
  const browser = action('网页摘要')
  await act(async () => ui.release())
  expect(ui.field()).toBeNull()
  await act(async () => {
    ui.register()
  })
  expect(container.querySelectorAll('input')).toHaveLength(1)
  await ui.render({
    checks: [
      {
        key: 'error',
        get path(): string {
          throw new Error('bad entry')
        },
        check: ui.check,
      },
    ],
  })
  expect(errors).toHaveLength(1)
  expect(container.querySelector('textarea')).toBe(input)
  expect(action('网页摘要')).toBe(browser)
  expect(action('停止').disabled).toBe(false)
  await act(async () => ui.stop())
})
