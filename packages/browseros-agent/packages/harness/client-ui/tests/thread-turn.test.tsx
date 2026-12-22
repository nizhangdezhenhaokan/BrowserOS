import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  type ThreadTurnView,
  type TurnStatus,
  TurnStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { createTurnInterrupt } from '../src/browser-progress'
import {
  type BindThreadInterrupt,
  createThreadTurns,
  ThreadDirectoryError,
  type ThreadTurnRead,
} from '../src/thread-history'
import { ThreadTurnPanel, ThreadTurnRow } from '../src/views/ThreadTurnPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((renderer, el) => {
  root = renderer
  main = el
})
const thread = {
  threadId: 'root',
  profileId: 'p',
  driver: 'native-loop',
  agentDefinitionId: 'orchestrator',
  createdAt: 1,
  updatedAt: 2,
  title: '标题',
  archived: false,
  origin: { type: 'root' },
} as const
function snapshot(
  activeTurnId: string | null,
  throughSeq: number,
): ThreadSnapshot {
  return { thread, activeTurnId, throughSeq }
}
function turn(
  turnId: string,
  status: TurnStatus,
  throughSeq: number,
): ThreadTurnView {
  return {
    threadId: thread.threadId,
    turnId,
    acceptedSeq: turnId === 'B' ? 11 : 2,
    status,
    throughSeq,
    createdAt: 10,
    startedAt: status === 'created' ? null : 20,
    completedAt: isTerminalTurnStatus(status) ? 1230 : null,
  }
}
const signal = () => new AbortController().signal
const next = async () => {
  await Bun.sleep(0)
}
function setup() {
  const save = mock(() => {})
  const source = createThreadTurns(save)
  const readTurn = mock<ThreadTurnRead>(async (target) =>
    turn(target.turnId, 'running', target.throughSeq),
  )
  const session = { readTurn, signal: signal() }
  const value = (id: string) => source.getSnapshot().entries.get(id)
  return { source, readTurn, session, value, save }
}

const labels: Record<TurnStatus, string> = {
  created: '已接纳',
  running: '运行中',
  waiting_approval: '等待审批',
  waiting_remote: '等待远端',
  cancelling: '正在取消',
  completed: '执行已完成',
  failed: '执行失败',
  cancelled: '已取消',
  interrupted: '异常中断',
}
for (const status of TurnStatusSchema.options) {
  test(`根执行 ${status} 使用真实状态和有起止依据的时长`, async () => {
    const { source, readTurn, session } = setup()
    const id = '原轮 <script>alert(1)</script>'
    readTurn.mockResolvedValue(turn(id, status, 9))
    await act(async () => {
      root.render(
        <StrictMode>
          <ThreadTurnPanel source={source} threadId="root" />
        </StrictMode>,
      )
      source.confirm(snapshot(id, 4), session)
    })
    const row = main.querySelector<HTMLElement>('[data-disclosure-row]')
    assert(row)
    expect(row.textContent).toContain(labels[status])
    await act(async () => row.click())
    expect(main.textContent).toContain(id)
    expect(main.querySelector('script')).toBeNull()
    expect(main.textContent?.includes('执行时长 1秒')).toBe(
      isTerminalTurnStatus(status),
    )
    expect(main.textContent?.includes('开始于')).toBe(status !== 'created')
    expect(main.textContent).toContain('当前核验水位 9')
    expect(readTurn).toHaveBeenCalledTimes(1)
    expect(readTurn.mock.calls[0]?.[0]).toEqual({
      threadId: 'root',
      turnId: id,
      throughSeq: 4,
    })
    await act(async () => row.click())
    expect(main.textContent).not.toContain(id)
    expect(readTurn).toHaveBeenCalledTimes(1)
  })
}

test('原槽 A 切换到 B，迟到的运行中不能覆盖原轮次结算，突发核对只保留一轮补查', async () => {
  const { source, readTurn, session, value } = setup()
  const old = Promise.withResolvers<ThreadTurnView>()
  readTurn.mockReturnValueOnce(old.promise)
  source.confirm(snapshot('A', 5), session)
  source.toggle({ turnId: 'A', throughSeq: 5 })
  for (let i = 0; i < 5; i++) {
    source.confirm(snapshot('B', 12 + i), session)
    source.refresh('A')
  }
  expect(readTurn).toHaveBeenCalledTimes(1)
  readTurn.mockImplementation(async ({ turnId }) =>
    turn(turnId, turnId === 'A' ? 'failed' : 'running', 16),
  )
  old.resolve(turn('A', 'running', 5))
  await next()
  expect(readTurn).toHaveBeenCalledTimes(3)
  expect(value('A')?.value?.status).toBe('failed')
  expect(value('B')?.value?.status).toBe('running')
  expect(source.locator()).toEqual({
    last: { turnId: 'B', throughSeq: 12 },
    prior: { turnId: 'A', throughSeq: 5 },
    open: { turnId: 'A', throughSeq: 5 },
  })
  const latest = Promise.withResolvers<ThreadTurnView>()
  readTurn
    .mockReturnValueOnce(latest.promise)
    .mockResolvedValueOnce(turn('A', 'failed', 18))
  source.confirm(snapshot(null, 18), session)
  expect(value('B')?.loading).toBe(true)
  expect(value('B')?.value).toBeUndefined()
  latest.resolve(turn('B', 'interrupted', 18))
  await next()
  expect(value('B')?.value?.status).toBe('interrupted')
  expect(value('A')?.value?.status).toBe('failed')
})

test('离槽后重挂只依据原定位重新核对，不保存状态、正文或计时数据', async () => {
  const { source, readTurn, session, value } = setup()
  source.confirm(snapshot('A', 5), session)
  await next()
  source.toggle({ turnId: 'A', throughSeq: 5 })
  const saved = source.locator()
  expect(saved).toEqual({
    last: { turnId: 'A', throughSeq: 5 },
    open: { turnId: 'A', throughSeq: 5 },
  })
  source.reset(saved)
  expect(value('A')).toBeUndefined()
  readTurn.mockResolvedValueOnce(turn('A', 'cancelled', 10))
  source.confirm(snapshot(null, 10), { readTurn, signal: signal() })
  await next()
  expect(value('A')?.value?.status).toBe('cancelled')
  expect(readTurn.mock.calls.at(-1)?.[0]).toEqual({
    threadId: 'root',
    turnId: 'A',
    throughSeq: 5,
  })
  source.reset()
  source.confirm(snapshot(null, 15), session)
  expect(source.locator()).toBeUndefined()
  expect(readTurn).toHaveBeenCalledTimes(2)
})

test('断连、撤权和再次挂载时隔离迟到结果，拒绝旧水位或同一终态改写', async () => {
  const { source, readTurn, session, value } = setup()
  const old = Promise.withResolvers<ThreadTurnView>()
  readTurn.mockReturnValueOnce(old.promise)
  source.confirm(snapshot('A', 4), session)
  source.disconnect()
  expect(readTurn.mock.calls[0]?.[1].aborted).toBe(true)
  const nextSession = { readTurn, signal: signal() }
  readTurn.mockResolvedValueOnce(turn('A', 'failed', 9))
  source.confirm(snapshot(null, 9), nextSession)
  await next()
  old.resolve(turn('A', 'running', 4))
  await next()
  expect(value('A')?.value?.status).toBe('failed')
  for (const wrong of [
    turn('A', 'completed', 10),
    turn('A', 'running', 9),
    turn('A', 'cancelled', 6),
    turn('X', 'completed', 12),
  ]) {
    readTurn.mockResolvedValueOnce(wrong)
    source.refresh('A')
    await next()
    expect(value('A')).toEqual({ loading: false, issue: 'invalid' })
  }
  readTurn.mockResolvedValueOnce(turn('A', 'failed', 9))
  source.refresh('A')
  await next()
  readTurn.mockRejectedValueOnce(new ThreadDirectoryError('denied', 'turn'))
  source.refresh('A')
  await next()
  expect(value('A')).toEqual({ loading: false, issue: 'denied' })
  source.reset()
  expect(source.getSnapshot().entries.size).toBe(0)
})

test('未见原活动或公开引用不读取；切换主体和内部线程不能沿用原定位', async () => {
  const { source, readTurn, session } = setup()
  source.confirm(snapshot(null, 6), session)
  source.toggle({ turnId: '', throughSeq: 5 })
  source.toggle({ turnId: 'A', throughSeq: 7 })
  expect(readTurn).not.toHaveBeenCalled()
  source.confirm(snapshot('A', 6), session)
  source.confirm(
    { ...snapshot(null, 8), thread: { ...thread, profileId: 'other' } },
    session,
  )
  expect(source.locator()).toBeUndefined()
  source.confirm(
    {
      ...snapshot('B', 14),
      thread: { ...thread, agentDefinitionId: 'native-expert-task-control' },
    },
    session,
  )
  expect(readTurn).toHaveBeenCalledTimes(1)
  expect(readTurn.mock.calls[0]?.[1].aborted).toBe(true)
  expect(source.getSnapshot().threadId).toBe('')
})

test('连续 A → B → C，重复快照合并，移出摘要的 A 仍按原接纳核对，手动重挂也可恢复', async () => {
  const { source, readTurn, session, value } = setup()
  const first = Promise.withResolvers<ThreadTurnView>()
  readTurn.mockReturnValueOnce(first.promise)
  source.confirm(snapshot('A', 4), session)
  for (let i = 0; i < 10; i++) source.confirm(snapshot('A', 4), session)
  expect(readTurn).toHaveBeenCalledTimes(1)
  source.confirm(snapshot('B', 12), session)
  source.confirm(snapshot('C', 23), session)
  source.confirm(snapshot('B', 13), session)
  const saved = source.locator()
  expect(saved).toEqual({
    last: { turnId: 'C', throughSeq: 23 },
    prior: { turnId: 'B', throughSeq: 12 },
    pending: [{ turnId: 'A', throughSeq: 4 }],
  })
  readTurn.mockImplementation(async ({ turnId }) =>
    turn(
      turnId,
      turnId === 'C' ? 'running' : turnId === 'B' ? 'failed' : 'completed',
      23,
    ),
  )
  first.resolve(turn('A', 'running', 4))
  await next()
  expect(readTurn).toHaveBeenCalledTimes(4)
  expect(value('C')?.value?.status).toBe('running')
  expect(value('B')?.value?.status).toBe('failed')
  expect(value('A')?.value?.status).toBe('completed')
  expect(source.locator()?.pending).toBeUndefined()
  source.reset(saved)
  source.confirm(snapshot('C', 23), { ...session, signal: signal() })
  await next()
  expect(readTurn).toHaveBeenCalledTimes(7)
  expect(value('A')?.value?.status).toBe('completed')
  expect(source.locator()?.pending).toBeUndefined()
  expect(readTurn.mock.calls.at(-1)?.[0]).toEqual({
    threadId: 'root',
    turnId: 'A',
    throughSeq: 4,
  })
})

test('取消路径不接受完成、失败或回到执行中，拒绝响应后仍保留同次核验的单调性', async () => {
  const { source, readTurn, session, value } = setup()
  readTurn.mockResolvedValueOnce(turn('A', 'cancelling', 5))
  source.confirm(snapshot('A', 5), session)
  await next()
  for (const status of ['completed', 'failed', 'running'] as const) {
    readTurn.mockResolvedValueOnce(turn('A', status, 8))
    source.refresh('A')
    await next()
    expect(value('A')).toEqual({ issue: 'invalid', loading: false })
  }
  readTurn.mockResolvedValueOnce(turn('A', 'cancelled', 9))
  source.confirm(snapshot(null, 9), session)
  await next()
  expect(value('A')?.value?.status).toBe('cancelled')
})

test('同一在途快照并发防重，不把旧响应当作新状态，也不排队重复读取', async () => {
  const { source, session, readTurn, value } = setup()
  const first = Promise.withResolvers<ThreadTurnView>()
  readTurn.mockReturnValueOnce(first.promise)
  for (let i = 0; i < 6; i++) {
    source.confirm(snapshot('A', 6), session)
    source.refresh('A')
  }
  first.resolve(turn('A', 'running', 6))
  await next()
  expect(readTurn).toHaveBeenCalledTimes(1)
  expect(value('A')?.value?.status).toBe('running')
})

test('固定旧页不能复用接纳于该页之后的状态，明确起止时间才计算执行时长', async () => {
  const { source, session, readTurn } = setup()
  readTurn.mockResolvedValueOnce({
    ...turn('B', 'failed', 16),
    startedAt: null,
  })
  const row = (throughSeq: number) => (
    <ThreadTurnRow
      source={source}
      threadId="root"
      turnId="B"
      throughSeq={throughSeq}
    />
  )
  await act(async () => {
    root.render(row(9))
    source.confirm(snapshot('B', 12), session)
  })
  expect(main.textContent).toContain('原执行核对失败')
  expect(main.textContent).not.toContain('执行失败')
  await act(async () => root.render(row(12)))
  const disclosure = main.querySelector<HTMLElement>('[data-disclosure-row]')
  assert(disclosure)
  await act(async () => disclosure.click())
  expect(main.textContent).toContain('执行失败')
  expect(main.textContent).toContain('结束于')
  expect(main.textContent).not.toContain('执行时长')
  expect(main.textContent).not.toContain('开始于')
  expect(readTurn).toHaveBeenCalledTimes(1)
})

test('原生短执行保留毫秒，秒和分钟沿用上游整秒时间标签', async () => {
  const { source, session, readTurn } = setup()
  for (const [duration, label] of [
    [24, '24 毫秒'],
    [2_888, '2秒'],
    [126_111, '2分06秒'],
  ] as const) {
    source.reset()
    readTurn.mockResolvedValueOnce({
      ...turn('A', 'completed', 8),
      completedAt: 20 + duration,
    })
    await act(async () => {
      root.render(<ThreadTurnPanel source={source} threadId="root" />)
      source.confirm(snapshot('A', 4), session)
      source.toggle({ turnId: 'A', throughSeq: 4 })
    })
    expect(main.textContent).toContain(label)
  }
})

test('取消回执只建立核对下限，实际终态早到不回退，迟到旧运行中和矛盾结果均不交付', async () => {
  const { source, readTurn, session, value } = setup()
  const control = createTurnInterrupt()
  const bindInterrupt = mock<BindThreadInterrupt>(() => ({
    source: control.source,
    update: () => {},
  }))
  const connected = { ...session, bindInterrupt }
  source.confirm(snapshot('A', 5), connected)
  source.toggle({ turnId: 'A', throughSeq: 5 })
  await next()
  const first = bindInterrupt.mock.calls[0]?.[0]
  assert(first)
  const wait = Promise.withResolvers<ThreadTurnView>()
  readTurn.mockReturnValueOnce(wait.promise)
  first.confirmReply({ status: 'cancelling', throughSeq: 8 })
  expect(value('A')).toEqual({ loading: true, confirming: true })
  wait.resolve(turn('A', 'running', 5))
  await next()
  expect(value('A')).toEqual({ loading: false, issue: 'invalid' })
  expect(first.signal.aborted).toBe(true)
  for (const status of ['completed', 'failed', 'running'] as const) {
    readTurn.mockResolvedValueOnce(turn('A', status, 9))
    source.refresh('A')
    await next()
    expect(value('A')?.issue).toBe('invalid')
  }
  readTurn.mockResolvedValueOnce(turn('A', 'cancelled', 9))
  source.confirm(snapshot(null, 9), connected)
  await next()
  expect(value('A')?.value?.status).toBe('cancelled')
  const last = bindInterrupt.mock.calls.at(-1)?.[0]
  assert(last)
  const count = readTurn.mock.calls.length
  first.confirmReply({ status: 'interrupted', throughSeq: 30 })
  last.confirmReply({ status: 'cancelling', throughSeq: 8 })
  await next()
  expect(readTurn.mock.calls.length).toBe(count)
  expect(value('A')?.value?.status).toBe('cancelled')
  source.disconnect()
})

test('取消与完成竞争只认已核对的原终态，切换原执行后旧请求不再触发补查', async () => {
  const { source, readTurn, session, value } = setup()
  const bindInterrupt = mock<BindThreadInterrupt>(() => ({
    source: createTurnInterrupt().source,
    update: () => {},
  }))
  const connected = { ...session, bindInterrupt }
  source.confirm(snapshot('A', 5), connected)
  source.toggle({ turnId: 'A', throughSeq: 5 })
  await next()
  const first = bindInterrupt.mock.calls[0]?.[0]
  assert(first)
  readTurn.mockResolvedValueOnce(turn('A', 'completed', 9))
  first.confirmReply({ status: 'completed', throughSeq: 9 })
  await next()
  expect(value('A')?.value?.status).toBe('completed')
  readTurn.mockImplementation(async ({ turnId }) =>
    turn(turnId, turnId === 'B' ? 'running' : 'completed', 13),
  )
  source.confirm(snapshot('B', 13), connected)
  await next()
  source.toggle({ turnId: 'B', throughSeq: 13 })
  const count = readTurn.mock.calls.length
  expect(first.signal.aborted).toBe(true)
  first.confirmReply({ status: 'cancelled', throughSeq: 20 })
  await expect(first.recheck(signal())).rejects.toThrow()
  expect(value('B')?.value?.status).toBe('running')
  expect(value('A')?.value?.status).toBe('completed')
  expect(readTurn.mock.calls.length).toBe(count)
  source.disconnect()
})
