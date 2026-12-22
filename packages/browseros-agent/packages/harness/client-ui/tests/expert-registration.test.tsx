import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createExpertRegistration,
  type ExpertRegistrationActions,
  ExpertRegistrationPanel,
  type ExpertRegistrationSnapshot,
  type PendingExpertRegistration,
} from '../src/expert-registration'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((next, main) => {
  root = next
  container = main
})
const a = { expertId: 'reports', configRevision: 'trusted.1' }
const b = { expertId: 'help', configRevision: 'trusted.2' }
const first = crypto.randomUUID()
const scope = 'private-binding'
const ready = (discoveryId: string = first) =>
  ({
    state: 'ready',
    scope,
    candidates: {
      discoveryId,
      discovering: false,
      items: [{ ...a }, { ...b }],
    },
  }) as const satisfies ExpertRegistrationSnapshot
const pending: PendingExpertRegistration = {
  owner: 'private-owner',
  request: { ...a, requestId: crypto.randomUUID(), afterDiscoveryId: first },
}

function setup() {
  const listeners = new Set<(id: string) => void>()
  const read = mock<ExpertRegistrationActions['read']>(async () => ready())
  const register = mock<ExpertRegistrationActions['register']>(async () => ({
    state: 'registered',
    expert: a,
  }))
  const actions: ExpertRegistrationActions = {
    read,
    register,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  const onClose = mock(() => {
    root.render(null)
  })
  const render = () =>
    act(async () =>
      root.render(
        <StrictMode>
          <ExpertRegistrationPanel actions={actions} onClose={onClose} />
        </StrictMode>,
      ),
    )
  const notify = (id = first) =>
    act(async () => {
      for (const current of listeners) current(id)
    })
  return { render, notify, read, register, onClose, listeners, actions }
}

function dialog() {
  const node = document.body.querySelector<HTMLElement>('[role="dialog"]')
  assert(node)
  return node
}

function button(name: string) {
  const element = Array.from(dialog().querySelectorAll('button')).find(
    (node) =>
      node.textContent?.includes(name) ||
      node.getAttribute('aria-label') === name,
  )
  assert(element, name)
  return element
}
async function click(name: string) {
  await act(async () => button(name).click())
}
async function filter(value: string) {
  await act(async () => {
    const input = dialog().querySelector('input')
    assert(input)
    input.value = value
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

test('Portal 显式选择原版本后才可确认，筛选撤回旧选择，Escape 与遮罩关闭不提交', async () => {
  const page = setup()
  await page.render()
  expect(page.listeners.size).toBe(1)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  expect(dialog().getAttribute('aria-label')).toBe('注册 A2A 专家')
  expect(dialog().textContent).not.toContain(scope)
  expect(button('验证并注册').disabled).toBe(true)
  expect(button('reports').textContent).toContain('trusted.1')
  await click('reports')
  expect(button('验证并注册').disabled).toBe(false)
  await filter('HEL')
  expect(dialog().textContent).not.toContain('reports')
  expect(button('验证并注册').disabled).toBe(true)
  await filter('nothing')
  expect(dialog().textContent).toContain('没有匹配')
  await act(async () => {
    document.dispatchEvent(
      Object.assign(new window.Event('keydown'), { key: 'Escape' }),
    )
  })
  expect(page.listeners.size).toBe(0)
  expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  await page.render()
  await act(async () => {
    ;(dialog().previousElementSibling as HTMLElement).click()
  })
  await page.render()
  await click('取消')
  expect(page.onClose).toHaveBeenCalledTimes(3)
  expect(page.register).not.toHaveBeenCalled()
  expect(page.listeners.size).toBe(0)
})

test('其他页面换版撤回同 ID 选择，旧 DOM 连点只注册一次，迟到回调不覆盖重挂状态', async () => {
  const page = setup()
  await page.render()
  const next = crypto.randomUUID()
  await click('reports')
  const old = button('验证并注册')
  page.read.mockResolvedValue(ready(next))
  await page.notify()
  expect(button('验证并注册').disabled).toBe(true)
  await act(async () => old.click())
  expect(page.register).not.toHaveBeenCalled()
  await click('help')
  const committed = Promise.withResolvers<ExpertRegistrationSnapshot>()
  page.register.mockReturnValue(committed.promise)
  const confirm = button('验证并注册')
  await act(async () => {
    confirm.click()
    confirm.click()
  })
  expect(page.register).toHaveBeenCalledTimes(1)
  expect(page.register.mock.calls[0]?.[0]).toEqual({
    ...b,
    scope,
    afterDiscoveryId: next,
  })
  expect(dialog().textContent).toContain('正在验证并注册')
  await click('关闭注册窗口')
  expect(page.register.mock.calls[0]?.[1].aborted).toBe(true)
  expect(page.listeners.size).toBe(0)
  page.read.mockResolvedValue({
    state: 'pending',
    original: pending,
    missing: false,
  })
  await page.render()
  await act(async () => committed.resolve({ state: 'registered', expert: b }))
  expect(dialog().textContent).toContain('结果尚未确认')
  expect(dialog().textContent).not.toContain('private-owner')
  expect(dialog().textContent).not.toContain(pending.request.requestId)
  page.read.mockResolvedValue({ state: 'registered', expert: a })
  await click('核对原请求')
  expect(page.read.mock.calls.at(-1)?.[1]).toEqual(pending)
  expect(dialog().textContent).toContain('注册已确认')
  expect(page.register).toHaveBeenCalledTimes(1)
})

test('注册回执核对只跟随原批次，确认在途收到的多条提示合并为一次原键查询', async () => {
  const page = setup()
  await page.render()
  await click('reports')
  const response = Promise.withResolvers<ExpertRegistrationSnapshot>()
  page.register.mockReturnValueOnce(response.promise)
  await click('验证并注册')
  await page.notify()
  await page.notify()
  page.read.mockClear()
  const waiting = {
    state: 'pending',
    original: pending,
    missing: true,
  } as const
  page.read.mockResolvedValueOnce(waiting)
  await act(async () => response.resolve(waiting))
  expect(page.read).toHaveBeenCalledTimes(1)
  expect(page.read.mock.calls[0]?.slice(1)).toEqual([pending, 'sync'])
  expect(dialog().textContent).toContain('暂未查到')
  await page.notify(crypto.randomUUID())
  expect(page.read).toHaveBeenCalledTimes(1)
  page.read.mockResolvedValueOnce({ state: 'registered', expert: a })
  await page.notify()
  await page.notify()
  expect(page.read).toHaveBeenCalledTimes(2)
  expect(page.read.mock.calls[1]?.slice(1)).toEqual([pending, 'sync'])
  expect(dialog().textContent).toContain('注册已确认')
  expect(page.register).toHaveBeenCalledTimes(1)
})

test('未查到回执才能明确结束核对，空列表、失败、权限与不可用状态不触发写入', async () => {
  const page = setup()
  page.read.mockResolvedValue({
    state: 'pending',
    original: pending,
    missing: true,
  })
  await page.render()
  page.read.mockResolvedValue({
    state: 'ready',
    scope,
    candidates: { discoveryId: first, items: [], discovering: false },
  })
  await click('重新选择')
  expect(page.read.mock.calls.at(-1)?.slice(1)).toEqual([pending, 'release'])
  expect(dialog().textContent).toContain('没有可注册')
  for (const [state, text] of [
    ['failed', '原目录'],
    ['stale', '重新读取候选'],
    ['unavailable', '暂时无法核对'],
    ['unsupported', '未开放'],
  ] as const) {
    page.read.mockResolvedValue({ state })
    await click('重新读取')
    expect(dialog().textContent).toContain(text)
  }
  expect(page.register).not.toHaveBeenCalled()
})

test('合并读取期间的跨页提示，过期候选、通知与已撤销实例不能创建注册', async () => {
  const page = setup()
  const delayed = Promise.withResolvers<ExpertRegistrationSnapshot>()
  page.read.mockReturnValueOnce(delayed.promise)
  const store = createExpertRegistration(page.actions)
  const off = store.subscribe(() => {})
  const invalidated = Array.from(page.listeners)[0]
  assert(invalidated)
  invalidated(first)
  invalidated(first)
  delayed.resolve(ready())
  await Bun.sleep(0)
  expect(page.read).toHaveBeenCalledTimes(2)
  const view = store.getSnapshot()
  assert(view.state === 'ready')
  store.confirm(view, a)
  const candidate = view.candidates.items[0]
  assert(candidate)
  off()
  off()
  const release = store.subscribe(() => {})
  await Bun.sleep(0)
  invalidated(first)
  store.confirm(view, candidate)
  expect(page.register).not.toHaveBeenCalled()
  expect(page.read).toHaveBeenCalledTimes(3)
  release()
})
