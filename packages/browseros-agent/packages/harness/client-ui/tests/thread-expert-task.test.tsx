import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import type { ExpertRendererBinding } from '../src/expert-turn'
import { SlotRegistry } from '../src/slots'
import { createThreadExpertTask } from '../src/store/thread-expert-task'
import {
  ThreadExpertRenderers,
  ThreadExpertTaskPanel,
} from '../src/views/ThreadExpertTaskPanel'
import { answer, report, text, view } from './expert-result-fixture'
import { setupReactRoot } from './react-root'

const name = 'sidebar.expert-result'
let root: Root
let main: HTMLElement
let errors: unknown[]
setupReactRoot((next, container, caught) => {
  root = next
  main = container
  errors = caught
})
function setup() {
  const owner = new AbortController()
  const refresh = mock(() => {})
  const state = createThreadExpertTask(owner.signal, refresh)
  const registry = new SlotRegistry()
  const undeclare = registry.declare(name)
  const onConflict = mock(() => {})
  const render = (
    bindings: readonly ExpertRendererBinding[] = [report, answer],
  ) =>
    act(async () => {
      root.render(
        <StrictMode>
          <ThreadExpertRenderers.Provider
            value={{ registry, bindings, onConflict }}
          >
            <ThreadExpertTaskPanel source={state.source} />
          </ThreadExpertRenderers.Provider>
        </StrictMode>,
      )
    })
  return { owner, refresh, state, registry, undeclare, render }
}
function press(label: string) {
  const button = Array.from(main.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  )
  assert(button, label)
  return act(async () => button.click())
}
test('目录和历史按原版本挂载一种 Renderer，组件只能读取投影，撤权或重挂没有残留', async () => {
  const x = setup()
  x.state.show({ state: 'ready', view })
  await x.render()
  expect(main.querySelector('.expert-report-text')?.textContent).toContain(text)
  expect(main.querySelector('img,script,a')).toBeNull()
  expect(main.textContent).not.toContain('private-')
  expect(Object.keys(x.state.source.progress).sort()).toEqual([
    'getSnapshot',
    'subscribe',
  ])
  expect(Object.keys(x.state.source.result).sort()).toEqual([
    'getSnapshot',
    'subscribe',
  ])
  expect(x.registry.entries(name)).toHaveLength(1)
  await act(async () =>
    x.state.show({
      state: 'ready',
      view: {
        ...view,
        expertId: 'support',
        expertRevision: crypto.randomUUID(),
      },
    }),
  )
  expect(main.querySelector('blockquote')?.textContent).toBe(text)
  expect(x.registry.entries(name).map((item) => item.options.key)).toEqual([
    answer.key,
  ])
  expect(x.refresh).not.toHaveBeenCalled()
  await press('核对本地记录')
  expect(x.refresh).toHaveBeenCalledTimes(1)
  await act(async () => x.owner.abort())
  expect(main.textContent).not.toContain(text)
  expect(x.state.source.result.getSnapshot()).toBeUndefined()
  expect(x.registry.entries(name)).toHaveLength(0)
  await act(async () => x.state.show({ state: 'ready', view }))
  expect(main.textContent).not.toContain(text)
  x.undeclare()
})
test('缺失、Schema、版本、冲突及组件异常都保留纯文本和本地核对', async () => {
  const x = setup()
  x.state.show({ state: 'ready', view })
  for (const bindings of [
    [],
    [answer],
    [{ ...report, schemaVersion: 2 }],
    [{ ...report, expertRevision: crypto.randomUUID() }],
    [report, { ...answer, key: report.key }],
    [
      {
        ...report,
        component: () => {
          throw new Error('局部异常')
        },
      },
    ],
  ]) {
    await x.render(bindings)
    expect(main.querySelector('.expert-result-generic')?.textContent).toBe(text)
    expect(main.querySelector('script,img,a')).toBeNull()
    await press('核对本地记录')
  }
  expect(x.refresh).toHaveBeenCalledTimes(6)
  expect(errors.length).toBeGreaterThan(0)
  await act(async () => x.owner.abort())
  x.undeclare()
})
test('首次回执、最后有效查询和实际取消分开选择，不提供远端管理或审批动作', async () => {
  const x = setup()
  const taskId = crypto.randomUUID()
  const first = {
    kind: 'task' as const,
    source: 'external-agent-data' as const,
    taskId,
    state: 'working' as const,
    text: '最初',
  }
  const {
    expertId,
    expertRevision,
    clientRequestId,
    textDigest,
    threadId,
    turnId,
    acceptedSeq,
  } = view
  const target = {
    expertId,
    expertRevision,
    clientRequestId,
    textDigest,
    threadId,
    turnId,
    acceptedSeq,
    taskId,
  }
  assert(view.decision)
  const management = { threadId: 'private-control', turnId: 'private-cancel' }
  x.state.show({
    state: 'ready',
    view: { ...view, reply: first },
    remote: {
      ...target,
      version: 4,
      observedVersion: 4,
      phase: 'updated',
      latest: { ...first, text: '观察' },
      cancellation: {
        canRefresh: true,
        receipt: {
          ...management,
          expectedVersion: 4,
          version: 10,
          pending: null,
          status: 'completed',
          decision: { ...view.decision, ...management, decidedSeq: 13 },
          outcome: 'settled',
          observation: { ...first, text: '结算', state: 'canceled' },
        },
      },
    },
  })
  await x.render()
  expect(main.querySelector('.expert-report-text')?.textContent).toContain(
    '结算',
  )
  expect(
    main.querySelector('.expert-task-progress')?.getAttribute('data-state'),
  ).toBe('canceled')
  await press('远端查询')
  expect(main.querySelector('.expert-result')?.textContent).toContain(
    '回执当时 · 处理中',
  )
  expect(main.querySelector('.expert-task-progress')?.textContent).toContain(
    '远端任务 · 已取消',
  )
  expect(main.querySelector('.expert-report-text')?.textContent).toContain(
    '观察',
  )
  await press('首次回执')
  expect(main.querySelector('.expert-report-text')?.textContent).toContain(
    '最初',
  )
  expect(main.textContent).not.toMatch(
    /private-|刷新远端任务|取消远端任务|批准一次/,
  )
  expect(main.textContent).not.toContain(taskId)
  expect(x.refresh).not.toHaveBeenCalled()
  await act(async () => x.owner.abort())
  x.undeclare()
})
