import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type {
  WorkflowDetail,
  WorkflowNode,
} from '@browseros/harness-protocol/app/workflow'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createWorkflowDirectory,
  verifyWorkflow,
  type WorkflowReader,
  WorkflowRunPanel,
  type WorkflowWatch,
  workflowKey,
} from '../src/background'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const revision = 'a'.repeat(64)
const first: WorkflowNode = {
  nodeId: 'summary',
  threadId: 'root',
  kind: 'agent',
  status: 'completed',
  throughSeq: 14,
  execution: { turnId: 'turn', acceptedSeq: 2, status: 'completed' },
  job: { jobId: 'original', seq: 6, status: 'completed' },
  invocation: null,
  condition: null,
  failure: null,
  checkpoint: null,
}
const next: WorkflowNode = {
  nodeId: 'measure',
  threadId: 'side',
  kind: 'tool-task',
  status: 'skipped',
  throughSeq: 1,
  job: null,
  execution: null,
  invocation: null,
  condition: 'not_matched',
  failure: null,
  checkpoint: { turnId: 'turn', jobSeq: 6, itemSeq: 11, itemId: 'item' },
}
const value: WorkflowDetail = {
  run: {
    threadId: 'root',
    workflowRunId: 'run',
    workflowId: 'conditional',
    parentJobId: null,
    revision,
    createdAt: new Date(1).toISOString(),
    status: 'completed',
  },
  canCancel: false,
  cancelRequested: false,
  nodes: [first, next],
}
const key = workflowKey(value.run)
function makeReader(): WorkflowReader {
  return {
    identity: 'profile',
    watching: true,
    watch(cb) {
      cb(null)
      return () => {}
    },
    remember: mock(() => {}),
    selection: () => null,
    list: async () => ({
      items: [value.run],
      nextCursor: null,
      config: {
        canObserve: true,
        submitRevision: revision,
        choices: ['conditional'],
      },
    }),
    detail: async () => value,
    submit: mock(async () => ({ message: 'sent' })),
    verify: mock(async () => ({ message: 'verified' })),
    cancel: mock(async () => ({ message: 'cancelled' })),
    dismiss: mock(async () => ({ message: 'dismissed' })),
  }
}
test('禁止旧检查点、倒退的独立水位、新执行或换版覆写原目标', () => {
  expect(verifyWorkflow(key, value, value)).toBe(value)
  for (const patch of [
    { run: { ...value.run, revision: 'b'.repeat(64) } },
    { run: { ...value.run, workflowRunId: 'new' } },
    { nodes: [first, { ...next, checkpoint: null }] },
    { nodes: [{ ...first, throughSeq: 10 }, next] },
    {
      nodes: [
        {
          ...first,
          job: {
            ...first.job,
            seq: 5,
            jobId: 'original',
            status: 'completed' as const,
          },
        },
        next,
      ],
    },
    {
      nodes: [
        {
          ...first,
          execution: {
            ...first.execution,
            turnId: 'new',
            acceptedSeq: 2,
            status: 'completed' as const,
          },
        },
        next,
      ],
    },
  ])
    expect(() => verifyWorkflow(key, value, { ...value, ...patch })).toThrow()
})
test('父任务跳转只认同一握手，切换时迟到的节点结果不恢复旧详情', async () => {
  const reader = makeReader()
  const d = createWorkflowDirectory()
  const gate = Promise.withResolvers<WorkflowDetail>()
  reader.detail = () => gate.promise
  const old = d.connect(reader, { identity: reader.identity, target: key })
  await Promise.resolve()
  await Promise.resolve()
  await d.connect(
    { ...makeReader(), identity: 'other' },
    { identity: reader.identity, target: key },
  )
  gate.resolve(value)
  await old
  expect(d.getSnapshot()).toMatchObject({
    selected: null,
    identity: 'other',
    detail: null,
  })
  expect(reader.remember).toHaveBeenCalledTimes(1)
  await d.connect(undefined)
})
test('条件跳过明确说明，已完成的节点可手动展开，StrictMode 重挂无隐式执行', async () => {
  const reader = makeReader()
  const watch: WorkflowWatch = async (_, events) => events.ready(reader)
  const open = mock(() => {})
  await act(async () =>
    root.render(
      <StrictMode>
        <WorkflowRunPanel watch={watch} open={open} />
      </StrictMode>,
    ),
  )
  await act(async () =>
    main.querySelector<HTMLButtonElement>('[data-workflow]')?.click(),
  )
  expect(main.textContent).toContain('条件未命中')
  expect(main.textContent).toContain('已跳过')
  expect(main.textContent).toContain('消息 item')
  expect(main.textContent).not.toContain('节点任务 original')
  const header = main.querySelector<HTMLElement>(
    '[data-node=summary] [role=button]',
  )
  assert(header)
  await act(async () => header.click())
  expect(main.textContent).toContain('节点任务 original')
  expect(main.querySelectorAll('[data-node]')).toHaveLength(2)
  await act(async () => root.render(null))
  expect(reader.submit).not.toHaveBeenCalled()
  expect(reader.cancel).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})
