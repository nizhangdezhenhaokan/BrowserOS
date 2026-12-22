import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type {
  AgentListResult,
  DirectoryExpert,
} from '@browseros/harness-protocol/app/agent'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type AgentDiscoveryActions,
  AgentListPanel,
  type AgentListSnapshot,
  createAgentList,
  type ReadAgentList,
  type WatchAgentList,
} from '../src/agent-list'
import { SlotOutlet, SlotRegistry } from '../src/slots'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((next, main) => {
  root = next
  container = main
})

const expert: DirectoryExpert = {
  expertId: 'orchestrator',
  expertRevision: '11111111-1111-4111-8111-111111111111',
  name: '网页摘要',
  description: '<img src=x> **纯文本**',
  skillNames: ['<script>', '能力二'],
  protocolBinding: 'JSONRPC',
  streaming: true,
}
const directory: AgentListResult = {
  catalogRevision: 1,
  builtins: ['orchestrator', 'native-workspace-read'],
  experts: [expert],
}
const result = { scope: 'host/profile/subject', directory }
const name = 'sidebar.agent-list'
const row = '[data-disclosure-row]'
const refresh = '[aria-label="刷新智能体与专家目录"]'
const external = '[aria-label="A2A 专家"] button'
const internal = '[aria-label="内置"] button'
function find(selector: string) {
  const element = container.querySelector<HTMLElement>(selector)
  assert(element, selector)
  return element
}
async function click(selector: string) {
  await act(async () => find(selector).click())
}

function setup(actions?: AgentDiscoveryActions) {
  const read = mock<WatchAgentList>(async () => result)
  const onOpen = mock((_id: string) => true)
  const registry = new SlotRegistry()
  const declare = registry.declare(name)
  const activate = () =>
    registry.activate('app', (slots) => {
      slots.register({
        name,
        id: 'directory',
        component: () => (
          <AgentListPanel
            read={read}
            onOpen={onOpen}
            {...(actions && { actions })}
          />
        ),
      })
    })
  const release = activate()
  const render = (key = 'current') =>
    act(async () => {
      root.render(
        <StrictMode>
          <SlotOutlet key={key} registry={registry} name={name} />
          <button type="button">发送</button>
        </StrictMode>,
      )
    })
  return { read, onOpen, render, release, activate, declare }
}

const discovering: AgentListSnapshot = {
  scope: result.scope,
  directory: { ...directory, catalogRevision: 0, experts: [] },
  discovery: 'discovering',
}

const rediscover = '.agent-list-toolbar button:not([aria-label])'
const first = { ...result, discoveryId: crypto.randomUUID() }
const next = { ...result, discoveryId: crypto.randomUUID() }
const changed = {
  ...result,
  discoveryId: crypto.randomUUID(),
  directory: {
    ...directory,
    catalogRevision: 2,
    experts: [
      { ...expert, expertRevision: crypto.randomUUID(), name: '新专家' },
    ],
  },
}

function setupDiscovery() {
  const detach = mock(() => {})
  const actions = {
    subscribe: mock<AgentDiscoveryActions['subscribe']>(() => detach),
    rediscover: mock<AgentDiscoveryActions['rediscover']>(async () => next),
  }
  const panel = setup(actions)
  panel.read.mockResolvedValue(first)
  return { ...panel, actions, detach }
}

const manage = '[aria-label="管理专家"]'
const disable = '[aria-label="禁用专家 orchestrator"]'
const enable = '[aria-label="重新启用专家 orchestrator"]'
const setting = {
  expertId: expert.expertId,
  configRevision: 'trusted-v1',
  enabled: true,
  revision: 0,
}
const managed = {
  ...first,
  settings: { discoveryId: first.discoveryId, items: [setting] },
}
const disabled = {
  ...next,
  directory: { ...directory, experts: [], catalogRevision: 2 },
  settings: {
    discoveryId: next.discoveryId,
    items: [{ ...setting, enabled: false, revision: 1 }],
  },
}
const enabled = {
  ...changed,
  settings: {
    discoveryId: changed.discoveryId,
    items: [{ ...setting, revision: 2 }],
  },
}
function setupSettings() {
  type Settings = NonNullable<AgentDiscoveryActions['settings']>
  const settings = {
    read: mock<Settings['read']>(async () => managed),
    change: mock<Settings['change']>(async () => disabled),
  }
  const actions = {
    settings,
    subscribe: mock<AgentDiscoveryActions['subscribe']>(() => () => {}),
    rediscover: mock<AgentDiscoveryActions['rediscover']>(async () => enabled),
  }
  const panel = setup(actions)
  panel.read.mockResolvedValue(first)
  return { ...panel, actions, settings }
}

test('管理由用户展开，按原行禁用一次，清除失效选择，全停后仍可重新启用', async () => {
  const { render, settings, actions, onOpen } = setupSettings()
  const accepted = Promise.withResolvers<AgentListSnapshot>()
  settings.change
    .mockImplementationOnce(() => accepted.promise)
    .mockResolvedValueOnce({ ...enabled, confirmation: 'enabled' })
  await render()
  await click(row)
  await click(external)
  expect(settings.read).not.toHaveBeenCalled()
  await click(manage)
  expect(settings.read.mock.calls[0]?.[0]).toBe(first.scope)
  expect(find(manage).getAttribute('aria-expanded')).toBe('true')
  expect(find(disable).textContent).toBe('禁用')
  expect(container.textContent).not.toContain(setting.configRevision)
  await click(disable)
  expect(find(disable).hasAttribute('disabled')).toBe(true)
  await click(disable)
  expect(settings.change).toHaveBeenCalledTimes(1)
  expect(settings.change.mock.calls[0]?.[0]).toEqual({
    scope: first.scope,
    afterDiscoveryId: first.discoveryId,
    setting,
  })
  expect(find(external).getAttribute('aria-pressed')).toBe('true')
  await act(async () =>
    accepted.resolve({ ...disabled, confirmation: 'disabled' }),
  )
  expect(container.querySelector(external)).toBeNull()
  expect(container.textContent).not.toContain(expert.description)
  expect(find('.agent-list-toolbar [role="status"]').textContent).toBe(
    '专家已禁用。',
  )
  expect(find(internal).textContent).toBe('网页摘要')
  await click(enable)
  expect(settings.change.mock.calls[1]?.[0]).toEqual({
    scope: next.scope,
    afterDiscoveryId: next.discoveryId,
    setting: { ...setting, enabled: false, revision: 1 },
  })
  expect(find(external).getAttribute('aria-pressed')).toBe('false')
  expect(container.textContent).toContain('专家已启用')
  await click(manage)
  expect(container.querySelector(disable)).toBeNull()
  expect(actions.rediscover).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})

test('管理状态只按签名快照更新，跨页失效、发现失败、再次发现与身份切换', async () => {
  const { render, settings, actions } = setupSettings()
  await render()
  await click(row)
  await click(manage)
  const invalidate = actions.subscribe.mock.calls[0]?.[0]
  assert(invalidate)
  settings.read.mockResolvedValueOnce(disabled)
  await act(async () => invalidate(first.discoveryId))
  expect(find(enable).textContent).toBe('重新启用')
  expect(settings.change).not.toHaveBeenCalled()
  settings.change.mockResolvedValueOnce({
    ...enabled,
    directory: disabled.directory,
    discovery: 'failed',
    confirmation: 'enable-failed',
  })
  await click(enable)
  expect(container.textContent).toContain('已启用，暂不可用')
  expect(container.textContent).toContain('请重试发现')
  expect(container.querySelector(external)).toBeNull()
  await click(rediscover)
  expect(actions.rediscover.mock.calls[0]?.[3]).toBe(true)
  expect(find(external).textContent).toBe('新专家')
  settings.read.mockResolvedValueOnce({ ...managed, scope: 'different' })
  await click(refresh)
  expect(container.querySelector(disable)).toBeNull()
  expect(find(manage).getAttribute('aria-expanded')).toBe('false')
  expect(settings.change).toHaveBeenCalledTimes(1)
})

test('发现期间禁用可撤回本页观察，迟到结果和旧按钮不能覆盖新一代设置', async () => {
  const { render, settings } = setupSettings()
  const pending = Promise.withResolvers<AgentListSnapshot>()
  settings.read.mockImplementationOnce(async (_scope, _signal, report) => {
    report({ ...managed, discovery: 'discovering' })
    return pending.promise
  })
  await render()
  await click(row)
  await click(manage)
  const prior = find(disable)
  await click(disable)
  expect(settings.read.mock.calls[0]?.[1].aborted).toBe(true)
  await act(async () => {
    pending.resolve(managed)
    settings.read.mock.calls[0]?.[2](managed)
    prior.click()
  })
  expect(find(enable).textContent).toBe('重新启用')
  expect(settings.change).toHaveBeenCalledTimes(1)
  await render('new-thread')
  await click(row)
  expect(find(manage).getAttribute('aria-expanded')).toBe('false')
  expect(settings.read).toHaveBeenCalledTimes(1)
})

test('只读旧版本和管理未授权时不提供启停操作，保留通用目录与 Shell', async () => {
  const { render, settings } = setupSettings()
  settings.read.mockResolvedValue(first)
  await render()
  await click(row)
  await click(manage)
  expect(container.textContent).toContain('当前连接无法管理专家')
  expect(container.querySelector(disable)).toBeNull()
  await click(external)
  expect(container.textContent).toContain(expert.description)
  expect(container.textContent).toContain('发送')
  expect(settings.change).not.toHaveBeenCalled()
})

test('普通刷新只读，重复点击合并，同版失败保留选择，显式重试按失败批次换版', async () => {
  const { render, read, actions, onOpen } = setupDiscovery()
  const complete = Promise.withResolvers<AgentListSnapshot>()
  actions.rediscover
    .mockImplementationOnce(() => complete.promise)
    .mockResolvedValueOnce(changed)
  await render()
  await click(row)
  await click(external)
  await click(refresh)
  expect(read).toHaveBeenCalledTimes(2)
  expect(actions.rediscover).not.toHaveBeenCalled()
  expect(find(rediscover).textContent).toBe('重新发现专家')
  await click(rediscover)
  for (const selector of [refresh, rediscover]) {
    expect(find(selector).hasAttribute('disabled')).toBe(true)
    await click(selector)
  }
  expect(actions.rediscover).toHaveBeenCalledTimes(1)
  expect(find(external).getAttribute('aria-pressed')).toBe('true')
  await act(async () => complete.resolve({ ...next, discovery: 'failed' }))
  expect(container.textContent).toContain('本次专家发现失败')
  expect(container.textContent).toContain('仍显示上次验证的目录')
  expect(container.textContent).toContain(expert.description)
  expect(find(rediscover).textContent).toBe('重试发现')
  await click(rediscover)
  expect(actions.rediscover.mock.calls.map(([value]) => value)).toEqual([
    { scope: first.scope, afterDiscoveryId: first.discoveryId },
    { scope: next.scope, afterDiscoveryId: next.discoveryId },
  ])
  expect(container.textContent).toContain('请重新选择')
  expect(find(external).textContent).toBe('新专家')
  expect(find(external).getAttribute('aria-pressed')).toBe('false')
  expect(container.textContent).not.toContain(expert.description)
  expect(container.textContent).not.toContain(first.discoveryId)
  expect(onOpen).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(2)
})

test('跨面板只按当前批次补读，失效交错和旧订阅不重放，收起和重挂释放观察', async () => {
  const { render, read, actions, detach } = setupDiscovery()
  await render()
  expect(actions.subscribe).not.toHaveBeenCalled()
  await click(row)
  await click(external)
  const invalidate = actions.subscribe.mock.calls[0]?.[0]
  assert(invalidate)
  await act(async () => invalidate(next.discoveryId))
  expect(read).toHaveBeenCalledTimes(1)
  const complete = Promise.withResolvers<AgentListSnapshot>()
  read
    .mockImplementationOnce(() => complete.promise)
    .mockResolvedValueOnce(changed)
  await act(async () => {
    invalidate(first.discoveryId)
    invalidate(first.discoveryId)
    invalidate(next.discoveryId)
    invalidate(next.discoveryId)
  })
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => complete.resolve(next))
  expect(read).toHaveBeenCalledTimes(3)
  expect(find(external).textContent).toBe('新专家')
  await click(row)
  expect(detach).toHaveBeenCalledTimes(1)
  await click(row)
  await act(async () => invalidate(first.discoveryId))
  expect(read).toHaveBeenCalledTimes(4)
  const pending = Promise.withResolvers<AgentListSnapshot>()
  actions.rediscover.mockImplementationOnce(() => pending.promise)
  await click(rediscover)
  await render('other')
  expect(detach).toHaveBeenCalledTimes(2)
  expect(actions.rediscover.mock.calls[0]?.[1].aborted).toBe(true)
  read.mockResolvedValueOnce(next)
  await click(row)
  await act(async () => {
    actions.rediscover.mock.calls[0]?.[2]('reconnecting')
    pending.resolve(changed)
  })
  expect(read).toHaveBeenCalledTimes(5)
  expect(actions.rediscover).toHaveBeenCalledTimes(1)
  expect(find(external).textContent).toBe(expert.name)
})

test('目录换批、收起再展开后旧按钮不能替当前视图创建后继', async () => {
  const { read, actions } = setupDiscovery()
  const source = createAgentList(read, actions)
  const leave = source.subscribe(() => {})
  source.toggle()
  await Bun.sleep(0)
  const old = source.getSnapshot()
  read.mockResolvedValue(next)
  source.refresh()
  await Bun.sleep(0)
  source.rediscover(old)
  const prior = source.getSnapshot()
  source.close()
  source.toggle()
  await Bun.sleep(0)
  source.rediscover(prior)
  expect(actions.rediscover).not.toHaveBeenCalled()
  const active = source.getSnapshot()
  source.rediscover(active)
  source.rediscover(active)
  await Bun.sleep(0)
  expect(actions.rediscover).toHaveBeenCalledTimes(1)
  expect(actions.rediscover.mock.calls[0]?.[0].afterDiscoveryId).toBe(
    next.discoveryId,
  )
  leave()
})

test('回执待核对时保留状态，手动刷新只读，旧主机无重新发现操作', async () => {
  const { render, read, actions } = setupDiscovery()
  await render()
  await click(row)
  const invalidate = actions.subscribe.mock.calls[0]?.[0]
  assert(invalidate)
  actions.rediscover.mockImplementationOnce(async () => {
    invalidate(first.discoveryId)
    return { ...first, confirmation: 'unconfirmed' }
  })
  await click(rediscover)
  expect(container.textContent).toContain('未确认重新发现')
  expect(read).toHaveBeenCalledTimes(1)
  read.mockResolvedValueOnce(result)
  await click(refresh)
  expect(container.querySelector(rediscover)).toBeNull()
  expect(actions.rediscover).toHaveBeenCalledTimes(1)
})

test('发现期间可选内置入口，原子发布自动更新且保留本次展开的最新选择', async () => {
  const { render, read, onOpen } = setup()
  const complete = Promise.withResolvers<AgentListSnapshot>()
  read.mockImplementationOnce(async (_signal, report) => {
    report(discovering)
    return complete.promise
  })
  await render()
  await click(row)
  expect(container.querySelector(external)).toBeNull()
  expect(find(refresh).hasAttribute('disabled')).toBe(true)
  await click(internal)
  expect(container.textContent).toContain('正在发现专家')
  expect(find(internal).getAttribute('aria-pressed')).toBe('true')
  await act(async () => complete.resolve(result))
  expect(container.textContent).not.toContain('正在发现专家')
  expect(find(external).getAttribute('aria-pressed')).toBe('false')
  expect(find(internal).getAttribute('aria-pressed')).toBe('true')
  expect(find(refresh).hasAttribute('disabled')).toBe(false)
  expect(read).toHaveBeenCalledTimes(1)
  await click('.agent-list-detail button')
  expect(onOpen).toHaveBeenCalledWith('orchestrator')
})

test('同版本零的失败提示保留内置入口，重连期间隐藏旧数据并在换身份后清除选择', async () => {
  const { render, read } = setup()
  const complete = Promise.withResolvers<AgentListSnapshot>()
  read.mockImplementationOnce(async (_signal, report) => {
    report(discovering)
    return complete.promise
  })
  await render()
  await click(row)
  await click(internal)
  const report = read.mock.calls[0]?.[1]
  assert(report)
  await act(async () => report('reconnecting'))
  expect(container.textContent).toContain('正在重新连接')
  expect(container.querySelector(internal)).toBeNull()
  await act(async () =>
    complete.resolve({ ...discovering, discovery: 'failed' }),
  )
  expect(container.textContent).toContain('本次专家发现失败')
  expect(find(internal).getAttribute('aria-pressed')).toBe('true')
  await act(async () => report(result))
  expect(container.querySelector(external)).toBeNull()
  read.mockResolvedValueOnce({ ...result, scope: 'other' })
  await click(refresh)
  expect(container.textContent).toContain('请重新选择')
  expect(find(internal).getAttribute('aria-pressed')).toBe('false')
})

test('发现中转入原表单只终止观察，重开按新基线展示，未完成的旧观察不能回写', async () => {
  const { read, render, onOpen } = setup()
  const complete = Promise.withResolvers<AgentListSnapshot>()
  read.mockImplementationOnce(async (_signal, report) => {
    report(discovering)
    return complete.promise
  })
  await render()
  await click(row)
  await click(internal)
  await click('.agent-list-detail button')
  expect(onOpen).toHaveBeenCalledTimes(1)
  const prior = read.mock.calls[0]
  assert(prior)
  expect(prior[0].aborted).toBe(true)
  await click(row)
  await click(external)
  await act(async () => {
    prior[1]('reconnecting')
    complete.resolve(discovering)
  })
  expect(container.textContent).toContain(expert.description)
  expect(find(external).getAttribute('aria-pressed')).toBe('true')
})

test('显式展开并按来源选择，外部同名同 ID 的专家只展示文本，内置入口须再次明确打开', async () => {
  const { read, onOpen, render } = setup()
  await render()
  expect(read).not.toHaveBeenCalled()
  const event = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Enter' },
  )
  await act(async () => {
    find(row).dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
  expect(container.querySelectorAll('[aria-pressed="false"]')).toHaveLength(3)
  await click(external)
  expect(find(external).getAttribute('aria-pressed')).toBe('true')
  expect(find(internal).getAttribute('aria-pressed')).toBe('false')
  expect(
    container.querySelector('img,script,.agent-list-detail button'),
  ).toBeNull()
  expect(container.textContent).toContain(expert.description)
  expect(container.textContent).toContain('技能 · <script>、能力二')
  expect(container.textContent).toContain('JSONRPC · 支持流式响应')
  expect(container.textContent).not.toContain(result.scope)
  await click(internal)
  expect(container.textContent).not.toContain(expert.description)
  expect(onOpen).not.toHaveBeenCalled()
  onOpen.mockReturnValueOnce(false)
  await click('.agent-list-detail button')
  expect(container.textContent).toContain('当前侧栏无法打开此入口')
  await click('[aria-label="工作区读取"]')
  await click('.agent-list-detail button')
  expect(onOpen.mock.calls).toEqual([
    ['orchestrator'],
    ['native-workspace-read'],
  ])
  expect(find(row).getAttribute('aria-expanded')).toBe('false')
  await click(row)
  expect(container.querySelector('[aria-pressed="true"]')).toBeNull()
  expect(onOpen).toHaveBeenCalledTimes(2)
})

test.each([
  ['Host 或主体改变', { ...result, scope: 'changed' }],
  [
    '权限收回但目录版本未变',
    { ...result, directory: { ...directory, experts: [] } },
  ],
  [
    '同一专家换版',
    {
      ...result,
      directory: {
        ...directory,
        experts: [
          { ...expert, expertRevision: '22222222-2222-4222-8222-222222222222' },
        ],
      },
    },
  ],
  [
    '同名专家替换',
    {
      ...result,
      directory: {
        ...directory,
        experts: [{ ...expert, expertId: 'replacement' }],
      },
    },
  ],
] satisfies [string, typeof result][])(
  '刷新保留原身份和专家引用，%s 后清除选择',
  async (_, changed) => {
    const { read, render } = setup()
    await render()
    await click(row)
    await click(external)
    read.mockResolvedValueOnce({
      ...result,
      directory: { ...directory, catalogRevision: 2 },
    })
    await click(refresh)
    expect(find(external).getAttribute('aria-pressed')).toBe('true')
    read.mockResolvedValueOnce(changed)
    await click(refresh)
    expect(container.querySelector('[aria-pressed="true"]')).toBeNull()
    expect(container.textContent).not.toContain(expert.description)
    expect(container.textContent).toContain('请重新选择')
  },
)

test('失败、旧 Host 和空目录单独提示，手动重试不复用旧选择，Escape 可收起', async () => {
  const { read, render } = setup()
  await render()
  await click(row)
  await click(external)
  read
    .mockRejectedValueOnce(new Error('私有错误'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      scope: 'other',
      directory: { catalogRevision: 0, experts: [], builtins: [] },
    })
  await click(refresh)
  expect(container.textContent).not.toContain('私有错误')
  expect(container.textContent).not.toContain(expert.description)
  expect(container.textContent).toContain('暂时无法读取')
  await click(refresh)
  expect(container.textContent).toContain('当前主机未提供目录')
  await click(refresh)
  expect(container.textContent).toContain('当前没有可用')
  await click(refresh)
  expect(container.querySelector('[aria-pressed="true"]')).toBeNull()
  const esc = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Escape' },
  )
  await act(async () => {
    find(internal).dispatchEvent(esc)
  })
  expect(esc.defaultPrevented).toBe(true)
  expect(find(row).getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).toContain('发送')
})

test('换对话、撤销贡献及重挂使在途响应失效，重开才重新读取', async () => {
  const { read, render, release, activate, declare } = setup()
  await render()
  let finish!: (value: typeof result) => void
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await click(row)
  expect(find(refresh).hasAttribute('disabled')).toBe(true)
  await render('other')
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  expect(find(row).getAttribute('aria-expanded')).toBe('false')
  await click(row)
  await click(external)
  await act(async () =>
    finish({ ...result, directory: { ...directory, experts: [] } }),
  )
  expect(container.textContent).toContain(expert.description)
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await click(refresh)
  expect(container.textContent).not.toContain(expert.description)
  await act(async () => {
    release()
  })
  expect(read.mock.calls[2]?.[0].aborted).toBe(true)
  expect(container.querySelector(row)).toBeNull()
  await act(async () => {
    activate()
    finish(result)
  })
  expect(container.querySelectorAll(row)).toHaveLength(1)
  expect(read).toHaveBeenCalledTimes(3)
  await click(row)
  expect(read).toHaveBeenCalledTimes(4)
  await act(async () => {
    declare()
  })
  expect(container.textContent).toBe('发送')
})

test('合并重复刷新，旧条目、外部专家和过期回调不能打开内置入口', async () => {
  const read = mock<ReadAgentList>(async () => result)
  const show = mock(() => true)
  const source = createAgentList(read)
  const leave = source.subscribe(() => {})
  source.toggle()
  source.refresh()
  await Bun.sleep(0)
  expect(read).toHaveBeenCalledTimes(1)
  const previous = source.getSnapshot()
  assert(previous.state === 'ready')
  const [entry, , remote] = previous.choices
  assert(entry && remote)
  source.select(remote)
  source.open(remote, show)
  source.select(entry)
  source.refresh()
  source.open(entry, show)
  await Bun.sleep(0)
  source.select(entry)
  source.open(entry, show)
  const current = source.getSnapshot()
  assert(current.state === 'ready' && current.selected)
  expect(current.selected).not.toBe(entry)
  expect(current.selected.key).toBe(entry.key)
  leave()
  leave()
  source.open(current.selected, show)
  source.toggle()
  expect(show).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(2)
  expect(source.getSnapshot().state).toBe('closed')
})
