import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import {
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  type NativeClientConnection,
} from '@browseros/harness-protocol/native/client-connection'
import { HARNESS_RPC_ERROR_CODE } from '@browseros/harness-protocol/rpc/errors'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const task = { threadId: 'original', turnId: 'turn' }
const saved = {
  hostEpoch: crypto.randomUUID(),
  profileId: 'profile',
  subjectId: 'user',
  receipt: { ...task, status: 'created', acceptedSeq: 3 },
} as const
const target = { ...task, approvalId: 'approval', invocationId: 'invocation' }
const attempt = {
  ...saved,
  ...target,
  acceptedSeq: 3,
  attemptId: crypto.randomUUID(),
}
const pending: PendingApproval = {
  ...target,
  profileId: saved.profileId,
  toolName: 'delegate_agent',
  reason: '确认本次 Browser 委派',
  argumentsDigest: 'digest',
  argumentsSummary: '一次委派',
  resourceScopeSummary: '原 Tab',
  policyRevision: 'v1',
  requestedAt: 2,
  expiresAt: Date.now() + 600_000,
}
const turn = {
  ...saved.receipt,
  status: 'running',
  driver: 'native-loop',
  clientRequestId: 'client',
  createdAt: 1,
  startedAt: 2,
  completedAt: null,
  error: null,
}
const snapshot = { turn, throughSeq: 6 }
const receipt = {
  ...target,
  decision: 'approve_once',
  decidedSeq: 7,
  decidedAt: 20,
  status: 'recorded',
} as const
const read = 'browser/turn/approval/read'
const write = 'approval/respond'
const check = 'browser/turn/approval/receipt/read'

let storage: unknown
const setItem = mock(async (_: string, entries: unknown) => {
  storage = structuredClone(entries)
})
mock.module('@wxt-dev/storage', () => ({
  storage: { getItem: async () => storage, setItem },
}))
const {
  respondToBrowserApproval: respond,
  checkBrowserApprovalReceipt: verify,
} = await import('./harness-browser-approval')

function fixture() {
  const seen: { method: string; params: unknown }[] = []
  const hold = Promise.withResolvers<void>()
  let pause: string | undefined
  let errorCode: string | undefined
  const session = {
    profileId: saved.profileId,
    subjectId: saved.subjectId,
    connectionId: 'connection',
  }
  const replies = new Map<string, unknown>([
    [
      'initialize',
      {
        hostEpoch: saved.hostEpoch,
        protocolVersion: 1,
        eventSchemaVersion: 1,
        serverInfo: { name: 'test', version: '1' },
        session,
        capabilities: {
          drivers: [],
          transport: {
            kind: 'websocket',
            maxMessageBytes: 65536,
            subscriptions: true,
            maxSubscriptionsPerConnection: 2,
          },
        },
      },
    ],
    [read, { snapshot, pendingApproval: pending }],
    [write, receipt],
    [check, { receipt }],
  ])
  let opened = 0
  let closed = 0
  // 在帧边界控制异常、延迟和丢包，握手、解码和响应校验使用正式 Client。
  class TestSocket extends EventTarget {
    readonly OPEN = 1
    readyState = 1
    constructor(url: URL, protocols: string[]) {
      super()
      expect(String(url)).toBe('ws://127.0.0.1:9010/harness/ws')
      expect(protocols[0]).toBe(NATIVE_CLIENT_WEBSOCKET_PROTOCOL)
      opened++
    }
    close() {
      closed++
      this.readyState = 3
    }
    send(data: string) {
      const { id, method, params } = JSON.parse(String(data))
      seen.push({ method, params })
      if (method === 'initialized') return
      if (method === pause) return hold.resolve()
      const response =
        method === write && errorCode
          ? {
              error: {
                code: HARNESS_RPC_ERROR_CODE,
                message: 'private',
                data: { code: errorCode, retryable: false },
              },
            }
          : { result: replies.get(method) }
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify({ jsonrpc: '2.0', id, ...response }),
          }),
        ),
      )
    }
  }
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    value: TestSocket,
  })
  const ticket = mock((receive: (value: NativeClientConnection) => void) =>
    receive({
      hostEpoch: saved.hostEpoch,
      port: 9010,
      ticket: 'T'.repeat(43),
      expiresAt: Date.now() + 30000,
    }),
  )
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { browserOS: { getHarnessConnection: ticket } },
  })
  return {
    seen,
    session,
    replies,
    ticket,
    hold(method: string) {
      pause = method
      return hold.promise
    },
    fail(code: string) {
      errorCode = code
    },
    verifyClosed() {
      expect(closed).toBe(opened)
    },
  }
}

const oldSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')
const oldChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
let host: ReturnType<typeof fixture>
let view: AbortController
beforeEach(() => {
  host = fixture()
  view = new AbortController()
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: createTestSessionLocks(),
    },
  })
})
afterEach(() => {
  view.abort()
  for (const [key, descriptor] of [
    ['WebSocket', oldSocket],
    ['chrome', oldChrome],
    ['navigator', oldNavigator],
  ] as const) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  storage = undefined
  setItem.mockClear()
  host.verifyClosed()
})
const approve = () => respond(saved, pending, 6, 'approve_once', view.signal)
const methods = () => host.seen.map((item) => item.method)
test.each(['approve_once', 'reject'] as const)(
  '同一签名连接先核实原任务再提交 %s，确认后释放登记',
  async (decision) => {
    const result = { ...receipt, decision }
    host.replies.set(write, result)
    expect(await respond(saved, pending, 6, decision, view.signal)).toEqual({
      status: 'recorded',
      receipt: result,
    })
    expect(host.ticket).toHaveBeenCalledTimes(1)
    expect(methods()).toEqual(['initialize', 'initialized', read, write])
    expect(host.seen.slice(2)).toEqual([
      { method: read, params: task },
      { method: write, params: { ...target, decision } },
    ])
    expect(storage).toEqual([])
  },
)

test.each(['hostEpoch', 'profileId', 'subjectId'] as const)(
  '换票后 %s 不匹配，不能答复或核对',
  async (field) => {
    const foreign = { ...saved, [field]: 'other' }
    expect(
      (await respond(foreign, pending, 6, 'reject', view.signal)).status,
    ).toBe('rejected')
    await expect(
      verify({ ...attempt, [field]: 'other' }, view.signal),
    ).rejects.toThrow()
    expect(
      methods().filter((method) => !method.startsWith('initialize')),
    ).toEqual([])
    expect(setItem).not.toHaveBeenCalled()
  },
)

test.each([
  { profileId: 'other' },
  { expiresAt: Date.now() - 1 },
  { threadId: 'other' },
  { turnId: 'other' },
])('展示的审批已过期或不属于原任务 %#，不取票', async (changes) => {
  expect(
    (await respond(saved, { ...pending, ...changes }, 6, 'reject', view.signal))
      .status,
  ).toBe('rejected')
  expect(host.ticket).not.toHaveBeenCalled()
})

test.each([
  { pendingApproval: null },
  { pendingApproval: { ...pending, delegationId: 'child' } },
  { pendingApproval: { ...pending, expiresAt: pending.expiresAt + 1 } },
  { pendingApproval: { ...pending, requestedAt: pending.requestedAt + 1 } },
  { snapshot: { ...snapshot, throughSeq: 5 } },
  { snapshot: { ...snapshot, turn: { ...turn, acceptedSeq: 2 } } },
  {
    snapshot: {
      ...snapshot,
      turn: { ...turn, status: 'completed', completedAt: 7 },
    },
  },
  ...[
    'approvalId',
    'invocationId',
    'threadId',
    'turnId',
    'profileId',
    'resourceScopeSummary',
    'policyRevision',
    'argumentsDigest',
    'reason',
    'argumentsSummary',
    'toolName',
  ].map((field) => ({ pendingApproval: { ...pending, [field]: 'changed' } })),
])(
  '原审批复核失败、授权撤回、目标变更或水位回退 %#，不写决定',
  async (change) => {
    host.replies.set(read, { snapshot, pendingApproval: pending, ...change })
    expect((await approve()).status).toBe('rejected')
    expect(methods()).toEqual(['initialize', 'initialized', read])
    expect(storage).toEqual([])
  },
)

test.each([
  'APPROVAL_EXPIRED',
  'STALE_RESOURCE',
  'REQUEST_ID_CONFLICT',
  'PERMISSION_DENIED',
])('业务拒绝 %s 结束尝试', async (code) => {
  host.fail(code)
  const result = await approve()
  expect(result.status).toBe('rejected')
  expect(JSON.stringify(result)).not.toContain('private')
  expect(storage).toEqual([])
})

test.each([
  { decision: 'reject' },
  { decidedSeq: 6 },
  { unexpected: true },
  ...Object.keys(target).map((field) => ({ [field]: 'other' })),
])('答复回执不符合原决定 %#，保留核对目标且不再提交', async (mismatch) => {
  host.replies.set(write, { ...receipt, ...mismatch })
  const result = await approve()
  if (result.status !== 'unconfirmed') throw new Error('未保留原尝试')
  expect(storage).toEqual([result.attempt])
  expect(await respond(saved, pending, 6, 'reject', view.signal)).toEqual({
    status: 'unconfirmed',
    attempt: result.attempt,
  })
  expect(methods().filter((m) => m === write)).toHaveLength(1)
})

test('未确认决定只读核对。查无记录、错误目标和失败均保留原尝试，显示 Host 实际决定', async () => {
  host.fail('RESULT_INDETERMINATE')
  const result = await approve()
  if (result.status !== 'unconfirmed') throw new Error('未保留原尝试')
  host.replies.set(check, { receipt: null })
  expect(await verify(result.attempt, view.signal)).toBeNull()
  for (const changes of [
    { turnId: 'other' },
    { invocationId: 'other' },
    { approvalId: 'other' },
    { threadId: 'other' },
    { decidedSeq: 2 },
    { extra: true },
  ]) {
    host.replies.set(check, { receipt: { ...receipt, ...changes } })
    await expect(verify(result.attempt, view.signal)).rejects.toThrow()
    expect(storage).toEqual([result.attempt])
  }
  const actual = { ...receipt, decision: 'reject' } as const
  host.replies.set(check, { receipt: actual })
  expect(await verify(result.attempt, view.signal)).toEqual(actual)
  expect(storage).toEqual([])
  expect(methods().filter((method) => method === write)).toHaveLength(1)
  expect(
    host.seen
      .filter((item) => item.method === check)
      .map((item) => item.params),
  ).toEqual(Array(8).fill(target))
  expect(host.ticket).toHaveBeenCalledTimes(9)
})
test.each([read, write])(
  '页面在 %s 时卸载，仅已发出答复需要恢复',
  async (method) => {
    const paused = host.hold(method)
    const attempt = approve()
    await paused
    view.abort()
    const result = await attempt
    expect(result.status).toBe(method === write ? 'unconfirmed' : 'rejected')
    expect(storage).toHaveLength(method === write ? 1 : 0)
  },
)
test('会话记录写入失败时不产生无法追踪的提交', async () => {
  setItem.mockRejectedValueOnce(new Error('quota'))
  expect((await approve()).status).toBe('rejected')
  expect(methods()).not.toContain(write)
})
