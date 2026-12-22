import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type AgentDiscoveryActions,
  AgentListPanel,
  type AgentListSnapshot,
  createAgentList,
  type ExpertRemovalTarget,
  type WatchAgentList,
} from '../src/agent-list'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((next, main) => {
  root = next
  container = main
})

const scope = 'profile/owner/host'
const batch = crypto.randomUUID()
const successor = crypto.randomUUID()
const preset = {
  expertId: 'builtin',
  configRevision: 'v1',
  enabled: true,
  revision: 0,
}
const registered = {
  expertId: 'reports',
  configRevision: 'trusted.v2',
  registrationId: crypto.randomUUID(),
}
const setting = {
  expertId: 'reports',
  configRevision: 'trusted.v2',
  enabled: false,
  revision: 3,
}
const snapshot: AgentListSnapshot = {
  scope,
  discoveryId: batch,
  directory: { builtins: ['orchestrator'], catalogRevision: 2, experts: [] },
  settings: { discoveryId: batch, items: [setting, preset] },
  registrations: { discoveryId: batch, items: [registered] },
}
const removed: AgentListSnapshot = {
  scope,
  discoveryId: successor,
  directory: snapshot.directory,
  registrations: { discoveryId: successor, items: [] },
  removal: {
    state: 'removed',
    expert: { expertId: 'reports', configRevision: 'trusted.v2' },
  },
}
const original = {
  owner: 'private',
  request: {
    ...registered,
    expectedRevision: 3,
    afterDiscoveryId: batch,
    requestId: crypto.randomUUID(),
  },
}
const row = '[data-disclosure-row]'
const manage = '[aria-label="管理专家"]'
const remove = '[aria-label="移除专家注册 reports"]'
const modal = '[role="dialog"][aria-label="移除专家注册"]'

function find(selector: string) {
  const el = document.querySelector<HTMLElement>(selector)
  assert(el, selector)
  return el
}
function button(text: string) {
  const el = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent === text,
  )
  assert(el, text)
  return el
}
async function click(selector: string) {
  await act(async () => find(selector).click())
}
async function acknowledge() {
  const input = find(`${modal} input`) as HTMLInputElement
  await act(async () => {
    input.checked = true
    input.click()
  })
  expect(button('确认移除').disabled).toBe(false)
}
function fixture() {
  let invalidate: (value: string) => void = () => {}
  const detach = mock(() => {})
  const read = mock<WatchAgentList>(async () => snapshot)
  const management = mock(async (): Promise<AgentListSnapshot> => snapshot)
  const submit = mock(
    async (
      _target: ExpertRemovalTarget,
      _signal: AbortSignal,
    ): Promise<AgentListSnapshot> => removed,
  )
  const actions: AgentDiscoveryActions = {
    subscribe(listener) {
      invalidate = listener
      return detach
    },
    rediscover: mock(async () => snapshot),
    settings: {
      read: management,
      change: mock(async () => snapshot),
      remove: submit,
    },
  }
  async function mount() {
    await act(async () =>
      root.render(
        <StrictMode>
          <AgentListPanel actions={actions} read={read} onOpen={() => true} />
        </StrictMode>,
      ),
    )
    await click(row)
    await click(manage)
  }
  return {
    read,
    actions,
    mount,
    submit,
    management,
    invalidate: () => invalidate(batch),
    detach,
  }
}

test('只允许移除已匹配的运行时注册，风险确认独立处理 Escape、取消和重复点击', async () => {
  const f = fixture()
  await f.mount()
  expect(container.querySelectorAll('[aria-haspopup="dialog"]')).toHaveLength(1)
  expect(container.textContent).toContain('已禁用')
  await click(remove)
  const dialog = find(modal)
  expect(container.contains(dialog)).toBe(false)
  for (const text of [
    'reports',
    'trusted.v2',
    '已有任务不会取消',
    '历史回执会保留',
  ])
    expect(dialog.textContent).toContain(text)
  expect(dialog.textContent).not.toContain(registered.registrationId)
  expect(button('确认移除').disabled).toBe(true)
  await act(async () => button('确认移除').click())
  await acknowledge()
  await act(async () => button('取消').click())
  await click(remove)
  expect(button('确认移除').disabled).toBe(true)
  await act(async () => {
    const event = new window.Event('keydown', { bubbles: true })
    Object.defineProperty(event, 'key', { value: 'Escape' })
    find(`${modal} input`).dispatchEvent(event)
  })
  expect(document.querySelector(modal)).toBeNull()
  expect(f.submit).not.toHaveBeenCalled()
  await click(remove)
  await acknowledge()
  const confirm = button('确认移除')
  await act(async () => {
    confirm.click()
    confirm.click()
  })
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.submit.mock.calls[0]?.[0]).toEqual({
    scope,
    afterDiscoveryId: batch,
    removal: { kind: 'remove', registration: registered, expectedRevision: 3 },
  })
  expect(document.querySelector(modal)).toBeNull()
  expect(container.textContent).toContain('已确认移除原注册')
  expect(container.textContent).toContain('当前没有已注册')
  expect(container.querySelector(remove)).toBeNull()
})

test('另一面板换版撤回勾选和原按钮，重新注册同名专家必须重新确认', async () => {
  const f = fixture()
  await f.mount()
  await click(remove)
  await acknowledge()
  const old = button('确认移除')
  f.management.mockResolvedValueOnce({
    ...snapshot,
    discoveryId: successor,
    settings: { discoveryId: successor, items: [setting] },
    registrations: {
      discoveryId: successor,
      items: [{ ...registered, registrationId: crypto.randomUUID() }],
    },
  })
  await act(async () => f.invalidate())
  expect(document.querySelector(modal)).toBeNull()
  await act(async () => old.click())
  await click(remove)
  expect(button('确认移除').disabled).toBe(true)
  await act(async () => root.render(null))
  expect(document.querySelector(modal)).toBeNull()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.detach).toHaveBeenCalledTimes(1)
})

test('未确认保留原请求，空回执才允许结束核对。卸载不取消 Host 事务', async () => {
  const f = fixture()
  f.management.mockResolvedValueOnce({
    ...snapshot,
    removal: { state: 'pending', original, missing: false },
  })
  await f.mount()
  expect(find(remove).hasAttribute('disabled')).toBe(true)
  expect(container.textContent).not.toContain('结束核对')
  expect(container.textContent).not.toContain(original.request.requestId)
  f.submit.mockResolvedValueOnce({
    ...snapshot,
    removal: { state: 'pending', original, missing: true },
  })
  await act(async () => button('核对移除回执').click())
  expect(f.submit.mock.calls[0]?.[0].removal).toEqual({
    kind: 'check',
    original,
  })
  const slow = Promise.withResolvers<AgentListSnapshot>()
  f.submit.mockReturnValueOnce(slow.promise)
  await act(async () => button('结束核对').click())
  expect(f.submit.mock.calls[1]?.[0].removal).toEqual({
    kind: 'release',
    original,
  })
  await act(async () => root.render(null))
  expect(f.submit.mock.calls[1]?.[1].aborted).toBe(true)
  await f.mount()
  await act(async () => slow.resolve(removed))
  expect(container.textContent).not.toContain('已确认移除')
  expect(find(remove).hasAttribute('disabled')).toBe(false)
})

test('状态源拒绝拼接配置、旧行、旧视图、过期注册及已收起管理的回调', async () => {
  const f = fixture()
  const store = createAgentList(f.read, f.actions)
  const detach = store.subscribe(() => {})
  store.toggle()
  await Bun.sleep(0)
  store.manage(store.getSnapshot())
  await Bun.sleep(0)
  const view = store.getSnapshot()
  assert(view.state === 'ready' && view.settings && view.registrations)
  store.remove(view, preset, registered)
  store.remove(view, { ...setting }, registered)
  store.remove(view, setting, { ...registered })
  store.manage(view)
  store.remove(view, setting, registered)
  store.remove(store.getSnapshot(), setting, registered)
  detach()
  expect(f.submit).not.toHaveBeenCalled()
})

test('会话存储不可用时保留目录与禁用状态，不提供绕过会话锁的移除操作', async () => {
  const f = fixture()
  f.management.mockResolvedValueOnce({
    ...snapshot,
    removal: { state: 'storage-unavailable' },
  })
  await f.mount()
  expect(container.textContent).toContain('无法安全保存')
  expect(container.querySelector(remove)).toBeNull()
  expect(
    find('[aria-label="重新启用专家 reports"]').hasAttribute('disabled'),
  ).toBe(false)
  expect(find('[aria-label="禁用专家 builtin"]').hasAttribute('disabled')).toBe(
    false,
  )
  expect(f.submit).not.toHaveBeenCalled()
})
