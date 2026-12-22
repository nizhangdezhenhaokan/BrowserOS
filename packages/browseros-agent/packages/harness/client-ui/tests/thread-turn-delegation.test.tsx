import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type BrowserApprovalPrompt,
  type BrowserDelegation,
  createBrowserTurnApproval,
  createTurnInterrupt,
} from '../src/browser-progress'
import {
  type BindThreadInterrupt,
  createThreadTurnDelegation,
  createThreadTurns,
} from '../src/thread-history'
import { ThreadTurnRow } from '../src/views/ThreadTurnPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((renderer, el) => {
  root = renderer
  main = el
})
const thread = {
  profileId: 'p',
  threadId: 'thread',
  agentDefinitionId: 'orchestrator',
  driver: 'native-loop',
  title: '原任务',
  archived: false,
  createdAt: 1,
  updatedAt: 2,
  origin: { type: 'root' },
} as const
const detail: BrowserDelegation = {
  approval: 'approve_once',
  status: 'succeeded',
  child: {
    status: 'completed',
    throughSeq: 10,
    axStatus: 'failed',
    settled: true,
  },
}
function prepare(activeControls?: BindThreadInterrupt) {
  const source = createThreadTurns(() => {})
  const read = mock(
    async (_signal: AbortSignal): Promise<BrowserDelegation> => detail,
  )
  let current: ReturnType<typeof createThreadTurnDelegation> | undefined
  const bindInterrupt: BindThreadInterrupt = ({ signal }) => {
    current = createThreadTurnDelegation(signal, read)
    return {
      source: createTurnInterrupt().source,
      delegation: current.source,
      update() {},
    }
  }
  const connect = () =>
    source.confirm(
      { thread, activeTurnId: activeControls ? 'a' : null, throughSeq: 12 },
      {
        signal: new AbortController().signal,
        bindInterrupt: activeControls ?? bindInterrupt,
        readTurn: async () => ({
          threadId: thread.threadId,
          turnId: 'a',
          acceptedSeq: 2,
          throughSeq: 12,
          status: activeControls ? 'waiting_approval' : 'completed',
          createdAt: 1,
          startedAt: 2,
          completedAt: activeControls ? null : 3,
        }),
      },
    )
  const ref = { turnId: 'a', throughSeq: 8 }
  const mount = async () =>
    act(async () => {
      root.render(
        <StrictMode>
          <ThreadTurnRow source={source} threadId="thread" {...ref} />
        </StrictMode>,
      )
      connect()
      source.toggle(ref)
    })
  return { source, connect, mount, read, approve: () => current?.confirm() }
}
async function click(selector: string) {
  const button = main.querySelector<HTMLElement>(selector)
  assert(button)
  await act(async () => button.click())
}
const label = '.browser-turn-delegation [data-disclosure-row]'
test('原根证明后才展开子步骤，已结算的 AX 失败和根完成独立，重挂只恢复展开定位', async () => {
  const page = prepare()
  await page.mount()
  expect(main.querySelector(label)).toBeNull()
  await act(async () => page.approve())
  expect(page.read).not.toHaveBeenCalled()
  await click(label)
  expect(main.textContent).toContain('根任务已记录子任务结果')
  expect(main.textContent).toContain('原生 AX 快照失败')
  expect(main.textContent).toContain('执行已完成')
  const saved = page.source.locator()
  expect(saved).toEqual({
    open: { turnId: 'a', throughSeq: 8, delegationOpen: true },
  })
  await act(async () => {
    page.source.reset(saved)
    page.connect()
  })
  expect(main.querySelector(label)).toBeNull()
  await act(async () => page.approve())
  expect(page.read).toHaveBeenCalledTimes(2)
  await click(label)
  expect(page.source.locator()?.open?.delegationOpen).toBeUndefined()
  expect(main.querySelector('dl')).toBeNull()
})
test('重试和过期读取局部隔离，收起后不再更新', async () => {
  const page = prepare()
  await page.mount()
  await act(async () => page.approve())
  page.read.mockRejectedValueOnce(new Error('secret'))
  await click(label)
  expect(main.textContent).toContain('暂时无法核对')
  expect(main.textContent).not.toContain('secret')
  const gate = Promise.withResolvers<BrowserDelegation>()
  page.read.mockReturnValueOnce(gate.promise)
  await click('.browser-turn-delegation section button')
  const signal = page.read.mock.calls.at(-1)?.[0]
  await click(label)
  expect(signal?.aborted).toBe(true)
  await act(async () => gate.resolve(detail))
  expect(main.querySelector('dl')).toBeNull()
  expect(main.textContent).toContain('刷新执行状态')
})

test('委派组件渲染异常只替换当前详情，原任务审批与停止仍由 Shell 控制', async () => {
  const approve = mock<BrowserApprovalPrompt['respond']>(async (decision) => ({
    status: 'recorded',
    receipt: { decision, decidedSeq: 14 },
  }))
  const stop = mock(async () => 'accepted' as const)
  const view = prepare(({ signal, turn }) => {
    const approval = createBrowserTurnApproval()
    const interrupt = createTurnInterrupt()
    const target = { key: 'original', turnId: turn.turnId }
    approval.present(
      {
        ...target,
        reason: '委派',
        argumentsSummary: '读取一次',
        resourceScopeSummary: '原标签页',
        expiresAt: Date.now() + 60000,
        respond: approve,
      },
      signal,
      () => {},
    )
    interrupt.present({ ...target, checkedAttemptId: undefined, stop }, signal)
    const detail = createThreadTurnDelegation(signal, async () => null)
    return {
      source: interrupt.source,
      approval: approval.source,
      delegation: {
        ...detail.source,
        getSnapshot() {
          throw new Error('内部错误不可外显')
        },
      },
      update() {},
    }
  })
  await view.mount()
  expect(main.textContent).toContain('委派详情暂时无法显示')
  expect(main.textContent).not.toContain('内部错误不可外显')
  expect(approve).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  const button = Array.from(main.querySelectorAll('button')).find(
    (item) => item.textContent === '批准一次',
  )
  assert(button)
  await act(async () => button.click())
  expect(approve).toHaveBeenCalledTimes(1)
  expect(approve.mock.calls[0]?.[0]).toBe('approve_once')
  await click('.turn-interrupt button')
  expect(stop).toHaveBeenCalledTimes(1)
  expect(main.textContent).toContain('刷新执行状态')
  await act(async () => view.source.reset())
})
