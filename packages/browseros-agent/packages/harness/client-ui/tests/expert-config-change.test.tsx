import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type AgentDiscoveryActions,
  AgentListPanel,
  type AgentListSnapshot,
  createAgentList,
  type ExpertConfigChangeTarget,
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
  expertId: registered.expertId,
  configRevision: registered.configRevision,
  enabled: true,
  revision: 4,
}
const candidate = { ...registered, targetConfigRevision: 'trusted.v3' }
const snapshot: AgentListSnapshot = {
  scope,
  discoveryId: batch,
  directory: { builtins: ['orchestrator'], catalogRevision: 2, experts: [] },
  settings: { discoveryId: batch, items: [setting, preset] },
  registrations: { discoveryId: batch, items: [registered] },
  configCandidates: { discoveryId: batch, items: [candidate] },
}
const changed: AgentListSnapshot = {
  scope,
  discoveryId: successor,
  directory: snapshot.directory,
  settings: {
    discoveryId: successor,
    items: [
      { ...setting, configRevision: candidate.targetConfigRevision },
      preset,
    ],
  },
  registrations: {
    discoveryId: successor,
    items: [{ ...registered, configRevision: candidate.targetConfigRevision }],
  },
  configChange: { state: 'changed', expert: candidate, current: true },
}
const original = {
  owner: 'private',
  request: {
    ...candidate,
    expectedRevision: setting.revision,
    afterDiscoveryId: batch,
    requestId: crypto.randomUUID(),
  },
}

const row = '[data-disclosure-row]'
const manage = '[aria-label="管理专家"]'
const change = '[aria-label="切换专家配置 reports"]'
const modal = '[role="dialog"][aria-label="切换专家配置"]'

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
  expect(button('确认切换').disabled).toBe(false)
}
function fixture() {
  let invalidate: (value: string) => void = () => {}
  const detach = mock(() => {})
  const read = mock<WatchAgentList>(async () => snapshot)
  const management = mock(async (): Promise<AgentListSnapshot> => snapshot)
  const submit = mock(
    async (
      _target: ExpertConfigChangeTarget,
      _signal: AbortSignal,
    ): Promise<AgentListSnapshot> => changed,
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
      changeConfig: submit,
      remove: mock(async () => snapshot),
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

test('仅原注册的可信后继有切换按钮，风险确认绑定双版本，取消和 Escape 不提交，双击只提交一次', async () => {
  const f = fixture()
  await f.mount()
  expect(
    container.querySelectorAll('[aria-label^="切换专家配置"]'),
  ).toHaveLength(1)
  await click(change)
  const dialog = find(modal)
  expect(container.contains(dialog)).toBe(false)
  for (const text of [
    'reports',
    'trusted.v2',
    'trusted.v3',
    '服务端点',
    '认证方式',
    '已有任务不会改投',
  ])
    expect(dialog.textContent).toContain(text)
  for (const text of [registered.registrationId, scope, batch, 'https://'])
    expect(dialog.textContent).not.toContain(text)
  expect(button('确认切换').disabled).toBe(true)
  await act(async () => button('确认切换').click())
  await acknowledge()
  await act(async () => button('取消').click())
  await click(change)
  expect(button('确认切换').disabled).toBe(true)
  await act(async () => {
    const event = new window.Event('keydown', { bubbles: true })
    Object.defineProperty(event, 'key', { value: 'Escape' })
    find(`${modal} input`).dispatchEvent(event)
  })
  expect(document.querySelector(modal)).toBeNull()
  expect(f.submit).not.toHaveBeenCalled()
  await click(change)
  await acknowledge()
  const confirm = button('确认切换')
  await act(async () => {
    confirm.click()
    confirm.click()
  })
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.submit.mock.calls[0]?.[0]).toEqual({
    scope,
    afterDiscoveryId: batch,
    configChange: {
      kind: 'change',
      registration: candidate,
      expectedRevision: 4,
    },
  })
  expect(container.textContent).toContain('已确认切换配置')
  expect(container.textContent).toContain('版本 trusted.v3')
  expect(container.querySelector(change)).toBeNull()
  expect(document.querySelector(modal)).toBeNull()
})

test('换批、撤回和重新注册后，旧确认不得提交或把勾选沿用到新版本', async () => {
  const f = fixture()
  await f.mount()
  await click(change)
  await acknowledge()
  const old = button('确认切换')
  const registrationId = crypto.randomUUID()
  f.management.mockResolvedValueOnce({
    ...snapshot,
    discoveryId: successor,
    settings: { discoveryId: successor, items: [setting] },
    registrations: {
      discoveryId: successor,
      items: [{ ...registered, registrationId }],
    },
    configCandidates: {
      discoveryId: successor,
      items: [{ ...candidate, registrationId }],
    },
  })
  await act(async () => f.invalidate())
  expect(document.querySelector(modal)).toBeNull()
  await act(async () => old.click())
  await click(change)
  expect(button('确认切换').disabled).toBe(true)
  await act(async () => root.render(null))
  expect(document.querySelector(modal)).toBeNull()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.detach).toHaveBeenCalledTimes(1)
})

test('当前配置禁用时不能触发网络操作，原注册身份或批次不匹配不提供后继入口', async () => {
  const f = fixture()
  f.management.mockResolvedValueOnce({
    ...snapshot,
    settings: { discoveryId: batch, items: [{ ...setting, enabled: false }] },
  })
  await f.mount()
  expect(button('切换配置').disabled).toBe(true)
  expect(container.textContent).toContain('启用后可切换')
  for (const configCandidates of [
    { discoveryId: successor, items: [candidate] },
    {
      discoveryId: batch,
      items: [{ ...candidate, registrationId: crypto.randomUUID() }],
    },
  ]) {
    f.management.mockResolvedValueOnce({ ...snapshot, configCandidates })
    await act(async () => f.invalidate())
    expect(container.querySelector(change)).toBeNull()
  }
  expect(f.submit).not.toHaveBeenCalled()
})

test('待核对时禁止重复换版和移除，只有空回执可结束。重新挂载丢弃旧回调', async () => {
  const f = fixture()
  f.management.mockResolvedValueOnce({
    ...snapshot,
    configChange: { state: 'pending', original, missing: false },
  })
  await f.mount()
  expect(button('切换配置').disabled).toBe(true)
  expect(button('移除').disabled).toBe(true)
  expect(container.textContent).not.toContain('结束换版核对')
  expect(container.textContent).not.toContain(original.request.requestId)
  f.submit.mockResolvedValueOnce({
    ...snapshot,
    configChange: { state: 'pending', original, missing: true },
  })
  await act(async () => button('核对换版回执').click())
  expect(f.submit.mock.calls[0]?.[0].configChange).toEqual({
    kind: 'check',
    original,
  })
  const slow = Promise.withResolvers<AgentListSnapshot>()
  f.submit.mockReturnValueOnce(slow.promise)
  await act(async () => button('结束换版核对').click())
  expect(f.submit.mock.calls[1]?.[0].configChange).toEqual({
    kind: 'release',
    original,
  })
  await act(async () => root.render(null))
  expect(f.submit.mock.calls[1]?.[1].aborted).toBe(true)
  await f.mount()
  await act(async () => slow.resolve(changed))
  expect(container.textContent).not.toContain('已确认切换')
  expect(button('切换配置').disabled).toBe(false)
})

test('状态源拒绝拼接原注册、启停行或已关闭的视图。冲突后必须重新确认', async () => {
  const f = fixture()
  const store = createAgentList(f.read, f.actions)
  const detach = store.subscribe(() => {})
  store.toggle()
  await Bun.sleep(0)
  store.manage(store.getSnapshot())
  await Bun.sleep(0)
  const view = store.getSnapshot()
  assert(view.state === 'ready' && view.settings && view.configCandidates)
  store.changeConfig(view, preset, candidate)
  store.changeConfig(view, { ...setting }, candidate)
  store.changeConfig(view, setting, { ...candidate })
  store.manage(view)
  store.changeConfig(view, setting, candidate)
  store.changeConfig(store.getSnapshot(), setting, candidate)
  detach()
  expect(f.submit).not.toHaveBeenCalled()
  f.submit.mockResolvedValueOnce({
    ...snapshot,
    configChange: { state: 'stale' },
  })
  await f.mount()
  await click(change)
  await acknowledge()
  await act(async () => button('确认切换').click())
  expect(container.textContent).toContain('重新打开确认')
  await click(change)
  expect(button('确认切换').disabled).toBe(true)
  expect(f.submit).toHaveBeenCalledTimes(1)
})
