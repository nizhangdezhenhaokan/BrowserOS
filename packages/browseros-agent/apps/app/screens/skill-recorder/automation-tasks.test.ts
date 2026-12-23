import { afterEach, beforeEach, expect, it } from 'bun:test'
import type { AutomationRecordingResult } from '@browseros/shared/schemas/recorded-replay'
import {
  type AutomationTask,
  editAutomationTask,
  publishAutomationTaskRecording,
  saveAutomationTaskRecording,
  updateAutomationTasks,
} from './automation-tasks'

const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  'localStorage',
)
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)
const task = {
  id: '4653b6bf-4c74-4a07-a089-2bb788efeb61',
  name: '测试任务',
  description: '核对生成后保存的录制结果',
  url: 'https://example.test/',
  agent: 'none',
  department: '会计处',
  directedQuery: false,
} satisfies AutomationTask
const recording = {
  sessionId: 'current-recording',
  recordedAt: 200,
  events: Array.from({ length: 130 }, (_, seq) => ({
    seq,
    t: seq * 10,
    type: 'browser.action',
    operation: {
      action: 'click' as const,
      selector: '#query',
      details: { label: '查询' },
    },
  })),
} satisfies AutomationRecordingResult

let stored: string
function savedTasks(): AutomationTask[] {
  return JSON.parse(stored)
}

beforeEach(() => {
  stored = JSON.stringify([task])
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        stored = value
      },
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: (_key: string, work: () => void) =>
          Promise.resolve().then(work),
      },
    },
  })
})

afterEach(() => {
  if (originalStorage)
    Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else Reflect.deleteProperty(globalThis, 'localStorage')
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
})

it('保存完整录制，之后编辑任务信息仍能看到录制结果', async () => {
  await saveAutomationTaskRecording(task.id, recording)
  expect(savedTasks()[0].pendingRecording).toEqual(recording)
  await publishAutomationTaskRecording(task.id, recording.sessionId)
  await editAutomationTask(task.id, { description: '更新后的说明' })
  expect(savedTasks()[0]).toEqual({
    ...task,
    description: '更新后的说明',
    recording,
  })
})

it('重复完成时保留原结果，旧面板也无法覆盖更新的录制', async () => {
  await saveAutomationTaskRecording(task.id, recording)
  await saveAutomationTaskRecording(task.id, { ...recording, events: [] })
  await expect(
    saveAutomationTaskRecording(task.id, {
      ...recording,
      sessionId: 'older',
      recordedAt: 100,
    }),
  ).rejects.toThrow('已有更新的录制结果')
  expect(savedTasks()[0].pendingRecording).toEqual(recording)
})

it('重录产物发布前保留旧结果，迟到的发布无法覆盖最新录制', async () => {
  await saveAutomationTaskRecording(task.id, recording)
  await publishAutomationTaskRecording(task.id, recording.sessionId)
  const second = { ...recording, sessionId: 'second', recordedAt: 300 }
  const third = { ...recording, sessionId: 'third', recordedAt: 400 }
  await saveAutomationTaskRecording(task.id, second)
  await saveAutomationTaskRecording(task.id, third)
  await publishAutomationTaskRecording(task.id, second.sessionId)
  expect(savedTasks()[0].recording).toEqual(recording)
  expect(savedTasks()[0].pendingRecording).toEqual(third)
  await publishAutomationTaskRecording(task.id, third.sessionId)
  expect(savedTasks()[0].recording).toEqual(third)
  expect(savedTasks()[0].pendingRecording).toBeUndefined()
})

it('关闭录制前已删除的任务不会被重新创建', async () => {
  await updateAutomationTasks(() => [])
  await expect(saveAutomationTaskRecording(task.id, recording)).rejects.toThrow(
    '此任务已删除',
  )
  expect(savedTasks()).toEqual([])
})
