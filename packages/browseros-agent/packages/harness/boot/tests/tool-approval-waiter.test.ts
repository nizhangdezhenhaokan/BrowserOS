import { expect, mock, test } from 'bun:test'
import type { PersistedToolApproval } from '@browseros/harness-core-api/ports/persistence'
import type { ApprovalRespondParams } from '@browseros/harness-protocol/app/approval'
import {
  createToolApprovalWaiter,
  type ToolApprovalLedger,
} from '../src/factories/tool-approval-waiter'

const caller = {
  type: 'internal',
  hostEpoch: 'host',
  principal: { profileId: 'profile', subjectId: 'owner' },
} as const
const target = {
  approvalId: 'approval',
  invocationId: 'invocation',
  threadId: 'thread',
  turnId: 'turn',
}
const params = {
  ...target,
  decision: 'approve_once',
} satisfies ApprovalRespondParams
const record: PersistedToolApproval = {
  request: {
    ...target,
    profileId: 'profile',
    toolName: 'thread-read',
    reason: '核对读取',
    argumentsDigest: 'digest',
    argumentsSummary: '读取',
    resourceScopeSummary: '本 Thread',
    policyRevision: 'policy-1',
    requestedAt: 100,
    expiresAt: 200,
  },
  itemId: 'approval-item',
  requestedSeq: 2,
  intentRevision: 'intent-1',
  decision: null,
  closed: null,
  consumption: null,
}
const decision = {
  ...params,
  decidedAt: 110,
  decidedSeq: 3,
  status: 'recorded',
} as const

/** 用可控账本校验通知竞态，SQLite 事务实现另由 Boot 集成测试覆盖。 */
function fixture() {
  const published = Promise.withResolvers<void>()
  const notify = mock(() => {
    published.resolve()
    return undefined
  })
  const readApproval = mock<ToolApprovalLedger['readApproval']>(
    async () => record,
  )
  const respondApproval = mock<ToolApprovalLedger['respondApproval']>(
    async () => ({ status: 'rolled-back', value: null, events: [] }),
  )
  const service = createToolApprovalWaiter(
    { readApproval, respondApproval },
    () => 120,
    notify,
  )
  const abort = new AbortController()
  const wait = () =>
    service.waitForApproval(record.request, abort.signal, caller)
  return {
    ...service,
    abort,
    wait,
    notify,
    readApproval,
    respondApproval,
    published: published.promise,
  }
}

test('等待登记前已经提交的决定直接读取，无需发布待审通知', async () => {
  const f = fixture()
  f.readApproval.mockResolvedValueOnce({ ...record, decision })
  expect(await f.wait()).toEqual(decision)
  expect(f.readApproval).toHaveBeenCalledWith({
    caller,
    invocationId: target.invocationId,
    signal: f.abort.signal,
  })
  expect(f.notify).not.toHaveBeenCalled()
})

test('提交确认丢失时只重新读取账本，读取期间的后续答复仍能唤醒', async () => {
  const f = fixture()
  const readEntered = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<PersistedToolApproval>()
  const unknown = {
    status: 'indeterminate',
    cause: new Error('失去提交确认'),
  } as const
  f.readApproval
    .mockResolvedValueOnce(record)
    .mockImplementationOnce(() => {
      readEntered.resolve()
      return reading.promise
    })
    .mockResolvedValueOnce({ ...record, decision })
  f.respondApproval.mockResolvedValueOnce(unknown).mockResolvedValueOnce({
    status: 'rolled-back',
    value: decision,
    events: [],
  })
  const waiting = f.wait()
  const responseSignal = new AbortController().signal
  await f.published
  expect(
    await f.approvals.respondApproval(caller, params, responseSignal),
  ).toBe(unknown)
  await readEntered.promise
  await f.approvals.respondApproval(caller, params, responseSignal)
  reading.resolve(record)
  expect(await waiting).toEqual(decision)
  expect(f.notify).toHaveBeenCalledTimes(1)
  expect(f.respondApproval).toHaveBeenCalledTimes(2)
})

test('取消期间保留在途读取，等待读取退出后移除原句柄', async () => {
  const f = fixture()
  const reading = Promise.withResolvers<PersistedToolApproval>()
  f.readApproval.mockReturnValueOnce(reading.promise)
  const waiting = f.wait()
  f.abort.abort()
  const retrySignal = new AbortController().signal
  await expect(
    f.waitForApproval(record.request, retrySignal, caller),
  ).resolves.toBeNull()
  expect(f.readApproval).toHaveBeenCalledTimes(1)
  reading.resolve({ ...record, decision })
  expect(await waiting).toBeNull()
  expect(f.notify).not.toHaveBeenCalled()
  f.readApproval.mockResolvedValueOnce({ ...record, decision })
  expect(await f.waitForApproval(record.request, retrySignal, caller)).toEqual(
    decision,
  )
})
