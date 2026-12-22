import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { AgentListPanel, type AgentListSnapshot } from '../src/agent-list'
import {
  createExpertTurn,
  type ExpertComposerActions,
  ExpertComposerShell,
  type ExpertObservation,
  type ExpertTask,
  ExpertTurnPanel,
} from '../src/expert-turn'
import { SlotOutlet, SlotRegistry } from '../src/slots'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((next, container) => {
  root = next
  main = container
})
const expert = {
  expertId: 'one',
  expertRevision: crypto.randomUUID(),
  name: '远端甲',
  description: '仅文本',
  skillNames: [],
  protocolBinding: 'JSONRPC' as const,
  streaming: false,
}
const result: AgentListSnapshot = {
  scope: 'one',
  directory: {
    catalogRevision: 1,
    expertTextTasks: true,
    builtins: [],
    experts: [
      expert,
      {
        ...expert,
        expertId: 'two',
        name: '远端乙',
        protocolBinding: 'HTTP+JSON',
      },
    ],
  },
}
function find(selector: string) {
  const node = main.querySelector<HTMLElement>(selector)
  assert(node, selector)
  return node
}
function button(label: string) {
  const node = Array.from(main.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === label,
  )
  assert(node, label)
  return node
}
async function choose() {
  await act(async () => find('[data-disclosure-row]').click())
  await act(async () => find('[aria-label="A2A 专家"] button').click())
}
async function edit(value: string) {
  await act(async () => {
    const input = find('.expert-text-composer input') as HTMLInputElement
    input.value = value
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
function mountComposer(actions: ExpertComposerActions) {
  const slots = new SlotRegistry()
  slots.declare('sidebar.agent-list')
  const read = async () => result
  slots.activate('local', (registrar) =>
    registrar.register({
      name: 'sidebar.agent-list',
      id: 'directory',
      component: () => <AgentListPanel read={read} onOpen={() => false} />,
    }),
  )
  return act(async () =>
    root.render(
      <StrictMode>
        <ExpertComposerShell value={actions}>
          <SlotOutlet name="sidebar.agent-list" registry={slots} />
        </ExpertComposerShell>
      </StrictMode>,
    ),
  )
}

test('真实目录 Slot 只在原 JSONRPC 专家授权后提供输入，未发布技能也可以提交，Enter 避开输入法且防重', async () => {
  const available = mock<ExpertComposerActions['available']>(async () => true)
  const submitted = Promise.withResolvers<'started'>()
  const submit = mock<ExpertComposerActions['submit']>(() => submitted.promise)
  await mountComposer({ available, submit })
  expect(available).not.toHaveBeenCalled()
  await choose()
  expect(available).toHaveBeenCalledTimes(1)
  const selected = available.mock.calls[0]?.[0]
  assert(selected)
  expect(selected.isCurrent()).toBe(true)
  await edit('   ')
  expect(button('提交任务').disabled).toBe(true)
  await edit('中'.repeat(1366))
  expect(button('提交任务').disabled).toBe(true)
  await edit(' 按原样转交 ')
  const input = find('.expert-text-composer input')
  function enter(isComposing: boolean) {
    const event = Object.assign(
      new window.Event('keydown', { bubbles: true, cancelable: true }),
      { key: 'Enter', isComposing },
    )
    input.dispatchEvent(event)
  }
  await act(async () => enter(true))
  expect(submit).not.toHaveBeenCalled()
  await act(async () => {
    enter(false)
    enter(false)
  })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit.mock.calls[0]?.[1]).toBe(' 按原样转交 ')
  expect(button('提交中…').disabled).toBe(true)
  await act(async () => submitted.resolve('started'))
  expect(selected.isCurrent()).toBe(false)
  expect(main.querySelector('input')).toBeNull()
})

test('切换专家撤销旧授权检查，HTTP 或未授权专家隐藏入口', async () => {
  const delayed = Promise.withResolvers<boolean>()
  const available = mock<ExpertComposerActions['available']>(
    () => delayed.promise,
  )
  await mountComposer({ available, submit: async () => 'occupied' })
  await choose()
  await act(async () =>
    find('[aria-label="A2A 专家"] button:last-child').click(),
  )
  await act(async () => delayed.resolve(true))
  expect(available).toHaveBeenCalledTimes(1)
  expect(available.mock.calls[0]?.[1].aborted).toBe(true)
  expect(available.mock.calls[0]?.[0].isCurrent()).toBe(false)
  expect(main.querySelector('input')).toBeNull()
  await act(async () => root.render(null))
  await mountComposer({
    available: async () => false,
    submit: async () => 'started',
  })
  await choose()
  expect(main.querySelector('input')).toBeNull()
})

const text = '原始 <script> 文字'
function pendingView(): ExpertTurnView {
  const ids = { threadId: 'thread', turnId: 'turn' }
  const now = Date.now()
  return {
    ...ids,
    clientRequestId: 'request',
    expertId: expert.expertId,
    expertRevision: expert.expertRevision,
    textDigest: 'a'.repeat(64),
    status: 'running',
    acceptedSeq: 2,
    throughSeq: 6,
    approvalText: text,
    decision: null,
    reply: null,
    pending: {
      ...ids,
      toolName: 'call_expert_agent',
      profileId: 'profile',
      requestedAt: now,
      expiresAt: now + 60000,
      approvalId: 'approval',
      invocationId: 'invoke',
      policyRevision: '1',
      argumentsSummary: '仅一条',
      argumentsDigest: 'original',
      reason: '授权一次',
      resourceScopeSummary: '甲',
    },
  }
}
function prepare() {
  let view = pendingView()
  let report: ((task: ExpertTask | null) => void) | undefined
  const answer = mock<ExpertTask['answer']>(async (pending, decision) => {
    view = {
      ...view,
      pending: null,
      approvalText: null,
      status: decision === 'reject' ? 'failed' : 'completed',
      throughSeq: 8,
      decision: {
        decision,
        status: 'recorded',
        threadId: 'thread',
        turnId: 'turn',
        approvalId: pending.approvalId,
        invocationId: pending.invocationId,
        decidedSeq: 7,
        decidedAt: Date.now(),
      },
      reply:
        decision === 'reject'
          ? null
          : {
              kind: 'task',
              text: '回复 <img src=x>',
              state: 'submitted',
              taskId: crypto.randomUUID(),
              source: 'external-agent-data',
            },
    }
  })
  const read = mock<ExpertTask['read']>(async () => ({ state: 'ready', view }))
  const stop = mock(async () => {})
  const dismiss = mock(async () => {})
  const task: ExpertTask = {
    key: 'original',
    accepted: true,
    answer,
    read,
    stop,
    dismiss,
  }
  const source = createExpertTurn((offer) => {
    report = offer
    offer(task)
    return () => {
      report = undefined
    }
  })
  const render = () =>
    act(async () =>
      root.render(
        <StrictMode>
          <ExpertTurnPanel source={source} />
        </StrictMode>,
      ),
    )
  return {
    render,
    source,
    answer,
    read,
    stop,
    dismiss,
    report: (next: ExpertTask | null) => report?.(next),
    task,
  }
}
for (const decision of ['approve_once', 'reject'] as const) {
  test(`Shell 独立显示原文与 ${decision} 决定，重挂只读，外部文本不执行`, async () => {
    const { render, answer, read, stop } = prepare()
    await render()
    expect(main.textContent).toContain(text)
    expect(main.querySelector('script')).toBeNull()
    const action = button(decision === 'reject' ? '拒绝' : '批准一次')
    await act(async () => {
      action.click()
      action.click()
    })
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer.mock.calls[0]?.[1]).toBe(decision)
    expect(main.textContent).not.toContain('将发送的原文')
    expect(main.textContent).toContain(
      decision === 'reject' ? '已拒绝' : '远端任务 · 已提交',
    )
    if (decision === 'approve_once') {
      expect(main.textContent).toContain('回复 <img src=x>')
      expect(main.querySelector('img')).toBeNull()
    }
    await act(async () => root.render(null))
    await render()
    expect(read).toHaveBeenCalledTimes(3)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  })
}
test('卸载、替换和撤权立即释放查询，迟到原文和按钮不再生效', async () => {
  const { render, source, answer, read, stop, report, task } = prepare()
  await render()
  const shown = source.getSnapshot()
  assert(shown)
  const late = Promise.withResolvers<ExpertObservation>()
  read.mockImplementationOnce(() => late.promise)
  await act(async () => source.check(shown))
  await act(async () =>
    report({ ...task, key: 'other', read: async () => ({ state: 'stale' }) }),
  )
  expect(read.mock.calls.at(-1)?.[0].aborted).toBe(true)
  await act(async () => late.resolve({ state: 'ready', view: pendingView() }))
  await act(async () => {
    await source.answer(shown, 'approve_once')
    await source.stop(shown)
  })
  expect(main.textContent).toContain('权限已失效')
  expect(main.textContent).not.toContain(text)
  expect(answer).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  await act(async () => report(null))
  expect(main.textContent).toBe('')
})
