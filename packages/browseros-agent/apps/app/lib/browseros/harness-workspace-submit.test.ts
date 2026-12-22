import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { WorkspaceReadForm } from '@browseros/harness-client-ui/workspace-progress'
import { WorkspaceReadStartParamsSchema } from '@browseros/harness-protocol/app/workspace-read'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
} from '@browseros/harness-protocol/rpc/errors'
import type {
  PreparedWorkspaceTask,
  WorkspaceSubmissionReceipt,
} from './harness-workspace-submit'

const host = { hostEpoch: 'epoch', profileId: 'profile', subjectId: 'subject' }
const grantId = crypto.randomUUID()
const receipt = {
  threadId: 'read-thread',
  turnId: 'read-turn',
  acceptedSeq: 4,
  status: 'created',
} as const
const path = '文档/季度 小结.txt'
const original = {
  threadId: receipt.threadId,
  workspaceId: grantId,
  path,
  clientRequestId: 'first-key',
}
const selected = { ...host, request: original, admissionOrder: 1 }
const pending = 'session:harness.workspace.pending-admission'
const recent = 'session:harness.workspace.recent-receipt'
const sessions = new Map<string, unknown>()
const watchers = new Map<string, Set<() => void>>()
const loadSession = mock(
  async (key: string): Promise<unknown> =>
    structuredClone(sessions.get(key) ?? null),
)
const write = mock(async (key: string, value: unknown) => {
  if (value === undefined) sessions.delete(key)
  else sessions.set(key, structuredClone(value))
  for (const listener of watchers.get(key) ?? []) listener()
})
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: loadSession,
    setItem: write,
    removeItem: (key: string) => write(key, undefined),
    watch: (key: string, listener: () => void) => {
      const group = watchers.get(key) ?? new Set()
      watchers.set(key, group)
      group.add(listener)
      return () => group.delete(listener)
    },
  },
}))

const getGrant = mock(async (): Promise<string | null> => grantId)
const createThread = mock(async () => ({
  thread: { threadId: receipt.threadId },
}))
const start = mock(async (_request: unknown): Promise<unknown> => receipt)
const admission = mock(
  async (_params: unknown): Promise<unknown> => ({ receipt }),
)
const read = mock(
  async (_params: unknown): Promise<unknown> => ({
    turn: { ...receipt, status: 'completed' },
    throughSeq: 7,
  }),
)
const methods: string[] = []
const signalChange: Array<() => void> = []
const connections = new Set<AbortController>()
let currentIdentity = host
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient(notify: (event: unknown) => void) {
    let socket: AbortController | undefined
    let identity: typeof host | undefined
    function close() {
      if (!socket) return
      const previous = socket
      socket = undefined
      identity = undefined
      connections.delete(previous)
      previous.abort()
    }
    const initialization = () =>
      identity && {
        hostEpoch: identity.hostEpoch,
        session: { ...identity, connectionId: 'socket' },
      }
    signalChange.push(() => notify({ method: 'workspace/read/grant/changed' }))
    return {
      close,
      get connectionSignal() {
        return socket?.signal
      },
      get initialization() {
        return initialization()
      },
      async connect() {
        if (!socket) {
          socket = new AbortController()
          socket.signal.addEventListener('abort', close, { once: true })
          connections.add(socket)
          identity = currentIdentity
        }
        return initialization()
      },
      async request(method: string, params: unknown) {
        methods.push(method)
        switch (method) {
          case 'workspace/read/grant/watch':
            return { status: 'watching' }
          case 'workspace/read/grant/current':
            return { workspaceId: await getGrant() }
          case 'workspace/read/thread/create':
            return createThread()
          case 'workspace/read/start':
            return start(params)
          case 'workspace/read/admission':
            return admission(params)
          case 'turn/read':
            return read(params)
          default:
            throw new Error(method)
        }
      },
    }
  },
}))
const { openSidebarWorkspaceRead } = await import('./harness-workspace-submit')
const { readPendingHarnessWorkspaceAdmissions: entries } = await import(
  './harness-workspace-pending-admission'
)
const descriptor = (name: string) =>
  Object.getOwnPropertyDescriptor(globalThis, name)
const previousGlobals = ['chrome', 'navigator'].map((name) => ({
  name,
  previous: descriptor(name),
}))
const choose = mock((_cb: (result?: { workspaceId: string }) => void) => {})
const revoke = mock((_id: string, _cb: (ok: boolean) => void) => {})
const closes = new Set<() => void>()
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const changed = () => signalChange.at(-1)?.()
const disconnected = () => {
  for (const conn of connections) conn.abort()
}
beforeEach(() => {
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      browserOS: {
        chooseHarnessWorkspace: choose,
        revokeHarnessWorkspace: revoke,
        getHarnessConnection: mock(),
      },
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: (_key: string, work: () => unknown, locked?: () => unknown) =>
          (locked ?? work)(),
      },
    },
  })
})
afterEach(() => {
  for (const close of closes) close()
  closes.clear()
  expect(connections.size).toBe(0)
  for (const listeners of watchers.values()) expect(listeners.size).toBe(0)
  signalChange.length = methods.length = 0
  sessions.clear()
  currentIdentity = host
  for (const fn of [
    getGrant,
    createThread,
    start,
    admission,
    read,
    loadSession,
    write,
    choose,
    revoke,
  ])
    fn.mockClear()
  for (const { name, previous } of previousGlobals) {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  }
})

async function open(
  local: { current: PreparedWorkspaceTask | undefined } = {
    current: undefined,
  },
) {
  const accept = mock((_receipt: WorkspaceSubmissionReceipt) => {})
  let view: WorkspaceReadForm
  const show = mock((value: WorkspaceReadForm) => {
    view = value
  })
  const close = openSidebarWorkspaceRead(show, accept, local)
  closes.add(close)
  await turn()
  return {
    get view() {
      return view
    },
    accept,
    show,
    close,
    local,
  }
}

test('签名连接先监听再读授予，连续点击只冻结一次原请求，确认后发布最近回执', async () => {
  const page = await open()
  expect(methods).toEqual([
    'workspace/read/grant/watch',
    'workspace/read/grant/current',
  ])
  expect(page.view.grant).toBe('已有工作区授权')
  expect(page.view.canSubmit).toBe(false)
  page.view.edit(path)
  const click = page.view.submit
  const delivery = Promise.withResolvers<typeof receipt>()
  start.mockImplementationOnce(async () => delivery.promise)
  click()
  click()
  await turn()
  const first = start.mock.calls[0]?.[0]
  expect(first).toEqual({ ...original, clientRequestId: expect.any(String) })
  expect(Object.isFrozen(first)).toBe(true)
  expect(await entries()).toEqual([
    { ...selected, request: WorkspaceReadStartParamsSchema.parse(first) },
  ])
  expect(page.view.busy).toBe(true)
  expect(sessions.has(recent)).toBe(false)
  page.view.edit('other.txt')
  expect(page.view.path).toBe(path)
  delivery.resolve(receipt)
  await turn()
  expect(page.accept).toHaveBeenCalledWith({
    turnId: receipt.turnId,
    hint: '可在上方查看进度',
  })
  expect(sessions.get(recent)).toEqual({
    ...host,
    receipt,
    workspaceId: grantId,
    admissionOrder: 1,
  })
  expect(await entries()).toEqual([])
  expect(methods.slice(2)).toEqual([
    'workspace/read/thread/create',
    'workspace/read/start',
  ])
})

test.each([
  '',
  '  ',
  'D:/file',
  '\\\\server\\data',
  '/file',
  '../file',
  'a/../../file',
  'a\\..\\..\\file',
  'a\0b',
])('无效相对路径 %p 不建线程', async (value) => {
  const page = await open()
  page.view.edit(value)
  expect(page.view.canSubmit).toBe(false)
  page.view.submit()
  await turn()
  expect(createThread).not.toHaveBeenCalled()
})

test('选择器在点击时同步调用一次，取消保留原输入，实际更换以 Host 最新快照为准', async () => {
  const page = await open()
  page.view.edit(path)
  const pick = page.view.choose
  pick()
  pick()
  expect(choose).toHaveBeenCalledTimes(1)
  choose.mock.calls[0]?.[0]()
  await turn()
  expect(page.view.path).toBe(path)
  const stale = page.view.submit
  page.view.choose()
  expect(choose).toHaveBeenCalledTimes(2)
  changed()
  expect(getGrant).toHaveBeenCalledTimes(1)
  const other = crypto.randomUUID()
  getGrant.mockResolvedValueOnce(other)
  choose.mock.calls[1]?.[0]({ workspaceId: crypto.randomUUID() })
  await turn()
  expect(page.view.path).toBe('')
  stale()
  page.view.edit('new.txt')
  page.view.submit()
  await turn()
  expect(start.mock.calls).toEqual([
    [expect.objectContaining({ workspaceId: other, path: 'new.txt' })],
  ])
})

test('未授权时不启动任务，选择器失败可重开，迟到回调不能重新连接', async () => {
  getGrant.mockResolvedValueOnce(null)
  const page = await open()
  expect(page.view.hasGrant).toBe(false)
  page.view.choose()
  choose.mock.calls[0]?.[0]({ workspaceId: 'invalid' })
  await turn()
  expect(page.view.notice).toContain('无法选择')
  page.view.choose()
  const count = page.show.mock.calls.length
  page.close()
  choose.mock.calls[1]?.[0]({ workspaceId: grantId })
  await turn()
  expect(page.show.mock.calls.length).toBe(count)
  expect(getGrant).toHaveBeenCalledTimes(1)
  expect(start).not.toHaveBeenCalled()
})

test('原生撤权绑定点击时的工作区，未确认时封闭提交，明确重试再清空', async () => {
  const page = await open()
  page.view.edit(path)
  const previous = page.view.submit
  page.view.revoke?.()
  expect(revoke.mock.calls[0]?.[0]).toEqual(grantId)
  revoke.mock.calls[0]?.[1](undefined as unknown as boolean)
  await turn()
  expect(page.view.grant).toContain('未确认')
  expect(page.view.canSubmit).toBe(false)
  previous()
  page.view.revoke?.()
  revoke.mock.calls[1]?.[1](true)
  await turn()
  expect(page.view.grant).toContain('已撤销')
  expect(page.view.path).toBe('')
  expect(start).not.toHaveBeenCalled()
})

test('慢授权返回不能覆盖跨页撤权，换目录后旧路径和旧点击同步失效', async () => {
  const first = Promise.withResolvers<string | null>()
  getGrant
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce(null)
  const page = await open()
  expect(page.view.busy).toBe(true)
  changed()
  await turn()
  first.resolve(grantId)
  await turn()
  expect(page.view.hasGrant).toBe(false)
  expect(page.view.grant).toContain('当前没有')
  changed()
  await turn()
  page.view.edit(path)
  const stale = page.view
  getGrant.mockResolvedValueOnce(crypto.randomUUID())
  changed()
  stale.submit()
  await turn()
  stale.edit(path)
  stale.revoke?.()
  expect(page.view.path).toBe('')
  expect(revoke).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

test.each(['thread', 'registration'])(
  '%s 等待期间更换授权，原点击不提交，未发送的新键不遗留',
  async (stage) => {
    const gate = Promise.withResolvers<void>()
    if (stage === 'thread')
      createThread.mockImplementationOnce(async () => {
        await gate.promise
        return { thread: { threadId: receipt.threadId } }
      })
    else
      write.mockImplementationOnce(async (key, value) => {
        await gate.promise
        sessions.set(key, value)
      })
    const page = await open()
    page.view.edit(path)
    page.view.submit()
    await turn()
    expect(createThread).toHaveBeenCalledTimes(1)
    getGrant.mockResolvedValueOnce(crypto.randomUUID())
    changed()
    gate.resolve()
    await turn()
    expect(start).not.toHaveBeenCalled()
    expect(page.view.notice).toContain('未能提交')
    expect(await entries()).toEqual([])
  },
)

test('回执丢失后本页手动核对，按同一完整请求和原任务查证，零重发', async () => {
  start.mockRejectedValueOnce(new Error('lost'))
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  const request = start.mock.calls[0]?.[0]
  expect(page.view.prepared).toBe(true)
  expect(page.view.notice).toContain('接纳未确认')
  expect(page.view.canSubmit).toBe(false)
  page.view.submit()
  const verify = page.view.check
  verify?.()
  verify?.()
  await turn()
  expect(admission.mock.calls).toEqual([[request]])
  expect(read.mock.calls).toEqual([
    [{ threadId: receipt.threadId, turnId: receipt.turnId }],
  ])
  expect(page.accept).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledTimes(1)
  expect(await entries()).toEqual([])
})

test('未知发送后立即卸载，重挂只列当前身份，用户选中后核对，不自动恢复任务', async () => {
  const late = Promise.withResolvers<typeof receipt>()
  start.mockImplementationOnce(() => late.promise)
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  page.close()
  const count = page.show.mock.calls.length
  late.resolve(receipt)
  await turn()
  expect(page.show.mock.calls.length).toBe(count)
  expect(page.accept).not.toHaveBeenCalled()
  const next = await open()
  expect(next.view.checks).toHaveLength(1)
  expect(next.view.checks[0]?.path).toBe(path)
  expect(admission).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledTimes(1)
  next.view.checks[0]?.check()
  await turn()
  expect(next.accept).toHaveBeenCalledTimes(1)
  expect(admission.mock.calls).toEqual(start.mock.calls)
  expect(await entries()).toHaveLength(0)
  expect(methods).not.toContain('turn/interrupt')
})

test.each(['hostEpoch', 'profileId', 'subjectId'] as const)(
  '重挂后 %s 不匹配，不泄露路径，不改查或重投',
  async (field) => {
    sessions.set(pending, { entries: [selected] })
    currentIdentity = { ...host, [field]: 'another' }
    const page = await open({ current: { request: original, binding: host } })
    expect(page.view.checks).toEqual([])
    expect(page.view.path).toBe('')
    expect(page.view.prepared).toBe(false)
    expect(page.view.check).toBeUndefined()
    expect(start).not.toHaveBeenCalled()
    expect(admission).not.toHaveBeenCalled()
    expect(await entries()).toEqual([selected])
  },
)

test('重挂查空保留输入，只有显式重试沿原请求键发送，单击期间只发一次', async () => {
  sessions.set(pending, { entries: [selected] })
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  expect(page.view.path).toBe(path)
  expect(page.view.notice).toContain('未查到')
  expect(page.view.canSubmit).toBe(true)
  expect(start).not.toHaveBeenCalled()
  page.view.edit('别的文件')
  expect(page.view.path).toBe(path)
  const retry = page.view.submit
  retry()
  retry()
  await turn()
  expect(createThread).not.toHaveBeenCalled()
  expect(start.mock.calls).toEqual([[original]])
  expect(methods.slice(2)).toEqual([
    'workspace/read/admission',
    'workspace/read/grant/current',
    'workspace/read/start',
  ])
  expect(await entries()).toEqual([])
})

test('撤权后仍可核对已接纳的原任务，禁止重试，也不读取文件正文', async () => {
  sessions.set(pending, { entries: [selected] })
  getGrant.mockResolvedValueOnce(null)
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  expect(page.view.canSubmit).toBe(false)
  page.view.submit()
  page.view.check?.()
  await turn()
  expect(start).not.toHaveBeenCalled()
  expect(page.accept).toHaveBeenCalledTimes(1)
  expect(methods).not.toContain('workspace/read/result')
})

test('重试复核授权期间另一页结清，只核对原回执，保留较新的最近入口', async () => {
  sessions.set(pending, { entries: [selected] })
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  const newer = {
    ...host,
    receipt: { ...receipt, turnId: 'newer' },
    admissionOrder: 2,
  }
  getGrant.mockImplementationOnce(async () => {
    await write(recent, newer)
    await write(pending, undefined)
    return grantId
  })
  page.view.submit()
  await turn()
  expect(admission.mock.calls).toEqual([[original], [original]])
  expect(start).not.toHaveBeenCalled()
  expect(sessions.get(recent)).toEqual(newer)
  expect(page.accept).toHaveBeenCalledWith({
    turnId: receipt.turnId,
    hint: '最近入口未确认',
  })
})

test('独立请求按被选中时的身份核对，返回列表不移除记录，不将旧按钮改查另一请求', async () => {
  const second = {
    ...selected,
    admissionOrder: 2,
    request: { ...original, path: 'next', clientRequestId: 'new-key' },
  }
  sessions.set(pending, { entries: [selected, second] })
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  expect(page.view.checks.map((item) => item.path)).toEqual(['next', path])
  const action = page.view.checks[1]?.check
  action?.()
  await turn()
  expect(admission.mock.calls).toEqual([[original]])
  page.view.back?.()
  expect(page.view.prepared).toBe(false)
  expect(await entries()).toEqual([second, selected])
  await write(pending, { entries: [second] })
  await turn()
  action?.()
  await turn()
  expect(admission).toHaveBeenCalledTimes(1)
  expect(await entries()).toEqual([second])
})

test.each(['receipt', 'snapshot'])(
  '拒绝其他任务的 %s，保留登记供再次核对',
  async (stage) => {
    sessions.set(pending, { entries: [selected] })
    if (stage === 'receipt')
      admission.mockResolvedValueOnce({
        receipt: { ...receipt, threadId: 'wrong' },
      })
    else
      read.mockResolvedValueOnce({
        turn: { ...receipt, acceptedSeq: 500 },
        throughSeq: 501,
      })
    const page = await open()
    page.view.checks[0]?.check()
    await turn()
    expect(page.view.notice).toContain('未能核对')
    expect(page.accept).not.toHaveBeenCalled()
    expect(await entries()).toEqual([selected])
    expect(sessions.has(recent)).toBe(false)
  },
)

test('签名连接中断后回执不能跨连接交付，显式核对能续查原目标', async () => {
  const late = Promise.withResolvers<typeof receipt>()
  start.mockImplementationOnce(() => late.promise)
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  disconnected()
  late.resolve(receipt)
  await turn()
  expect(page.view.grant).toContain('断开')
  expect(page.view.path).toBe('')
  expect(page.accept).not.toHaveBeenCalled()
  page.view.check?.()
  await turn()
  expect(page.accept).toHaveBeenCalledTimes(1)
  expect(admission.mock.calls).toEqual(start.mock.calls)
})

test('会话登记失败仍保留本页请求，收起再展开按原输入核对，不宣称已更新最近入口', async () => {
  write.mockRejectedValueOnce(new Error('storage'))
  start.mockRejectedValueOnce(new Error('lost'))
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  expect(page.view.notice).toContain('仅在本页')
  expect(await entries()).toEqual([])
  page.close()
  const next = await open(page.local)
  expect(next.view.path).toBe(path)
  expect(next.view.notice).toContain('仅在本页')
  next.view.check?.()
  await turn()
  expect(next.accept).toHaveBeenCalledWith({
    turnId: receipt.turnId,
    hint: '最近入口未确认',
  })
  expect(next.local.current).toBeUndefined()
  expect(start).toHaveBeenCalledTimes(1)
})

test('Host 明确拒绝新请求的旧授予，只清除该请求，不能将未确认误报为成功', async () => {
  sessions.set(pending, { entries: [selected] })
  start.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'stale',
      data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
    }),
  )
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  expect(page.view.grant).toContain('失效')
  expect(page.view.prepared).toBe(false)
  expect(page.accept).not.toHaveBeenCalled()
  expect(await entries()).toEqual([selected])
})

test('改动文件名后旧提交动作失效，不能换目标或绕过相对路径校验', async () => {
  const page = await open()
  page.view.edit(path)
  const stale = page.view.submit
  page.view.edit('other.txt')
  stale()
  page.view.edit('../other.txt')
  stale()
  await turn()
  expect(createThread).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

test('断开后核对为空，再查原授予允许显式重试，旧的重试按钮不能重放', async () => {
  start.mockRejectedValueOnce(new Error('lost'))
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  disconnected()
  page.view.check?.()
  await turn()
  expect(page.view.canSubmit).toBe(false)
  page.view.refresh?.()
  await turn()
  expect(page.view.canSubmit).toBe(true)
  expect(admission).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledTimes(1)
  const retry = page.view.submit
  start.mockRejectedValueOnce(new Error('lost again'))
  retry()
  await turn()
  retry()
  await turn()
  expect(page.view.canSubmit).toBe(false)
  expect(start.mock.calls).toEqual([
    admission.mock.calls[0],
    admission.mock.calls[0],
  ])
  expect(createThread).toHaveBeenCalledTimes(1)
})

test.each([
  [HARNESS_ERROR_CODES.PERMISSION_DENIED, '无权提交'],
  [HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED, '未启用'],
  [HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT, '冲突'],
])('首次读取明确拒绝 %s 不遗留待核对记录', async (code, hint) => {
  start.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'private path',
      data: { code, retryable: false },
    }),
  )
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  expect(page.view.notice).toContain(hint)
  expect(page.view.notice).not.toContain('private path')
  expect(page.view.prepared).toBe(false)
  expect(await entries()).toEqual([])
  expect(page.accept).not.toHaveBeenCalled()
})

test('重试时的拒绝不能撤下首次结果未知的登记', async () => {
  sessions.set(pending, { entries: [selected] })
  admission.mockResolvedValueOnce({ receipt: null })
  start.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'denied',
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
    }),
  )
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  page.view.submit()
  await turn()
  expect(page.view.notice).toContain('无权提交')
  expect(page.view.canSubmit).toBe(false)
  expect(await entries()).toEqual([selected])
  page.view.check?.()
  await turn()
  expect(page.accept).toHaveBeenCalledTimes(1)
  expect(start.mock.calls).toEqual([[original]])
  expect(await entries()).toEqual([])
})

test('重挂发现不同授予，继续核对旧请求但不使用新工作区重发', async () => {
  sessions.set(pending, { entries: [selected] })
  getGrant.mockResolvedValueOnce(crypto.randomUUID())
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  expect(page.view.notice).toContain('授权已更换')
  expect(page.view.canSubmit).toBe(false)
  page.view.submit()
  page.view.check?.()
  await turn()
  expect(start).not.toHaveBeenCalled()
  expect(admission.mock.calls).toEqual([[original], [original]])
  expect(page.accept).toHaveBeenCalledTimes(1)
})

const requestDismissal = (
  page: Awaited<ReturnType<typeof open>>,
  index?: number,
) => {
  if (index === undefined) page.view.requestDismiss?.()
  else page.view.checks[index]?.requestDismiss?.()
  const prompt = page.view.confirmation
  if (!prompt) throw new Error('缺少移除确认')
  expect(prompt.acknowledged).toBe(false)
  prompt.confirm()
  expect(page.view.confirmation).toBe(prompt)
  prompt.acknowledge(true)
  const checked = page.view.confirmation
  if (!checked?.acknowledged) throw new Error('未记录勾选')
  return checked
}

test('列表精确移除，保留其他主体、最近回执、当前草稿和授权，确认不能复用', async () => {
  const second = {
    ...selected,
    admissionOrder: 2,
    request: { ...original, clientRequestId: 'other', path: 'other.txt' },
  }
  const foreign = { ...selected, admissionOrder: 3, subjectId: 'foreign' }
  const latest = { ...host, receipt, admissionOrder: 4 }
  sessions.set(recent, latest)
  sessions.set(pending, {
    entries: [foreign, second, selected],
    lastAdmissionOrder: 3,
  })
  const page = await open()
  page.view.edit('draft.txt')
  const before = [...methods]
  const old = requestDismissal(page, 1)
  expect(old.key).toBe('1')
  expect(page.view.canSubmit).toBe(false)
  page.view.submit()
  page.view.checks[0]?.check()
  page.view.choose()
  old.cancel()
  const fresh = requestDismissal(page, 1)
  old.confirm()
  expect(write).not.toHaveBeenCalled()
  fresh.confirm()
  fresh.confirm()
  await turn()
  expect(write).toHaveBeenCalledTimes(1)
  expect(sessions.get(pending)).toEqual({
    entries: [foreign, second],
    lastAdmissionOrder: 3,
  })
  expect(sessions.get(recent)).toEqual(latest)
  expect(page.view.path).toBe('draft.txt')
  expect(page.view.canSubmit).toBe(true)
  expect(page.view.checks.map((row) => row.key)).toEqual(['2'])
  expect(page.view.hasGrant).toBe(true)
  expect(choose).not.toHaveBeenCalled()
  expect(revoke).not.toHaveBeenCalled()
  expect(methods).toEqual(before)
})

test('本页未确认的读取显式移除后恢复空白输入，后续提交使用新键，不重用原动作', async () => {
  start.mockRejectedValueOnce(new Error('lost'))
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  const previous = page.view
  const sent = start.mock.calls[0]?.[0]
  const before = [...methods]
  const pendingChoice = requestDismissal(page)
  previous.check?.()
  previous.back?.()
  pendingChoice.confirm()
  await turn()
  expect(page.view.prepared).toBe(false)
  expect(page.view.locked).toBe(false)
  expect(page.view.canSubmit).toBe(false)
  expect(page.view.path).toBe('')
  expect(page.view.checks).toEqual([])
  expect(page.local.current).toBeUndefined()
  expect(sessions.get(pending)).toEqual({ entries: [], lastAdmissionOrder: 1 })
  previous.check?.()
  previous.submit()
  expect(methods).toEqual(before)
  page.view.edit('next.txt')
  page.view.submit()
  await turn()
  const next = WorkspaceReadStartParamsSchema.parse(start.mock.calls[1]?.[0])
  expect(next.path).toBe('next.txt')
  expect(next.clientRequestId).not.toBe(
    WorkspaceReadStartParamsSchema.parse(sent).clientRequestId,
  )
  expect(next.workspaceId).toBe(grantId)
  expect(start).toHaveBeenCalledTimes(2)
  expect(page.accept).toHaveBeenCalledTimes(1)
})

test('仅本页请求重开后可以放弃，绝不清理同键的持久记录，包括旧版序号 0', async () => {
  write.mockRejectedValueOnce(new Error('storage'))
  start.mockRejectedValueOnce(new Error('lost reply'))
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  const original = page.local.current?.request
  expect(original).toBeDefined()
  page.close()
  sessions.set(pending, { ...host, request: original })
  const next = await open(page.local)
  const before = [...methods]
  const old = requestDismissal(next)
  next.close()
  const active = await open(page.local)
  old.confirm()
  expect(active.view.prepared).toBe(true)
  expect(active.view.confirmation).toBeUndefined()
  const writes = write.mock.calls.length
  requestDismissal(active).confirm()
  await turn()
  expect(write.mock.calls.length).toBe(writes)
  expect(active.local.current).toBeUndefined()
  expect(active.view.path).toBe('')
  expect(active.view.locked).toBe(false)
  expect(active.view.checks[0]?.key).toBe('0')
  requestDismissal(active, 0).confirm()
  await turn()
  expect(sessions.get(pending)).toEqual({ entries: [], lastAdmissionOrder: 0 })
  expect(methods.slice(before.length)).toEqual([
    'workspace/read/grant/watch',
    'workspace/read/grant/current',
  ])
})

test('另一页移除已核对的原记录后自动释放输入，原重试键和确认失效', async () => {
  sessions.set(pending, { entries: [selected] })
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  const peer = await open()
  page.view.checks[0]?.check()
  await turn()
  expect(page.view.canSubmit).toBe(true)
  const old = page.view
  const obsolete = requestDismissal(page)
  const before = [...methods]
  requestDismissal(peer, 0).confirm()
  await turn()
  expect(page.view.confirmation).toBeUndefined()
  expect(page.view.prepared).toBe(false)
  expect(page.view.path).toBe('')
  expect(page.view.locked).toBe(false)
  expect(page.view.checks).toEqual([])
  expect(peer.view.checks).toEqual([])
  old.submit()
  old.check?.()
  obsolete.confirm()
  await turn()
  expect(methods).toEqual(before)
  expect(write).toHaveBeenCalledTimes(1)
  const reopened = await open()
  expect(reopened.view.checks).toEqual([])
})

test.each(['empty', 'receipt', 'snapshot'])(
  '核对 %s 在途时另一页移除，迟到结果不冻结表单或恢复入口',
  async (stage) => {
    sessions.set(pending, { entries: [selected] })
    const reply = Promise.withResolvers<unknown>()
    if (stage === 'snapshot') read.mockImplementationOnce(() => reply.promise)
    else admission.mockImplementationOnce(() => reply.promise)
    const page = await open()
    const peer = await open()
    const old = page.view.checks[0]
    old?.check()
    await turn()
    expect(page.view.busy).toBe(true)
    old?.requestDismiss?.()
    expect(page.view.confirmation).toBeUndefined()
    requestDismissal(peer, 0).confirm()
    await turn()
    reply.resolve(
      stage === 'snapshot'
        ? { turn: { ...receipt, status: 'completed' }, throughSeq: 7 }
        : { receipt: stage === 'empty' ? null : receipt },
    )
    await turn()
    expect(page.view.prepared).toBe(false)
    expect(page.view.locked).toBe(false)
    expect(page.view.path).toBe('')
    expect(page.view.checks).toEqual([])
    expect(page.accept).not.toHaveBeenCalled()
    expect(sessions.has(recent)).toBe(false)
    expect(read).toHaveBeenCalledTimes(stage === 'snapshot' ? 1 : 0)
    expect(start).not.toHaveBeenCalled()
  },
)

test('存储读取失败不释放原输入，移除失败必须重新确认，重读恢复后可完成移除', async () => {
  sessions.set(pending, { entries: [selected] })
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  const obsolete = requestDismissal(page)
  const before = [...methods]
  loadSession.mockRejectedValueOnce(new Error('storage unavailable'))
  for (const listener of watchers.get(pending) ?? []) listener()
  await turn()
  expect(page.view.path).toBe(path)
  expect(page.view.locked).toBe(true)
  expect(page.view.notice).toContain('无法读取待核对记录')
  expect(page.view.confirmation).toBeUndefined()
  obsolete.confirm()
  expect(write).not.toHaveBeenCalled()
  page.view.retryList?.()
  await turn()
  expect(page.view.retryList).toBeUndefined()
  const failed = requestDismissal(page)
  write.mockRejectedValueOnce(new Error('quota'))
  failed.confirm()
  await turn()
  expect(page.view.notice).toContain('无法移除')
  expect(page.view.path).toBe(path)
  expect(await entries()).toEqual([selected])
  failed.confirm()
  expect(write).toHaveBeenCalledTimes(1)
  requestDismissal(page).confirm()
  await turn()
  expect(page.view.notice).toBe('')
  expect(page.view.path).toBe('')
  expect(page.view.locked).toBe(false)
  expect(methods).toEqual(before)
})

test('本页未登记的请求核对成功后不能结清其他页面后来登记的同键请求', async () => {
  write.mockRejectedValueOnce(new Error('quota'))
  start.mockRejectedValueOnce(new Error('lost receipt'))
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  const request = page.local.current?.request
  if (!request) throw new Error('缺少本页请求')
  const replacement = { ...selected, request, admissionOrder: 7 }
  await write(pending, { entries: [replacement] })
  await turn()
  const writes = write.mock.calls.length
  page.view.check?.()
  await turn()
  expect(page.accept).toHaveBeenCalledTimes(1)
  expect(page.local.current).toBeUndefined()
  expect(admission.mock.calls).toEqual([[request]])
  expect(write).toHaveBeenCalledTimes(writes)
  expect(await entries()).toEqual([replacement])
  expect(sessions.has(recent)).toBe(false)
})

test('授权变动撤回确认，断连不能显示原路径，换主体不能沿用原选择', async () => {
  sessions.set(pending, { entries: [selected] })
  admission.mockResolvedValueOnce({ receipt: null })
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  const obsolete = requestDismissal(page)
  getGrant.mockResolvedValueOnce(null)
  changed()
  await turn()
  obsolete.confirm()
  expect(page.view.hasGrant).toBe(false)
  expect(page.view.canSubmit).toBe(false)
  expect(page.view.confirmation).toBeUndefined()
  disconnected()
  await turn()
  expect(page.view.path).toBe('')
  const offline = requestDismissal(page)
  expect(offline.detail).toBeUndefined()
  offline.cancel()
  currentIdentity = { ...host, subjectId: 'other-subject' }
  page.view.refresh?.()
  await turn()
  offline.confirm()
  expect(page.view.path).toBe('')
  expect(page.view.prepared).toBe(false)
  expect(page.view.checks).toEqual([])
  expect(write).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
  expect(revoke).not.toHaveBeenCalled()
})

test('未收到另一页面的变更提示时也要复查原登记，不用旧确认移除重建项', async () => {
  sessions.set(pending, { entries: [selected] })
  const page = await open()
  const old = requestDismissal(page, 0)
  const replacement = { ...selected, admissionOrder: 9 }
  sessions.set(pending, { entries: [replacement] })
  old.confirm()
  await turn()
  expect(write).not.toHaveBeenCalled()
  expect(page.view.checks.map((entry) => entry.key)).toEqual(['9'])
  expect(page.view.confirmation).toBeUndefined()
  expect(await entries()).toEqual([replacement])
})

test('另一页面移除时丢失变更提示，在途核对取得的回执不能再恢复或发布', async () => {
  sessions.set(pending, { entries: [selected] })
  const reply = Promise.withResolvers<unknown>()
  read.mockImplementationOnce(() => reply.promise)
  const page = await open()
  page.view.checks[0]?.check()
  await turn()
  sessions.set(pending, { entries: [], lastAdmissionOrder: 1 })
  reply.resolve({ turn: { ...receipt, status: 'completed' }, throughSeq: 7 })
  await turn()
  expect(page.view.checks).toEqual([])
  expect(page.view.locked).toBe(false)
  expect(page.accept).not.toHaveBeenCalled()
  expect(sessions.has(recent)).toBe(false)
  expect(write).not.toHaveBeenCalled()
})

test('确认后仍在等待会话锁，收起或更换授权均不再移除，也不能重用原确认', async () => {
  for (const cause of ['close', 'grant']) {
    sessions.set(pending, { entries: [selected] })
    const waiting = Promise.withResolvers<void>()
    const page = await open()
    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: {
        async request(
          _key: string,
          options: LockOptions,
          action: () => unknown,
        ) {
          await waiting.promise
          options.signal?.throwIfAborted()
          return action()
        },
      },
    })
    const pendingChoice = requestDismissal(page, 0)
    pendingChoice.confirm()
    expect(page.view.busy).toBe(true)
    if (cause === 'close') page.close()
    else changed()
    waiting.resolve()
    await turn()
    pendingChoice.confirm()
    expect(write).not.toHaveBeenCalled()
    expect(await entries()).toEqual([selected])
    page.close()
  }
})

test('登记通知丢失时仍跟踪本页提交，另一页移除后迟到的断连不能恢复未确认提示', async () => {
  const delivery = Promise.withResolvers<unknown>()
  start.mockImplementationOnce(() => delivery.promise)
  write.mockImplementationOnce(async (key, value) => {
    sessions.set(key, structuredClone(value))
  })
  const page = await open()
  page.view.edit(path)
  page.view.submit()
  await turn()
  const peer = await open()
  requestDismissal(peer, 0).confirm()
  await turn()
  delivery.reject(new Error('reply lost'))
  await turn()
  expect(page.view.prepared).toBe(false)
  expect(page.view.locked).toBe(false)
  expect(page.view.notice).toBe('')
  expect(page.view.path).toBe('')
  expect(page.view.check).toBeUndefined()
  expect(start).toHaveBeenCalledTimes(1)
  expect(admission).not.toHaveBeenCalled()
})
