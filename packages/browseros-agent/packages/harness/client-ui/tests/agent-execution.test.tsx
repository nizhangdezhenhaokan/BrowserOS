import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { AgentExecutionInfo } from '@browseros/harness-protocol/app/agent-execution'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserTurnProgress,
  createBrowserTurnProgress,
  type ReadBrowserTurn,
} from '../src/browser-progress'
import {
  type AgentExecutionReader,
  createExecutionBinding,
} from '../src/store/agent-execution'
import { AgentExecutionPanel } from '../src/views/AgentExecutionPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((node, container) => {
  root = node
  main = container
})
const info = {
  agentDefinitionId: 'stdio-acp',
  agentRevision: '1',
  preset: { presetId: 'local', revision: 'one' },
  driver: 'acp',
  capabilities: {
    interrupt: true,
    resume: false,
    steer: false,
    approvalBridge: false,
    contextInspection: 'opaque',
  },
  acpRevision: 'r1',
} as const
const render = (read: AgentExecutionReader, expanded = false) =>
  act(async () => {
    root.render(
      <StrictMode>
        <AgentExecutionPanel read={read} expanded={expanded} />
      </StrictMode>,
    )
  })
function click(selector: string) {
  return act(async () => {
    const node = main.querySelector<HTMLElement>(selector)
    assert(node)
    node.click()
  })
}
const row = '[data-disclosure-row]'
test('展开前零读取。StrictMode 重挂重新核对，ACP 能力与 Shell 权限分开', async () => {
  const read = mock(async () => info)
  await render(read)
  expect(read).not.toHaveBeenCalled()
  await click(row)
  expect(read).toHaveBeenCalledTimes(1)
  for (const label of [
    'local · one',
    '中断驱动支持',
    '恢复会话不支持',
    '调整输入不支持',
    '审批桥接不支持',
    '驱动上下文不可见',
    '未获 ACP 停止授权',
  ])
    expect(main.textContent).toContain(label)
  expect(main.querySelectorAll('button')).toHaveLength(1)
  await click('button')
  expect(read).toHaveBeenCalledTimes(2)
  await click(row)
  expect(main.textContent).not.toContain('local · one')
  await act(async () => {
    root.render(null)
  })
  await render(read, true)
  expect(read).toHaveBeenCalledTimes(3)
})
test('切执行和收起清除旧视图、旧错误不泄密、重复刷新只核对一次', async () => {
  const delayed = Promise.withResolvers<AgentExecutionInfo>()
  const read = mock((_signal: AbortSignal) => delayed.promise)
  await render(read, true)
  await click('button')
  expect(read).toHaveBeenCalledTimes(1)
  const newer = mock(async () => ({ ...info, acpRevision: 'latest' }))
  await render(newer, true)
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  await act(async () => {
    delayed.resolve({ ...info, acpRevision: 'old' })
  })
  expect(main.textContent).toContain('latest')
  expect(main.textContent).not.toContain('old')
  await render(async () => {
    throw new Error('private-trace')
  }, true)
  expect(main.textContent).not.toContain('latest')
  expect(main.textContent).not.toContain('private-trace')
  expect(main.textContent).toContain('无法读取原执行配置')
})
test('按原执行复用读取入口，拒绝串用主体、驱动、接纳或旧任务', async () => {
  const bind = createExecutionBinding()
  const thread = {
    thread: {
      threadId: 'a',
      agentDefinitionId: 'stdio-acp',
      profileId: 'p',
      driver: 'acp',
    },
  } as ThreadSnapshot
  const turn = {
    threadId: 'a',
    turnId: 'one',
    acceptedSeq: 2,
    throughSeq: 6,
  } as ThreadTurnView
  const read = mock(
    async (params: {
      turnId: string
      threadId: string
      acceptedSeq: number
      throughSeq: number
    }) => ({ ...params, execution: info }),
  )
  const current = bind(read, thread, turn)
  assert(current)
  expect(bind(read, thread, { ...turn, throughSeq: 9 })).toBe(current)
  const signal = new AbortController().signal
  expect(await current(signal)).toEqual(info)
  expect(read.mock.calls[0]?.[0].throughSeq).toBe(9)
  const mismatch = bind(
    read,
    { ...thread, thread: { ...thread.thread, driver: 'native-loop' } },
    turn,
  )
  assert(mismatch)
  await expect(mismatch(signal)).rejects.toThrow('invalid')
  await expect(current(signal)).rejects.toThrow('stale')
  const latest = bind(read, thread, { ...turn, turnId: 'second' })
  assert(latest)
  bind()
  await expect(latest(signal)).rejects.toThrow('stale')
})
test('任务进度与原生执行行共用显式核对，终态不取消原配置读取', async () => {
  const read = mock(async (_signal: AbortSignal, _min: number) => ({
    ...info,
    agentDefinitionId: 'orchestrator',
    driver: 'native-loop' as const,
    acpRevision: null,
  }))
  const status: ReadBrowserTurn = async () => ({
    status: 'completed',
    throughSeq: 22,
    approvalExpiresAt: null,
    readExecution: read,
  })
  const progress = createBrowserTurnProgress((offer) => {
    offer(status)
    return () => {}
  })
  await act(async () =>
    root.render(
      <StrictMode>
        <BrowserTurnProgress progress={progress} />
      </StrictMode>,
    ),
  )
  await click('button')
  expect(read).not.toHaveBeenCalled()
  await click(row)
  expect(read.mock.calls[0]?.[1]).toBe(22)
  expect(main.textContent).toContain('orchestrator')
  await click('button[aria-label="收起网页摘要进度"]')
  expect(main.textContent).not.toContain('orchestrator')
})
