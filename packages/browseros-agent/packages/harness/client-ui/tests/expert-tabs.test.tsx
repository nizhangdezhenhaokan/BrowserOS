import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type AgentDiscoveryActions,
  AgentListPanel,
  type AgentListSnapshot,
  type ExpertSkills,
  ExpertSkillsPanel,
  type ExpertTabBinding,
  ExpertTabsShell,
  type ReadExpertSkills,
  type ReadSelectedSkills,
  type WatchAgentList,
} from '../src/agent-list'
import {
  expertTabId,
  type SlotName,
  SlotOutlet,
  SlotRegistry,
} from '../src/slots'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
let caught: unknown[]
setupReactRoot((next, main, errors) => {
  root = next
  container = main
  caught = errors
})

const name = 'sidebar.expert-tabs'
const expert = {
  expertId: 'archive',
  expertRevision: crypto.randomUUID(),
  name: '专家甲',
  description: '通用说明',
  skillNames: ['Read', 'Read'],
  protocolBinding: 'JSONRPC' as const,
  streaming: false,
}
const result: AgentListSnapshot = {
  scope: 'host/profile/owner',
  discoveryId: crypto.randomUUID(),
  directory: {
    catalogRevision: 1,
    builtins: ['orchestrator'],
    experts: [expert],
  },
}
const skills = [
  {
    name: 'Read',
    description: '<img src=x> **正文**',
    tags: ['<script>', '重复', '重复'],
  },
  { name: 'Read', description: '另一项技能', tags: [] },
]
const binding: ExpertTabBinding = {
  pluginId: 'local',
  register(slots, id) {
    slots.register({
      name,
      id: expertTabId('local', id, 'skills'),
      label: '技能详情',
      component: ExpertSkillsPanel,
    })
  },
}
const choice = '[aria-label="A2A 专家"] button'
const disclosure = '[data-disclosure-row]'
const overview = '[role="tab"]:first-child'
const detail = '[role="tab"]:last-child'
const refresh = '[aria-label="刷新智能体与专家目录"]'
const skillRefresh = '[aria-label="刷新专家技能"]'
const active = '[role="tab"][aria-selected="true"]'
function find(selector: string) {
  const node = container.querySelector<HTMLElement>(selector)
  assert(node, selector)
  return node
}
async function click(selector: string) {
  await act(async () => find(selector).click())
}
async function press(key: string) {
  const event = new window.Event('keydown', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'key', { value: key })
  await act(async () => {
    find(active).dispatchEvent(event)
  })
}
class ObservedRegistry extends SlotRegistry {
  count = 0
  override subscribe(key: SlotName, listener: () => void) {
    this.count++
    const unsubscribe = super.subscribe(key, listener)
    return () => {
      this.count--
      unsubscribe()
    }
  }
}

async function setup(
  bindings: readonly ExpertTabBinding[] = [binding],
  report: (error: unknown) => void = () => {},
) {
  const registry = new ObservedRegistry()
  registry.declare('sidebar.agent-list', name)
  const onConflict = mock(report)
  const readSkills = mock<ReadExpertSkills>(async () => skills)
  const read = mock<WatchAgentList>(async () => result)
  let subscription: ((id: string) => void) | undefined
  const actions: AgentDiscoveryActions = {
    readSkills,
    rediscover: mock(async () => result),
    subscribe(fn) {
      subscription = fn
      return () => {
        subscription = undefined
      }
    },
  }
  registry.activate('app', (slots) => {
    slots.register({
      name: 'sidebar.agent-list',
      id: 'directory',
      component: () => (
        <AgentListPanel read={read} actions={actions} onOpen={() => true} />
      ),
    })
  })
  const render = (thread = 'one') =>
    act(async () => {
      root.render(
        <StrictMode>
          <ExpertTabsShell value={{ registry, bindings, onConflict }}>
            <SlotOutlet
              key={thread}
              name="sidebar.agent-list"
              registry={registry}
            />
          </ExpertTabsShell>
          <button type="button">停止</button>
          <button type="button">审批</button>
        </StrictMode>,
      )
    })
  await render()
  await click(disclosure)
  await click(choice)
  return {
    registry,
    onConflict,
    readSkills,
    read,
    render,
    notify: (id = result.discoveryId) =>
      act(async () => {
        if (id) subscription?.(id)
      }),
    subscribed: () => !!subscription,
  }
}

test('严格模式只注册一次，概览延迟加载详情，按键循环且只向活动标签交付原版读取', async () => {
  const { registry, readSkills, onConflict, subscribed, render } = await setup()
  expect(registry.entries(name).map((entry) => entry.options.id)).toEqual([
    'local/archive/skills',
  ])
  expect(onConflict).not.toHaveBeenCalled()
  expect(find(active).textContent).toBe('概览')
  expect(find(detail).getAttribute('tabindex')).toBe('-1')
  expect(readSkills).not.toHaveBeenCalled()
  const focus = mock(() => {})
  find(detail).focus = focus
  await press('ArrowRight')
  expect(focus).toHaveBeenCalledTimes(1)
  expect(find(active).textContent).toBe('技能详情')
  expect(find(active).getAttribute('aria-controls')).toBe(
    find('[role="tabpanel"]:not([hidden])').id,
  )
  expect(readSkills).toHaveBeenCalledTimes(1)
  expect(readSkills.mock.calls[0]?.[0]).toEqual({
    expertId: expert.expertId,
    expertRevision: expert.expertRevision,
    scope: result.scope,
    catalogRevision: 1,
    skillNames: expert.skillNames,
  })
  expect(container.textContent).not.toContain(result.scope)
  expect(container.textContent).not.toContain('通用说明')
  expect(container.querySelectorAll('.expert-skills li')).toHaveLength(2)
  expect(container.textContent).toContain(skills[0]?.description ?? '')
  expect(container.querySelector('script,img')).toBeNull()
  expect(container.querySelector('.expert-skill-tags button')).toBeNull()
  await click('.expert-skills-panel [data-disclosure-row]')
  expect(container.textContent).toContain(expert.expertRevision)
  await press('ArrowRight')
  expect(find(overview).getAttribute('aria-selected')).toBe('true')
  expect(find(active).textContent).toBe('概览')
  expect(container.textContent).not.toContain('另一项技能')
  await press('ArrowLeft')
  await press('Home')
  await press('End')
  expect(find(active).textContent).toBe('技能详情')
  expect(readSkills).toHaveBeenCalledTimes(3)
  await click('[aria-label="内置"] button')
  expect(registry.entries(name)).toHaveLength(0)
  expect(container.querySelector('[role="tab"]')).toBeNull()
  await click(choice)
  expect(find(active).textContent).toBe('概览')
  await render('two')
  expect(registry.entries(name)).toHaveLength(0)
  expect(subscribed()).toBe(false)
  await click(disclosure)
  await click(choice)
  expect(find(active).textContent).toBe('概览')
  await act(async () => root.render(null))
  expect(registry.count).toBe(0)
  expect(registry.entries(name)).toHaveLength(0)
  expect(subscribed()).toBe(false)
})

test('多标签按顺序只挂载一项，切回同一专家后旧组件仍不能读取', async () => {
  const readers: ReadSelectedSkills[] = []
  const { readSkills } = await setup([
    binding,
    {
      pluginId: 'local-help',
      register(slots, id) {
        slots.register({
          name,
          id: expertTabId('local-help', id, 'brief'),
          label: '本地说明',
          order: -1,
          component(props) {
            readers.push(props.readSkills)
            return '辅助信息'
          },
        })
      },
    },
  ])
  expect(
    [...container.querySelectorAll('[role="tab"]')].map(
      (node) => node.textContent,
    ),
  ).toEqual(['概览', '本地说明', '技能详情'])
  expect(readers).toHaveLength(0)
  await press('ArrowRight')
  const original = readers[0]
  assert(original)
  expect(container.textContent).toContain('辅助信息')
  expect(readSkills).not.toHaveBeenCalled()
  await press('End')
  expect(container.textContent).not.toContain('辅助信息')
  const stale = () => original(new AbortController().signal, () => {})
  await expect(stale()).rejects.toThrow()
  await press('ArrowLeft')
  await expect(stale()).rejects.toThrow()
  await click('[aria-label="内置"] button')
  await click(choice)
  await press('ArrowRight')
  await expect(stale()).rejects.toThrow()
  expect(readSkills).toHaveBeenCalledTimes(1)
})

test('同版目录重读后恢复标签，换版时撤销读取，迟到正文不能回填', async () => {
  const { read, readSkills, notify, registry } = await setup()
  await click(detail)
  await click(refresh)
  expect(find(active).textContent).toBe('技能详情')
  expect(readSkills).toHaveBeenCalledTimes(2)
  const held = Promise.withResolvers<ExpertSkills>()
  readSkills.mockImplementationOnce(async (_, __, reconnecting) => {
    reconnecting()
    return held.promise
  })
  await click(skillRefresh)
  expect(container.textContent).toContain('正在重新连接')
  expect(container.textContent).not.toContain('另一项技能')
  read.mockResolvedValueOnce({
    ...result,
    directory: {
      ...result.directory,
      catalogRevision: 2,
      experts: [{ ...expert, expertRevision: crypto.randomUUID() }],
    },
  })
  await notify()
  expect(readSkills.mock.calls[2]?.[1].aborted).toBe(true)
  expect(registry.entries(name)).toHaveLength(0)
  expect(container.textContent).toContain('请重新选择')
  await click(choice)
  expect(find(active).textContent).toBe('概览')
  await act(async () => held.resolve(skills))
  expect(container.textContent).not.toContain('另一项技能')
  expect(readSkills).toHaveBeenCalledTimes(3)
})

test.each(['撤下', '换主体', '撤权', '旧 Host', '读取失败'])(
  '%s 后不展示失效技能并保留可用控制',
  async (mode) => {
    const { read, readSkills, notify, registry } = await setup()
    await click(detail)
    if (mode === '换主体' || mode === '撤下') {
      read.mockResolvedValueOnce(
        mode === '换主体'
          ? { ...result, scope: 'other' }
          : {
              ...result,
              directory: {
                ...result.directory,
                catalogRevision: 2,
                experts: [],
              },
            },
      )
      await notify()
    } else {
      if (mode === '读取失败')
        readSkills.mockRejectedValueOnce(new Error('不可展示的内部信息'))
      else
        readSkills.mockResolvedValueOnce(
          mode === '撤权' ? 'stale' : 'unsupported',
        )
      await click(skillRefresh)
    }
    expect(container.textContent).not.toContain('另一项技能')
    expect(container.textContent).toContain('停止审批')
    if (mode === '读取失败') {
      expect(container.textContent).not.toContain('不可展示的内部信息')
      expect(find(skillRefresh).textContent).toBe('重试')
      await click(skillRefresh)
      expect(container.textContent).toContain('另一项技能')
      return
    }
    expect(registry.entries(name)).toHaveLength(0)
    expect(container.textContent?.includes('通用说明')).toBe(mode === '旧 Host')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
  },
)

test('无技能的专家保留概览，不挂载业务标签或建立明细连接', async () => {
  const { read, readSkills, registry, notify } = await setup()
  read.mockResolvedValueOnce({
    ...result,
    directory: {
      ...result.directory,
      catalogRevision: 2,
      experts: [
        { ...expert, expertRevision: crypto.randomUUID(), skillNames: [] },
      ],
    },
  })
  await notify()
  await click(choice)
  expect(container.textContent).toContain('通用说明')
  expect(container.querySelector('[role="tablist"]')).toBeNull()
  expect(registry.entries(name)).toHaveLength(0)
  expect(readSkills).not.toHaveBeenCalled()
})

test('缺少本地绑定、同名其他专家、组件抛错和动态撤销均降级为概览', async () => {
  const other = mock(() => '其他专家私有内容')
  const { registry, readSkills } = await setup([
    {
      pluginId: 'remote',
      register(slots) {
        slots.register({
          name,
          id: 'remote/other/skills',
          label: '其他专家',
          component: other,
        })
      },
    },
  ])
  expect(container.querySelector('[role="tab"]')).toBeNull()
  expect(container.textContent).toContain('通用说明')
  let release = () => {}
  await act(async () => {
    release = registry.activate('custom', (slots) => {
      slots.register({
        name,
        id: 'custom/archive/test',
        order: -10,
        label: '本地标签',
        component: () => {
          throw new Error('组件异常')
        },
      })
    })
  })
  expect(find(active).textContent).toBe('概览')
  await click(detail)
  expect(caught).toHaveLength(1)
  expect(container.textContent).toContain('通用说明')
  expect(container.textContent).toContain('停止审批')
  await act(async () => release())
  expect(container.querySelector('[role="tab"]')).toBeNull()
  expect(other).not.toHaveBeenCalled()
  expect(readSkills).not.toHaveBeenCalled()
})

test('冲突不覆盖已激活的标签，错误注册者或畸形 ID 不能污染当前专家', async () => {
  const { registry, onConflict } = await setup([binding, binding])
  expect(onConflict).toHaveBeenCalled()
  expect(registry.entries(name)).toHaveLength(1)
  for (const id of [
    'skills',
    'wrong/archive/skills',
    'test/archive/skills/other',
    'test//skills',
    'test/archive/',
  ]) {
    expect(() =>
      registry.activate('test', (slots) => {
        slots.register({ name, id, label: '占位', component: () => null })
      }),
    ).toThrow()
  }
  await click(detail)
  expect(container.textContent).toContain('另一项技能')
})

test('冲突上报失败也回收已注册标签，局部降级到概览', async () => {
  const { registry, readSkills } = await setup([binding, binding], () => {
    throw new Error('无法上报')
  })
  expect(caught.length).toBeGreaterThan(0)
  expect(registry.entries(name)).toHaveLength(0)
  expect(container.querySelector('[role="tablist"]')).toBeNull()
  expect(container.textContent).toContain('通用说明')
  expect(container.textContent).toContain('停止审批')
  expect(readSkills).not.toHaveBeenCalled()
})
