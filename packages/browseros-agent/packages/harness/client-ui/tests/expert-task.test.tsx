import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type {
  ExpertCancellation,
  ExpertTaskView,
} from '@browseros/harness-protocol/app/expert-task'
import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createExpertTurn,
  type ExpertTask,
  ExpertTaskProgress,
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

const original = {
  expertId: 'reports',
  expertRevision: crypto.randomUUID(),
  threadId: 't',
  turnId: 'r',
  clientRequestId: 'request',
  textDigest: 'a'.repeat(64),
  acceptedSeq: 2,
}
const target = { ...original, taskId: crypto.randomUUID() }
const first = {
  taskId: target.taskId,
  kind: 'task',
  state: 'submitted',
  text: '原回执',
  source: 'external-agent-data',
} as const
const view: ExpertTurnView = {
  ...original,
  status: 'completed',
  approvalText: null,
  pending: null,
  decision: {
    threadId: 't',
    turnId: 'r',
    approvalId: 'a',
    invocationId: 'i',
    decision: 'approve_once',
    status: 'recorded',
    decidedSeq: 6,
    decidedAt: 10,
  },
  throughSeq: 10,
  reply: first,
}
const initial: ExpertTaskView = {
  ...target,
  version: 0,
  phase: 'initial',
  observedVersion: 0,
  latest: null,
}
const working: ExpertTaskView = {
  ...target,
  version: 3,
  phase: 'updated',
  observedVersion: 3,
  latest: { ...first, state: 'working', text: '<script>外部</script>' },
}
function button(text: string) {
  const node = Array.from(main.querySelectorAll('button')).find(
    (button) => button.textContent === text,
  )
  assert(node, text)
  return node
}
function prepare() {
  let remote: ExpertTaskView | 'unavailable' = initial
  let listeners = 0
  const refreshTask = mock(async () => {
    remote = working
  })
  const read = mock<ExpertTask['read']>(async () => ({
    state: 'ready',
    view,
    remote,
  }))
  const cancelTask = mock<NonNullable<ExpertTask['cancelTask']>>(async () => {})
  const task: ExpertTask = {
    cancelTask,
    key: 'key',
    accepted: true,
    read,
    refreshTask,
    answer: async () => {},
    stop: async () => {},
    dismiss: async () => {},
  }
  let offer: ((task: ExpertTask | null) => void) | undefined
  const source = createExpertTurn((subscribe) => {
    listeners++
    offer = subscribe
    subscribe(task)
    return () => {
      listeners--
      offer = undefined
    }
  })
  const slots = new SlotRegistry()
  const close = slots.declare('sidebar.task-progress')
  const register = () =>
    slots.activate('reader', (api) =>
      api.register({
        name: 'sidebar.task-progress',
        id: 'expert-task',
        component: () => <ExpertTaskProgress source={source.progress} />,
      }),
    )
  const render = () =>
    act(async () =>
      root.render(
        <StrictMode>
          <ExpertTurnPanel source={source} />
          <SlotOutlet name="sidebar.task-progress" registry={slots} />
        </StrictMode>,
      ),
    )
  return {
    source,
    read,
    cancelTask,
    refreshTask,
    render,
    close,
    register,
    listeners: () => listeners,
    notify: (value: typeof remote) => {
      remote = value
      offer?.({ ...task })
    },
    hide: () => offer?.(null),
  }
}

test('首次 Task 已终结时保留真实进度和唯一正文，不能被后续管理观察改写', async () => {
  const p = prepare()
  p.register()
  const done = { ...view, reply: { ...first, state: 'completed' as const } }
  p.read.mockResolvedValue({ state: 'ready', view: done, remote: initial })
  await p.render()
  expect(p.source.progress.getSnapshot()).toMatchObject({
    state: 'completed',
    terminal: true,
  })
  expect(main.textContent).not.toContain('暂时无法读取')
  expect(main.textContent).not.toContain('刷新远端任务')
  expect(main.textContent).not.toContain('取消远端任务')
  p.read.mockResolvedValue({ state: 'ready', view: done, remote: working })
  await act(async () => p.notify(working))
  expect(p.source.result.getSnapshot()?.map((item) => item.text)).toEqual([
    first.text,
  ])
  expect(main.textContent).not.toContain('处理中')
  expect(p.cancelTask).not.toHaveBeenCalled()
  expect(p.refreshTask).not.toHaveBeenCalled()
})

test('快照区分首次回执和同一管理线程的最近观察，查询失败、未确认与空结算均保留历史', async () => {
  const p = prepare()
  await p.render()
  const { result, progress } = p.source
  const read = () =>
    result
      .getSnapshot()
      ?.map(({ target, text }) => [target.origin, target.version, text])
  const original = ['first', view.throughSeq, first.text]
  assert(working.latest)
  const verified = ['query', working.observedVersion, working.latest.text]
  expect(read()).toEqual([original])
  await act(async () => p.notify({ ...working, version: 8, phase: 'failed' }))
  expect(read()).toEqual([verified, original])
  expect(JSON.stringify(progress.getSnapshot())).not.toContain(
    working.latest.text,
  )
  const settled = {
    ...cancellation,
    decision: approved,
    pending: null,
    status: 'completed',
    outcome: 'settled',
    observation: { ...first, state: 'working', text: '已提交取消' },
  } as const
  await act(async () =>
    p.notify(
      snapshot({
        ...settled,
        status: 'interrupted',
        outcome: 'unconfirmed',
        observation: null,
      }),
    ),
  )
  expect(read()).toEqual([verified, original])
  await act(async () => p.notify(snapshot(settled)))
  const canceled = ['cancel', settled.version, settled.observation.text]
  expect(read()).toEqual([canceled, verified, original])
  expect(main.textContent).toContain('已提交取消')
  expect(main.textContent?.split('已提交取消')).toHaveLength(2)
  await act(async () =>
    p.notify({
      ...snapshot(settled),
      version: 20,
      observedVersion: 20,
      latest: { ...first, state: 'completed', text: '已完成' },
    }),
  )
  expect(read()).toEqual([['query', 20, '已完成'], canceled, original])
  expect(main.querySelector('.expert-task-result')?.textContent).toBe('已完成')
  await act(async () =>
    p.notify(
      snapshot({
        ...settled,
        observation: { ...first, state: 'canceled', text: '' },
      }),
    ),
  )
  expect(read()).toEqual([['cancel', settled.version, ''], verified, original])
  expect(main.textContent).toContain('未附正文')
  expect(p.cancelTask).not.toHaveBeenCalled()
  expect(p.refreshTask).not.toHaveBeenCalled()
})

test('原请求、专家版本、任务句柄或外部结果不符时，绝不将远端文本混入首次回执', async () => {
  const p = prepare()
  await p.render()
  const { result } = p.source
  for (const patch of [
    { expertId: 'other' },
    { expertRevision: crypto.randomUUID() },
    { acceptedSeq: 4 },
    { turnId: 'other' },
    { threadId: 'other' },
    { clientRequestId: 'other' },
    { textDigest: 'f'.repeat(64) },
    { taskId: crypto.randomUUID() },
    { latest: { ...first, text: 'a'.repeat(2049) } },
    { latest: { ...first, taskId: crypto.randomUUID() } },
    { latest: { ...first, renderer: 'support' } },
    { observedVersion: 44 },
  ]) {
    await act(async () => p.notify({ ...working, ...patch }))
    expect(result.getSnapshot()?.map((item) => item.text)).toEqual([first.text])
    expect(p.source.progress.getSnapshot()).toEqual({ unavailable: true })
    expect(main.textContent).not.toContain('取消远端任务')
  }
  await act(async () => p.notify('unavailable'))
  expect(result.getSnapshot()?.map((item) => item.text)).toEqual([first.text])
  await act(async () => p.hide())
  expect(result.getSnapshot()).toBeUndefined()
})

test('进度 Slot 与 Shell 共用一次观察，刷新防重，展开无 I/O，移除贡献不丢原回执', async () => {
  const p = prepare()
  const release = p.register()
  await p.render()
  expect(p.listeners()).toBe(1)
  expect(main.textContent).toContain('原回执')
  const { progress } = p.source
  expect(Object.keys(progress).sort()).toEqual([
    'getSnapshot',
    'refreshTask',
    'subscribe',
  ])
  const prior = progress.getSnapshot()
  assert(prior)
  for (const field of [
    'view',
    'task',
    'approvalText',
    'pendingApproval',
    'request',
    'textDigest',
    'principal',
    'remoteTaskId',
    'taskId',
    'latest',
    'text',
  ])
    expect(prior).not.toHaveProperty(field)
  const refresh = button('刷新远端任务')
  await act(async () => {
    refresh.click()
    refresh.click()
  })
  await act(async () => {
    await progress.refreshTask(prior)
  })
  expect(p.refreshTask).toHaveBeenCalledTimes(1)
  expect(main.textContent).toContain('远端任务 · 处理中')
  const before = p.read.mock.calls.length
  expect(
    main.querySelector('.expert-task-progress')?.textContent,
  ).not.toContain('外部</script>')
  const row = main.querySelector<HTMLElement>(
    '.expert-result [data-disclosure-row]',
  )
  assert(row)
  await act(async () => row.click())
  expect(main.textContent).not.toContain('<script>外部</script>')
  await act(async () => row.click())
  expect(main.textContent).toContain('<script>外部</script>')
  expect(main.querySelector('script')).toBeNull()
  expect(p.read.mock.calls).toHaveLength(before)
  await act(async () => release())
  expect(main.querySelector('.expert-task-progress')).toBeNull()
  expect(main.textContent).toContain('<script>外部</script>')
  await act(async () => button('首次回执').click())
  expect(main.textContent).toContain('原回执')
  await act(async () => {
    p.register()
  })
  expect(main.querySelectorAll('.expert-task-progress')).toHaveLength(1)
  expect(p.listeners()).toBe(1)
  await act(async () => root.render(null))
  expect(p.listeners()).toBe(0)
  expect(p.source.getSnapshot()).toBeNull()
  expect(progress.getSnapshot()).toBeUndefined()
  await act(async () => p.close())
})

test('区分远端失败与查询失败，撤销旧按钮，按原观察版本恢复且不自动重发', async () => {
  const p = prepare()
  p.register()
  await p.render()
  const old = p.source.getSnapshot()
  assert(old)
  await act(async () => p.notify({ ...working, version: 8, phase: 'failed' }))
  expect(main.textContent).toContain('查询失败')
  expect(main.textContent).toContain('远端任务 · 处理中')
  await act(async () =>
    p.notify({ ...working, version: 12, phase: 'refreshing' }),
  )
  expect(button('刷新远端任务').disabled).toBe(true)
  for (const state of [
    'completed',
    'failed',
    'canceled',
    'rejected',
  ] as const) {
    await act(async () => p.notify({ ...working, latest: { ...first, state } }))
    expect(
      main.querySelector('.expert-task-progress')?.getAttribute('data-state'),
    ).toBe(state)
    expect(main.textContent).not.toContain('刷新远端任务')
  }
  for (const state of ['auth-required', 'input-required'] as const) {
    await act(async () => p.notify({ ...working, latest: { ...first, state } }))
    expect(button('刷新远端任务').disabled).toBe(false)
  }
  await act(async () => p.notify('unavailable'))
  expect(main.textContent).toContain('暂时无法读取远端进度')
  expect(main.textContent).toContain('原回执')
  await act(async () => p.hide())
  await p.source.refreshTask(old)
  expect(p.refreshTask).not.toHaveBeenCalled()
  expect(main.textContent).toBe('')
  await act(async () => p.close())
})

test('等待输入和等待授权使用警示状态，不能借用刷新按钮发送文本或变更授权', async () => {
  const p = prepare()
  p.register()
  await p.render()
  for (const [state, label] of [
    ['input-required', '等待输入'],
    ['auth-required', '等待授权'],
  ] as const) {
    await act(async () => p.notify({ ...working, latest: { ...first, state } }))
    const region = main.querySelector('.expert-task-progress')
    expect(region?.textContent).toContain(label)
    expect(region?.querySelector('[data-state="warning"]')).toBeTruthy()
    expect(region?.querySelector('input')).toBeNull()
    expect(button('刷新远端任务').disabled).toBe(false)
  }
  expect(p.refreshTask).not.toHaveBeenCalled()
  await act(async () => p.close())
})

test('仅在已接纳查询未结算时核对快照，查询完成后停止定时读取', async () => {
  const p = prepare()
  p.register()
  p.read.mockResolvedValueOnce({
    state: 'ready',
    view,
    remote: { ...initial, phase: 'refreshing', version: 3 },
  })
  await p.render()
  expect(main.textContent).toContain('正在查询')
  await act(async () => {
    await Bun.sleep(950)
  })
  expect(p.read).toHaveBeenCalledTimes(2)
  expect(p.refreshTask).not.toHaveBeenCalled()
  await act(async () => {
    await Bun.sleep(950)
  })
  expect(p.read).toHaveBeenCalledTimes(2)
})

const canCancel = {
  ...working,
  cancellation: { canRefresh: true, receipt: null },
}
const identity = {
  threadId: 'managed',
  turnId: 'cancel',
  invocationId: 'cancel-call',
  approvalId: 'confirm',
}
const pending = {
  ...identity,
  profileId: 'p',
  toolName: 'cancel_expert_task',
  reason: '取消原任务',
  argumentsDigest: 'digest',
  argumentsSummary: '本地句柄',
  resourceScopeSummary: '原专家版本',
  policyRevision: 'v1',
  requestedAt: 1,
  expiresAt: Date.now() + 120000,
}
const cancellation: ExpertCancellation = {
  expectedVersion: 3,
  version: 9,
  status: 'waiting_approval',
  threadId: identity.threadId,
  turnId: identity.turnId,
  pending,
  decision: null,
  outcome: 'active',
  observation: null,
}
const approved = {
  ...identity,
  status: 'recorded',
  decision: 'approve_once',
  decidedSeq: 12,
  decidedAt: 2,
} as const
function snapshot(
  receipt: ExpertCancellation,
  canRefresh = true,
): ExpertTaskView {
  return { ...working, cancellation: { canRefresh, receipt } }
}
function dialog() {
  const dialog = document.querySelector(
    '[role="dialog"][aria-label="取消远端任务"]',
  )
  const input = dialog?.querySelector('input')
  const confirm = Array.from(dialog?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent === '申请取消',
  )
  assert(input && confirm)
  return { input, confirm, dialog }
}

test('风险确认属于 Shell，取消或切换时撤销旧确认，不能复用旧勾选', async () => {
  const p = prepare()
  p.register()
  await p.render()
  expect(main.textContent).not.toContain('取消远端任务')
  await act(async () => p.notify(canCancel))
  const trigger = button('取消远端任务')
  expect(trigger.closest('.expert-turn-panel')).not.toBeNull()
  expect(p.source.progress).not.toHaveProperty('cancelTask')
  await act(async () => trigger.click())
  const initial = dialog()
  expect(initial.confirm.disabled).toBe(true)
  expect(initial.dialog?.textContent).toContain(target.taskId)
  await act(async () => {
    initial.input.checked = true
    initial.input.click()
  })
  expect(initial.confirm.disabled).toBe(false)
  await act(async () => p.notify({ ...canCancel }))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => initial.confirm.click())
  expect(p.cancelTask).not.toHaveBeenCalled()
  await act(async () => button('取消远端任务').click())
  const { input, confirm } = dialog()
  expect(confirm.disabled).toBe(true)
  await act(async () => {
    input.checked = true
    input.click()
  })
  await act(async () => {
    confirm.click()
    confirm.click()
  })
  expect(p.cancelTask).toHaveBeenCalledTimes(1)
  expect(p.cancelTask.mock.calls[0]?.[0]).toBeDefined()
  expect(p.cancelTask.mock.calls[0]?.[1]).toBeUndefined()
  expect(p.refreshTask).not.toHaveBeenCalled()
  await act(async () => p.hide())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

for (const answer of ['approve_once', 'reject'] as const) {
  test(`取消审批 ${answer} 与首次审批分开，进度贡献撤销后仍可答复，旧快照和重复点击不能再答复`, async () => {
    const p = prepare()
    const remove = p.register()
    await p.render()
    await act(async () => p.notify(snapshot(cancellation)))
    expect(main.textContent).toContain('<script>外部</script>')
    await act(async () => button('首次回执').click())
    expect(main.textContent).toContain('原回执')
    expect(main.textContent).toContain('取消已接纳，等待审批')
    expect(main.textContent).toContain(`原发送任务　${original.turnId}`)
    expect(main.textContent).toContain(`取消执行　${identity.turnId}`)
    expect(main.textContent).not.toContain('移除本地记录')
    expect(main.textContent).not.toContain('停止本地执行')
    expect(button('刷新远端任务').disabled).toBe(true)
    expect(JSON.stringify(p.source.progress.getSnapshot())).not.toContain(
      identity.approvalId,
    )
    await act(async () => remove())
    const shown = p.source.getSnapshot()
    assert(shown)
    const action = button(answer === 'approve_once' ? '批准一次' : '拒绝')
    await act(async () => {
      action.click()
      action.click()
    })
    await act(async () => p.source.cancelTask(shown, answer))
    expect(p.cancelTask).toHaveBeenCalledTimes(1)
    expect(p.cancelTask.mock.calls[0]?.[1]).toBe(answer)
    await act(async () =>
      p.notify(
        snapshot({
          ...cancellation,
          outcome: 'not-dispatched',
          status: 'failed',
          pending: null,
          decision: { ...approved, decision: 'reject' },
        }),
      ),
    )
    expect(main.textContent).toContain('已拒绝取消')
    expect(main.textContent).toContain('取消远端任务')
    await act(async () => p.hide())
    expect(main.textContent).toBe('')
  })
}

test('未知取消不假报成功，已结算非终态只能显式刷新，终态和空观察不覆盖原查询正文', async () => {
  const p = prepare()
  p.register()
  await p.render()
  const receipt = { ...cancellation, decision: approved, pending: null }
  await act(async () =>
    p.notify(
      snapshot({ ...receipt, status: 'interrupted', outcome: 'unconfirmed' }),
    ),
  )
  expect(main.textContent).toContain('取消调用结果未确认')
  expect(main.textContent).not.toContain('取消远端任务')
  expect(main.textContent).toContain('远端任务 · 处理中')
  expect(button('刷新远端任务').disabled).toBe(false)
  await act(async () =>
    p.notify(
      snapshot({
        ...receipt,
        status: 'completed',
        outcome: 'settled',
        observation: {
          ...first,
          state: 'working',
          text: '外部 <script>标签</script>',
        },
      }),
    ),
  )
  expect(main.textContent).toContain('远端尚未确认终态')
  expect(main.querySelector('script')).toBeNull()
  expect(main.textContent).not.toContain('取消远端任务')
  await act(async () =>
    p.notify(
      snapshot({
        ...receipt,
        status: 'completed',
        outcome: 'settled',
        observation: { ...first, state: 'canceled', text: '' },
      }),
    ),
  )
  expect(main.textContent).toContain('远端任务 · 已取消')
  expect(main.textContent).not.toContain('刷新远端任务')
  expect(main.textContent).toContain('本次回执未附正文')
  await act(async () => button('远端查询').click())
  expect(main.textContent).toContain('<script>外部</script>')
  await act(async () =>
    p.notify({
      ...initial,
      cancellation: { canRefresh: false, receipt: null },
    }),
  )
  expect(main.textContent).not.toContain('刷新远端任务')
  expect(main.textContent).toContain('取消远端任务')
  expect(p.refreshTask).not.toHaveBeenCalled()
  expect(p.cancelTask).not.toHaveBeenCalled()
})

test('过期取消审批和随后由查询确认的实际终态单独展示', async () => {
  const p = prepare()
  p.register()
  await p.render()
  await act(async () =>
    p.notify(
      snapshot({
        ...cancellation,
        pending: null,
        status: 'failed',
        outcome: 'not-dispatched',
        closed: { ...identity, status: 'expired' },
      }),
    ),
  )
  expect(main.textContent).toContain('取消审批已到期')
  expect(main.textContent).not.toContain('批准一次')
  expect(button('取消远端任务').disabled).toBe(false)
  const active = snapshot({
    ...cancellation,
    pending: null,
    status: 'completed',
    outcome: 'settled',
    decision: approved,
    observation: { ...first, state: 'working' },
  })
  await act(async () =>
    p.notify({
      ...active,
      version: 20,
      observedVersion: 20,
      latest: { ...first, state: 'completed' },
    }),
  )
  expect(main.textContent).toContain('远端终态已由后续查询确认')
  expect(main.textContent).toContain('远端任务 · 已完成')
  expect(main.textContent).not.toContain('远端尚未确认终态')
  expect(main.textContent).not.toContain('取消远端任务')
  expect(p.cancelTask).not.toHaveBeenCalled()
})
