import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import { act, StrictMode, useEffect } from 'react'
import type { Root } from 'react-dom/client'
import {
  createExpertTurn,
  ExpertAnswerText,
  type ExpertObservation,
  type ExpertRendererBinding,
  ExpertReportText,
  type ExpertTask,
  ExpertTurnPanel,
} from '../src/expert-turn'
import { type SlotProps, SlotRegistry } from '../src/slots'
import { answer, report, text, view } from './expert-result-fixture'
import { setupReactRoot } from './react-root'

const name = 'sidebar.expert-result'
type Props = SlotProps<typeof name>
let root: Root
let main: HTMLElement
let errors: unknown[]
setupReactRoot((next, container, caught) => {
  root = next
  main = container
  errors = caught
})
function button(label: string) {
  const element = Array.from(main.querySelectorAll('button')).find(
    (node) => node.textContent === label,
  )
  assert(element, label)
  return element
}
const body = () => main.querySelector('.expert-task-result')

function setup() {
  const registry = new SlotRegistry()
  const undeclare = registry.declare(name)
  const onConflict = mock((_error: unknown) => {})
  const control = mock(async () => {})
  const read = mock<ExpertTask['read']>(async () => ({ state: 'ready', view }))
  const task: ExpertTask = {
    accepted: true,
    key: 'profile-a/request',
    read,
    stop: control,
    answer: control,
    refreshTask: control,
    cancelTask: control,
    dismiss: control,
  }
  let offer: ((value: ExpertTask | null) => void) | undefined
  let listeners = 0
  const source = createExpertTurn((report) => {
    listeners++
    offer = report
    report(task)
    return () => {
      listeners--
      offer = undefined
    }
  })
  const render = (
    bindings: readonly ExpertRendererBinding[] = [report, answer],
  ) =>
    act(async () =>
      root.render(
        <StrictMode>
          <ExpertTurnPanel
            source={source}
            renderers={{ registry, bindings, onConflict }}
          />
        </StrictMode>,
      ),
    )
  const show = (phase: ExpertObservation, key = task.key) =>
    act(async () => offer?.({ ...task, key, read: async () => phase }))
  const change = (patch: Partial<ExpertTurnView>, key?: string) =>
    show({ state: 'ready', view: { ...view, ...patch } }, key)
  return {
    registry,
    source,
    onConflict,
    control,
    listeners: () => listeners,
    read,
    render,
    show,
    change,
    undeclare,
    hide: () => act(async () => offer?.(null)),
  }
}

test('两个本地 Renderer 各自仅挂载原专家的一个已验证版本，结果内容没有可执行语义', async () => {
  const p = setup()
  const observed = mock((props: Props) => <ExpertReportText {...props} />)
  const other = mock((props: Props) => <ExpertAnswerText {...props} />)
  await p.render([
    { ...report, component: observed },
    { ...answer, component: other },
  ])
  expect(p.listeners()).toBe(1)
  expect(Object.keys(p.source.result).sort()).toEqual([
    'getSnapshot',
    'subscribe',
  ])
  const snapshot = p.source.result.getSnapshot()
  assert(snapshot)
  expect(Object.isFrozen(snapshot)).toBe(true)
  const props = observed.mock.calls[0]?.[0]
  assert(props)
  expect(Object.keys(props)).toEqual(['result'])
  expect(props.result).toEqual({
    kind: 'message',
    schemaVersion: 1,
    text,
    source: 'external-agent-data',
    target: {
      expertId: view.expertId,
      expertRevision: view.expertRevision,
      origin: 'first',
      version: 22,
    },
  })
  expect(Object.isFrozen(props.result)).toBe(true)
  expect(Object.isFrozen(props.result.target)).toBe(true)
  expect(other).not.toHaveBeenCalled()
  expect(body()?.querySelector('.expert-report-text')?.textContent).toContain(
    '2 行',
  )
  expect(body()?.textContent).toContain(text)
  expect(body()?.querySelector('img,script,a')).toBeNull()
  expect(main.textContent).toContain('即时回复')
  expect(p.registry.entries(name).map((e) => e.options.key)).toEqual([
    report.key,
  ])
  await act(async () => button('宽行距').click())
  expect(body()?.querySelector('[data-spacious="true"]')).not.toBeNull()
  const calls = observed.mock.calls.length
  await p.change({ expertId: 'support' }, 'profile-a/second')
  expect(p.registry.entries(name).map((e) => e.options.key)).toEqual([
    answer.key,
  ])
  expect(observed).toHaveBeenCalledTimes(calls)
  expect(other).toHaveBeenCalled()
  expect(body()?.querySelector('blockquote')?.textContent).toBe(text)
  expect(body()?.querySelector('img,script,a')).toBeNull()
  expect(p.read).toHaveBeenCalledTimes(1)
  expect(p.control).not.toHaveBeenCalled()
  expect(errors).toHaveLength(0)
})

test('缺项、重名、多个候选、Schema 或固定版本不兼容只展示安全文本', async () => {
  const p = setup()
  const component = mock(() => null)
  const entry = { ...report, component }
  for (const bindings of [
    [],
    [answer],
    [{ ...entry, schemaVersion: 2 }],
    [{ ...entry, expertRevision: crypto.randomUUID() }],
    [entry, { ...entry, key: 'other' }],
    [entry, { ...answer, key: entry.key, component }],
    [{ ...entry, key: '' }],
  ]) {
    await p.render(bindings)
    expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
      text,
    )
    expect(body()?.querySelector('img,script,a')).toBeNull()
    expect(p.registry.entries(name)).toHaveLength(0)
  }
  expect(component).not.toHaveBeenCalled()
  expect(p.onConflict).toHaveBeenCalled()
  await p.render([{ ...report, expertRevision: view.expertRevision }])
  expect(body()?.querySelector('.expert-report-text')).not.toBeNull()
  await p.change({ expertRevision: crypto.randomUUID() })
  expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
    text,
  )
  expect(p.registry.entries(name)).toHaveLength(0)
  await p.change({ expertId: 'undeclared' })
  expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
    text,
  )
  expect(p.control).not.toHaveBeenCalled()
})

test('抢先注册相同 key、原专家和版本的占位项拿不到正文。声明撤回与重挂恢复原组件', async () => {
  const p = setup()
  const component = mock(() => null)
  const release = p.registry.activate('occupied', (slots) =>
    slots.register({
      name,
      key: report.key,
      schemaVersion: 1,
      component,
      target: {
        expertId: view.expertId,
        expertRevision: view.expertRevision,
        origin: 'first',
        version: view.throughSeq,
      },
    }),
  )
  await p.render()
  expect(component).not.toHaveBeenCalled()
  expect(p.onConflict).toHaveBeenCalled()
  expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
    text,
  )
  await act(async () => release())
  await p.render([{ ...report }])
  expect(body()?.querySelector('.expert-report-text')).not.toBeNull()
  await act(async () => p.undeclare())
  expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
    text,
  )
  expect(p.registry.entries(name)).toHaveLength(0)
  await act(async () => {
    p.registry.declare(name)
  })
  expect(p.registry.entries(name)).toHaveLength(1)
  expect(body()?.querySelector('.expert-report-text')).not.toBeNull()
  expect(component).not.toHaveBeenCalled()
})

test('渲染器异常与暂停均只回退本项，Shell 可继续核对，卸载后按同 key 恢复', async () => {
  const p = setup()
  const broken = {
    ...report,
    component() {
      throw new Error('external renderer error')
    },
  }
  await p.render([broken])
  expect(errors.length).toBeGreaterThan(0)
  expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
    text,
  )
  expect(main.textContent).not.toContain('external renderer error')
  expect(button('移除本地记录').disabled).toBe(false)
  await act(async () => button('核对原任务').click())
  expect(p.read).toHaveBeenCalledTimes(2)
  const loading = new Promise<never>(() => {})
  await p.render([
    {
      ...report,
      component() {
        throw loading
      },
    },
  ])
  expect(body()?.querySelector('.expert-result-generic')?.textContent).toBe(
    text,
  )
  await p.render()
  expect(body()?.querySelector('.expert-report-text')).not.toBeNull()
  expect(p.control).not.toHaveBeenCalled()
})

test('重挂与 Profile、会话替换清空本地状态，切换后迟到回执和旧控件失效', async () => {
  const p = setup()
  let live = 0
  function Scoped(props: Props) {
    useEffect(() => {
      live++
      return () => {
        live--
      }
    }, [])
    return <ExpertReportText {...props} />
  }
  const bindings = [{ ...report, component: Scoped }]
  for (let i = 0; i < 4; i++) {
    await p.render(bindings)
    expect(live).toBe(1)
    expect(p.listeners()).toBe(1)
    expect(p.registry.entries(name)).toHaveLength(1)
    await act(async () => button('宽行距').click())
    expect(body()?.querySelector('[data-spacious="true"]')).not.toBeNull()
    await p.change({}, 'profile-b/request')
    expect(body()?.querySelector('[data-spacious="false"]')).not.toBeNull()
    await p.change({}, 'profile-b/new-thread')
    expect(p.registry.entries(name)).toHaveLength(1)
    await act(async () => root.render(null))
    expect(live).toBe(0)
    expect(p.registry.entries(name)).toHaveLength(0)
    expect(p.listeners()).toBe(0)
    expect(p.source.result.getSnapshot()).toBeUndefined()
  }
  await p.render(bindings)
  const old = button('移除本地记录')
  const late = Promise.withResolvers<ExpertObservation>()
  p.read.mockImplementationOnce(async (_signal, reconnect) => {
    reconnect()
    return late.promise
  })
  await act(async () => button('核对原任务').click())
  expect(body()).toBeNull()
  expect(live).toBe(0)
  await p.show({ state: 'stale' }, 'profile-c/thread')
  expect(p.read.mock.calls.at(-1)?.[0].aborted).toBe(true)
  await act(async () => {
    late.resolve({ state: 'ready', view })
    old.click()
  })
  expect(main.textContent).toContain('权限已失效')
  expect(main.textContent).not.toContain('停止本地执行')
  expect(main.textContent).not.toContain(text)
  expect(p.source.result.getSnapshot()).toBeUndefined()
  expect(p.registry.entries(name)).toHaveLength(0)
  await p.show({ state: 'hidden' })
  expect(main.textContent).toBe('')
  await p.change({})
  expect(live).toBe(1)
  await p.hide()
  expect(live).toBe(0)
  expect(p.control).not.toHaveBeenCalled()
})

test('未批准、未确认、越界、错来源、额外字段以及错序号不投递结果', async () => {
  const p = setup()
  await p.render()
  const source = p.source.result
  const message = {
    kind: 'message',
    text,
    source: 'external-agent-data',
  } as const
  assert(view.decision)
  for (const invalid of [
    { decision: null },
    { decision: { ...view.decision, decision: 'reject' as const } },
    { throughSeq: 8 },
    { reply: { kind: 'unconfirmed' as const } },
    { reply: { ...message, text: '字'.repeat(2049) } },
    {
      reply: {
        ...message,
        source: 'model-output',
      } as unknown as typeof message,
    },
    { reply: { ...message, renderer: 'support.answer' } },
    { reply: { ...message, schemaVersion: 1 } },
    { reply: { ...message, text: '  ' } },
  ]) {
    await p.change(invalid)
    expect(body()).toBeNull()
    expect(source.getSnapshot()).toBeUndefined()
    expect(p.registry.entries(name)).toHaveLength(0)
  }
  await p.change({ reply: { ...message, text: '报'.repeat(2048) } })
  expect(source.getSnapshot()?.[0]?.text).toHaveLength(2048)
  expect(p.control).not.toHaveBeenCalled()
})

test('旧代订阅在新挂载后迟到时不能清空、恢复或替换新结果', async () => {
  const handlers: ((task: ExpertTask | null) => void)[] = []
  const read = mock<ExpertTask['read']>(async () => ({ state: 'ready', view }))
  const control = mock(async () => {})
  const task: ExpertTask = {
    key: 'original',
    accepted: true,
    read,
    answer: control,
    stop: control,
    dismiss: control,
  }
  const source = createExpertTurn((offer) => {
    handlers.push(offer)
    offer(task)
    return () => {}
  })
  const mount = () =>
    act(async () => root.render(<ExpertTurnPanel source={source} />))
  await mount()
  const stale = handlers[0]
  assert(stale)
  await act(async () => root.render(null))
  await mount()
  const original = source.result.getSnapshot()
  assert(original)
  await act(async () => {
    stale(null)
    stale({ ...task, key: 'other' })
  })
  expect(source.result.getSnapshot()).toBe(original)
  expect(read).toHaveBeenCalledTimes(2)
  expect(control).not.toHaveBeenCalled()
})
