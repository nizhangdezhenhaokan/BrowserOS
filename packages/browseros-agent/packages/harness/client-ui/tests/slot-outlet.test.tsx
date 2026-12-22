import { expect, mock, test } from 'bun:test'
import { act, lazy, StrictMode, useEffect, useLayoutEffect } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserTurnProgress,
  createBrowserTurnProgress,
  type ReadBrowserTurn,
} from '../src/browser-progress'
import {
  type SlotName,
  SlotOutlet,
  type SlotProps,
  SlotRegistry,
} from '../src/slots'
import {
  createWorkspaceTaskProgress,
  type ObserveWorkspaceTask,
  WorkspaceTaskProgress,
} from '../src/workspace-progress'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
let caught: unknown[]
setupReactRoot((next, main, errors) => {
  root = next
  container = main
  caught = errors
})

const name = 'sidebar.header'
const openToolsAndSkills = mock(() => {})
const ownerProps = { openToolsAndSkills }

class ObservedRegistry extends SlotRegistry {
  subscriptions = 0
  override subscribe(key: SlotName, listener: () => void) {
    this.subscriptions++
    const unsubscribe = super.subscribe(key, listener)
    return () => {
      this.subscriptions--
      unsubscribe()
    }
  }
}

test('加载中的贡献独立等待，StrictMode 卸载后才完成的加载不会重新挂载', async () => {
  const registry = new ObservedRegistry()
  const loaded = mock(() => '迟到')
  let finish!: () => void
  const ready = new Promise<void>((resolve) => {
    finish = resolve
  })
  const Pending = lazy(async () => {
    await ready
    return { default: loaded }
  })
  const conflict = mock(() => {})
  function Shell() {
    useLayoutEffect(() => registry.declare(name), [])
    useLayoutEffect(
      () =>
        registry.activate('plugin', (slots) => {
          slots.inject(
            { name, id: 'lazy', component: () => <Pending /> },
            conflict,
          )
          slots.register({ name, id: 'ready', component: () => '可用' })
        }),
      [],
    )
    return (
      <SlotOutlet
        name={name}
        registry={registry}
        ownerProps={ownerProps}
        fallback="加载中"
      />
    )
  }
  await act(async () => {
    root.render(
      <StrictMode>
        <Shell />
      </StrictMode>,
    )
  })
  expect(container.textContent).toBe('加载中可用')
  expect(registry.entries(name)).toHaveLength(2)
  await act(() => root.render(null))
  await act(async () => finish())
  expect(registry.subscriptions).toBe(0)
  expect(registry.entries(name)).toHaveLength(0)
  registry.declare(name)
  expect(registry.entries(name)).toHaveLength(0)
  expect(conflict).not.toHaveBeenCalled()
  expect(loaded).not.toHaveBeenCalled()
})

test('严格模式下切换会话和 Shell 实例，仅保留当前组件与当前订阅', async () => {
  const a = new ObservedRegistry()
  const b = new ObservedRegistry()
  const live = new Set<symbol>()
  let mounts = 0
  function Item() {
    useEffect(() => {
      const token = Symbol()
      mounts++
      live.add(token)
      return () => {
        live.delete(token)
      }
    }, [])
    return '入口'
  }
  for (const registry of [a, b]) {
    registry.declare(name)
    registry.activate('tools', (slots) =>
      slots.register({ name, id: 'one', component: Item }),
    )
  }
  const show = (registry: SlotRegistry, thread: string) =>
    act(async () => {
      root.render(
        <StrictMode>
          <SlotOutlet
            key={thread}
            name={name}
            registry={registry}
            ownerProps={ownerProps}
          />
        </StrictMode>,
      )
    })
  await show(a, '1')
  const initial = mounts
  expect(live.size).toBe(1)
  await show(a, '1')
  expect(mounts).toBe(initial)
  await show(a, '2')
  expect(mounts).toBeGreaterThan(initial)
  expect(a.subscriptions).toBe(1)
  await show(b, '2')
  expect(a.subscriptions).toBe(0)
  expect(b.subscriptions).toBe(1)
  expect(live.size).toBe(1)
  expect(container.textContent).toBe('入口')
  await act(() => root.render(null))
  expect(b.subscriptions).toBe(0)
  expect(live.size).toBe(0)
  expect(caught).toEqual([])
})

test('异常只影响原贡献，其他入口和 Shell 控制可点击，同 id 重挂恢复', async () => {
  const registry = new SlotRegistry()
  const close = registry.declare(name)
  const error = new Error('broken')
  const send = mock(() => {})
  const stop = mock(() => {})
  const approve = mock(() => {})
  const unload = registry.activate('plugin', (slots) => {
    slots.register({
      name,
      id: 'bad',
      component: () => {
        throw error
      },
    })
  })
  registry.activate('tools', (slots) => {
    slots.register({
      name,
      id: 'tools',
      order: -1,
      component: (props: SlotProps<typeof name>) => {
        expect(Object.keys(props)).toEqual(['openToolsAndSkills'])
        return (
          <button type="button" onClick={props.openToolsAndSkills}>
            工具
          </button>
        )
      },
    })
  })
  await act(async () => {
    root.render(
      <>
        <SlotOutlet
          registry={registry}
          name={name}
          ownerProps={ownerProps}
          fallback="不可用"
        />
        <button type="button" onClick={send}>
          发送
        </button>
        <button type="button" onClick={stop}>
          停止
        </button>
        <button type="button" onClick={approve}>
          审批
        </button>
      </>,
    )
  })
  expect(caught).toEqual([error])
  expect(container.textContent).toBe('工具不可用发送停止审批')
  await act(() => {
    for (const button of container.querySelectorAll('button')) button.click()
  })
  for (const callback of [openToolsAndSkills, send, stop, approve])
    expect(callback).toHaveBeenCalledTimes(1)
  await act(async () => {
    unload()
    registry.activate('plugin', (slots) =>
      slots.register({ name, id: 'bad', component: () => '已恢复' }),
    )
  })
  expect(container.textContent).toBe('工具已恢复发送停止审批')
  await act(async () => close())
  expect(container.textContent).toBe('不可用发送停止审批')
  await act(() => root.render(null))
  expect(stop).toHaveBeenCalledTimes(1)
  expect(approve).toHaveBeenCalledTimes(1)
})

test('key 和 schemaVersion 必须同时匹配，缺失、版本不符或加载失败回退', async () => {
  const registry = new SlotRegistry()
  const name = 'sidebar.expert-result'
  registry.declare(name)
  const target = Object.freeze({
    expertId: 'reports',
    expertRevision: crypto.randomUUID(),
    origin: 'first' as const,
    version: 5,
  })
  const result = {
    target,
    schemaVersion: 1,
    kind: 'message',
    source: 'external-agent-data',
    text: '原文',
  } as const
  const render = mock(() => '专用视图')
  const unload = registry.activate('report', (slots) => {
    slots.register({
      name,
      key: 'report',
      schemaVersion: 1,
      target,
      component: render,
    })
    slots.register({
      name,
      key: 'broken',
      target,
      schemaVersion: 1,
      component: () => {
        throw new Error('failed')
      },
    })
  })
  const show = (
    entryKey: string,
    schemaVersion: number,
    boundTarget: typeof target = target,
  ) =>
    act(async () => {
      root.render(
        <SlotOutlet
          registry={registry}
          name={name}
          entryKey={entryKey}
          ownerProps={{ result: { ...result, target: boundTarget } }}
          schemaVersion={schemaVersion}
          fallback="通用视图"
        />,
      )
    })
  await show('other', 1)
  expect(container.textContent).toBe('通用视图')
  await show('report', 1, { ...target })
  expect(container.textContent).toBe('通用视图')
  await show('report', 2)
  expect(container.textContent).toBe('通用视图')
  expect(render).not.toHaveBeenCalled()
  await show('broken', 1)
  expect(caught).toHaveLength(1)
  expect(container.textContent).toBe('通用视图')
  await show('report', 1)
  expect(container.textContent).toBe('专用视图')
  await act(async () => unload())
  expect(container.textContent).toBe('通用视图')
})

test('进度贡献只在原任务完成后展示预览，切换会话及撤销贡献释放观察和正文', async () => {
  const registry = new ObservedRegistry()
  const name = 'sidebar.task-progress'
  registry.declare(name)
  const unload = registry.activate('workspace', (slots) =>
    slots.register({
      name,
      id: 'read',
      component: () => (
        <WorkspaceTaskProgress workspaceProgress={workspaceProgress} />
      ),
    }),
  )
  const observe = mock<ObserveWorkspaceTask>(async () => {})
  let watches = 0
  const workspaceProgress = createWorkspaceTaskProgress((offer) => {
    watches++
    offer(observe)
    return () => {
      watches--
    }
  })
  const show = (thread: string) =>
    act(async () => {
      root.render(
        <StrictMode>
          <SlotOutlet key={thread} name={name} registry={registry} />
        </StrictMode>,
      )
    })
  const click = (label: string) =>
    act(async () => {
      const button = [...container.querySelectorAll('button')].find(
        (item) => item.textContent === label,
      )
      if (!button) throw new Error(label)
      button.click()
    })
  const entry = '查看上次工作区读取'
  await show('original')
  expect(watches).toBe(1)
  expect(observe).not.toHaveBeenCalled()
  await click(entry)
  expect(container.textContent).toBe('工作区读取 · 查询中收起')
  await act(async () => {
    observe.mock.calls[0]?.[1]({ status: 'waiting_approval', throughSeq: 5 })
  })
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    '工作区读取 · 等待批准',
  )
  expect(container.querySelectorAll('button')).toHaveLength(1)
  await act(async () => observe.mock.calls[0]?.[2]('disconnected'))
  expect(container.textContent).toBe('工作区读取 · 连接已断开重新连接收起')
  await click('重新连接')
  await act(async () => {
    observe.mock.calls[1]?.[1]({ status: 'running', throughSeq: 6 })
  })
  expect(container.textContent).toBe('工作区读取 · 读取中收起')
  await click('收起')
  expect(observe.mock.calls[1]?.[0].aborted).toBe(true)
  await click(entry)
  await show('next')
  expect(watches).toBe(1)
  expect(observe.mock.calls[2]?.[0].aborted).toBe(true)
  await act(async () => {
    observe.mock.calls[2]?.[1]({ status: 'completed', throughSeq: 19 })
  })
  expect(container.textContent).toBe(entry)
  await click(entry)
  const read = mock(async (invalidated: AbortSignal) => ({
    text: '原文',
    bytes: 6,
    omittedBytes: 0,
    invalidated,
  }))
  await act(async () => {
    observe.mock.calls[3]?.[1]({ status: 'completed', throughSeq: 19 }, read)
  })
  expect(observe.mock.calls[3]?.[0].aborted).toBe(true)
  expect(container.textContent).toBe('工作区读取 · 已完成查看结果收起')
  expect(read).not.toHaveBeenCalled()
  await click('查看结果')
  expect(container.textContent).toContain('原文')
  await show('third')
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  expect(container.textContent).toBe(entry)
  await click(entry)
  await act(async () => {
    observe.mock.calls[4]?.[1]({ status: 'completed', throughSeq: 19 }, read)
  })
  await click('查看结果')
  await act(async () => unload())
  expect(read.mock.calls[1]?.[0].aborted).toBe(true)
  expect(watches).toBe(0)
  expect(container.textContent).toBe('')
  expect(caught).toEqual([])
})

test('网页摘要与工作区各自绑定，待批优先且互不接收其他组件的动作', async () => {
  const registry = new ObservedRegistry()
  const name = 'sidebar.task-progress'
  registry.declare(name)
  const observe = mock<ObserveWorkspaceTask>(async () => {})
  const workspaceProgress = createWorkspaceTaskProgress((offer) => {
    offer(observe)
    return () => {}
  })
  const read = mock<ReadBrowserTurn>(async () => ({
    status: 'running',
    throughSeq: 4,
    approvalExpiresAt: Date.now() + 60_000,
  }))
  const progress = createBrowserTurnProgress((offer) => {
    offer(read)
    return () => {}
  })
  const workspace = registry.activate('workspace', (slots) =>
    slots.register({
      name,
      id: 'workspace',
      component: () => (
        <WorkspaceTaskProgress workspaceProgress={workspaceProgress} />
      ),
    }),
  )
  const inputs: object[] = []
  const browser = registry.activate('browser', (slots) =>
    slots.register({
      name,
      id: 'browser',
      component(props) {
        inputs.push(props)
        return <BrowserTurnProgress progress={progress} />
      },
    }),
  )
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent === label,
      )
      if (!button) throw new Error(label)
      button.click()
    })
  await act(async () => {
    root.render(
      <StrictMode>
        <SlotOutlet registry={registry} name={name} />
      </StrictMode>,
    )
  })
  expect(container.textContent).toBe('查看上次工作区读取查看上次网页摘要')
  expect(read).not.toHaveBeenCalled()
  await click('查看上次网页摘要')
  expect(observe).not.toHaveBeenCalled()
  const row = () => container.querySelector('.browser-turn-progress')
  expect(row()?.textContent).toBe('网页摘要 · 等待审批刷新收起')
  expect(row()?.getAttribute('data-state')).toBe('running')
  expect(
    row()?.querySelector('[data-state="warning"]')?.getAttribute('aria-hidden'),
  ).toBe('true')
  read.mockRejectedValueOnce(new Error('敏感信息'))
  await click('刷新')
  expect(row()?.textContent).toBe('网页摘要 · 暂时无法查询重试收起')
  read.mockResolvedValueOnce({
    status: 'running',
    throughSeq: 4,
    approvalExpiresAt: null,
  })
  await click('重试')
  expect(row()?.textContent).toBe('网页摘要 · 运行中刷新收起')
  expect(row()?.querySelectorAll('svg rect')).toHaveLength(8)
  await click('查看上次工作区读取')
  expect(observe).toHaveBeenCalledTimes(1)
  const readSummary = mock(async () => '仅网页摘要可见')
  read.mockResolvedValueOnce({
    status: 'completed',
    throughSeq: 12,
    approvalExpiresAt: null,
    readSummary,
  })
  await click('刷新')
  expect(row()?.textContent).toBe('网页摘要 · 任务已结束查看摘要收起')
  expect(readSummary).not.toHaveBeenCalled()
  await click('查看摘要')
  expect(row()?.querySelector('.browser-turn-summary')?.textContent).toBe(
    '仅网页摘要可见',
  )
  expect(readSummary).toHaveBeenCalledTimes(1)
  expect(
    container.querySelector('.workspace-task-progress')?.textContent,
  ).not.toContain('仅网页摘要可见')
  expect(inputs.length).toBeGreaterThan(0)
  expect(inputs.every((props) => Object.keys(props).length === 0)).toBe(true)
  await act(async () => browser())
  expect(progress.getSnapshot().state).toBe('hidden')
  expect(container.textContent).not.toContain('仅网页摘要可见')
  expect(observe.mock.calls[0]?.[0].aborted).toBe(false)
  expect(container.textContent).toBe('工作区读取 · 查询中收起')
  await act(async () => workspace())
  expect(observe.mock.calls[0]?.[0].aborted).toBe(true)
  expect(container.textContent).toBe('')
  expect(caught).toEqual([])
})
