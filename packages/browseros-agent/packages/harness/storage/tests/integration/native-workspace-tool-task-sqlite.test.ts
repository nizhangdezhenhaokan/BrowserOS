import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import type { ToolInvocationSnapshot } from '@browseros/harness-core-api/ports/tool-executor'
import { bindWindowsWorkspaceRoot } from '@browseros/harness-fs/backends/windows-read'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  NATIVE_CLIENT_CONNECT,
  NATIVE_CLIENT_CONNECTION,
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import {
  NATIVE_WORKSPACE_GRANT,
  NATIVE_WORKSPACE_GRANT_CAPABILITY,
  NATIVE_WORKSPACE_REVOKE,
  NativeWorkspaceGrantReceiptSchema,
  NativeWorkspaceRevokeReceiptSchema,
} from '@browseros/harness-protocol/native/workspace-grant'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import type { NativeWorkspaceTask } from '../../../../../apps/server/src/harness/native-workspace-task'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import {
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { directoryIdentity } from '../fixtures/native-workspace-identity'
import { waitForValue } from '../fixtures/tool-task'
import { connectWire } from '../fixtures/wire-client'

const nativeBind = bindWindowsWorkspaceRoot
const extensionId = 'a'.repeat(32)
const extensionOrigin = `chrome-extension://${extensionId}`
const checkpoints = new Map<string, () => void | Promise<void>>()
let opens = 0

// 使用原 Win32 后端，只在读块完成且原句柄仍被持有时暂挂。
mock.module('@browseros/harness-fs/backends/windows-read', () => ({
  bindWindowsWorkspaceRoot: (...args: Parameters<typeof nativeBind>) => {
    const read = nativeBind(...args)
    const checkpoint = checkpoints.get(args[0])
    return checkpoint === undefined
      ? read
      : (target: string, limit: number, check: () => void) =>
          read(target, limit, check, async () => {
            await checkpoint()
          })
  },
}))

function owner(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ host_epoch: string | null }, []>(
      'SELECT host_epoch FROM harness_host_ownership',
    )
    .get()?.host_epoch
}

function invocations(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ snapshot_json: string; dispatch_claimed: number }, []>(
      'SELECT snapshot_json, dispatch_claimed FROM harness_tool_invocations ORDER BY rowid',
    )
    .all()
    .map(({ snapshot_json, dispatch_claimed }) => ({
      call: JSON.parse(snapshot_json) as ToolInvocationSnapshot,
      claimed: dispatch_claimed,
    }))
}

function turnCount(path: string, threadId: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ count: number }, [string]>(
      'SELECT count(*) AS count FROM harness_turns WHERE thread_id = ?',
    )
    .get(threadId)?.count
}

async function completed(
  path: string,
  task: NativeWorkspaceTask,
  target: {
    readonly threadId: string
    readonly turnId: string
  },
) {
  await waitForValue(async () => {
    const { turn } = requireSuccess(await task.readTurn(target))
    if (turn.status === 'failed' || turn.status === 'interrupted')
      throw new Error(JSON.stringify({ turn, invocations: invocations(path) }))
    return turn.status === 'completed' ? turn : undefined
  })
}

async function start(
  path: string,
  composition: 'static' | 'cordis',
  authenticate?: (request: Request) => boolean,
  afterPreviewAuthorization?: () => Promise<void>,
  profileBinding = scope('fixture', 'read').principal,
) {
  const identity = {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding,
  }
  const options = createNativeProductOptions({
    database: path,
    identity,
    extensionId,
  })
  const input = new PassThrough()
  const ready = Promise.withResolvers<NativeWorkspaceTask>()
  type Reply = { id: number; result?: unknown; error?: { code: number } }
  let pending = Promise.withResolvers<Reply>()
  const listening = Promise.withResolvers<URL>()
  const run = runNativeHost({
    ...options,
    clientControl: {
      ...options.clientControl,
      onListening: listening.resolve,
      // 同主体的普通凭据用于检查权限是否严格绑定到兑换票的 socket。
      ...(authenticate && {
        authenticate: (request: Request) =>
          authenticate(request) ? identity.profileBinding : null,
      }),
    },
    identity,
    createHost(value) {
      const { bootstrap } = value
      const access = bootstrap.core.callerAccess
      return createHostLifecycle({
        ...value,
        composition,
        bootstrap: afterPreviewAuthorization
          ? {
              ...bootstrap,
              core: {
                ...bootstrap.core,
                callerAccess: {
                  ...access,
                  async resolve(caller, request, options) {
                    const decision = await access.resolve(
                      caller,
                      request,
                      options,
                    )
                    // 在真实 SQLite 读视图前后的原授权处安排撤权竞态。
                    if (request.method === 'workspace/read/result')
                      await afterPreviewAuthorization()
                    return decision
                  },
                },
              },
            }
          : bootstrap,
      })
    },
    input,
    output: new Writable({
      write(chunk, _encoding, done) {
        pending.resolve(JSON.parse(chunk.toString()))
        done()
      },
    }),
    onWorkspaceTaskReady: ready.resolve,
  })
  const task = await Promise.race([
    ready.promise,
    run.then(() => {
      throw new Error('产品 Host 提前退出')
    }),
  ])
  let sequence = 0
  async function request(method: string, params?: object) {
    const id = ++sequence
    pending = Promise.withResolvers<Reply>()
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    const reply = await Promise.race([
      pending.promise,
      run.then(() => {
        throw new Error('产品 Host 在回执前退出')
      }),
    ])
    expect(reply.id).toBe(id)
    return reply
  }
  const binding = {
    hostEpoch: options.bootstrap.hostEpoch,
    profileBinding: identity.profileBinding,
  }
  async function ticketHeaders() {
    const issued = await request(NATIVE_CLIENT_CONNECT, { extensionId })
    const { ticket } = NativeClientConnectionSchema.parse(issued.result)
    return {
      origin: extensionOrigin,
      'sec-websocket-protocol': `${NATIVE_CLIENT_WEBSOCKET_PROTOCOL}, ${NATIVE_CLIENT_TICKET_PREFIX}${ticket}`,
    }
  }
  return {
    input,
    run,
    task,
    request,
    binding,
    url: listening.promise,
    ticketHeaders,
    async handshake() {
      const reply = await request(HOST_IPC_HANDSHAKE_METHOD, {
        ...identity,
        ipcVersion: HOST_IPC_VERSION,
        workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY,
        clientConnection: NATIVE_CLIENT_CONNECTION,
      })
      expect(
        HostIpcHandshakeResultSchema.parse(reply.result).capabilities
          .workspaceGrant,
      ).toBe(NATIVE_WORKSPACE_GRANT_CAPABILITY)
    },
    async grant(root: string, revision: number) {
      const reply = await request(NATIVE_WORKSPACE_GRANT, {
        ...binding,
        root,
        revision,
        directoryIdentity: directoryIdentity(root),
      })
      return NativeWorkspaceGrantReceiptSchema.parse(reply.result).workspaceId
    },
    async revoke(workspaceId: string) {
      const reply = await request(NATIVE_WORKSPACE_REVOKE, {
        ...binding,
        workspaceId,
      })
      return NativeWorkspaceRevokeReceiptSchema.parse(reply.result).revoked
    },
    async connect() {
      return connectWire(await listening.promise, await ticketHeaders())
    },
  }
}

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)
for (const composition of ['static', 'cordis'] as const) {
  windows(
    `${composition} 换票恢复同代授予，替换、撤权和换代后核对原状态`,
    () =>
      withSqliteFile(async (path) => {
        const root = join(dirname(path), 'current-grant')
        await mkdir(root)
        const method = 'workspace/read/grant/current'
        const f = await start(
          path,
          composition,
          (request) =>
            request.headers.get('authorization') === 'Bearer same-profile',
        )
        const wires: Awaited<ReturnType<typeof f.connect>>[] = []
        try {
          await f.handshake()
          const initial = await f.connect()
          wires.push(initial)
          const { session } = await initial.initialize()
          expect(await initial.result(method, undefined)).toEqual({
            workspaceId: null,
          })
          const empty = requireSuccess(f.task.readCurrentGrant())
          const workspaceId = await f.grant(root, 1)
          expect(empty.canDeliver()).toBe(false)

          // 重开页面使用新连接；普通凭据即使属于同一 Profile 也无法查询。
          await initial.disconnect()
          const reopened = await f.connect()
          wires.push(reopened)
          expect((await reopened.initialize()).session.connectionId).not.toBe(
            session.connectionId,
          )
          expect(await reopened.result(method, undefined)).toEqual({
            workspaceId,
          })
          const ordinary = connectWire(await f.url, {
            origin: extensionOrigin,
            authorization: 'Bearer same-profile',
          })
          wires.push(ordinary)
          await ordinary.initialize()
          expect(
            (await ordinary.call(method, undefined)).error.data,
          ).toMatchObject({
            code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
          })

          const original = requireSuccess(f.task.readCurrentGrant())
          const replacement = await f.grant(root, 2)
          expect(replacement).not.toBe(workspaceId)
          expect(original.canDeliver()).toBe(false)
          expect(await f.revoke(workspaceId)).toBe(false)
          expect(await reopened.result(method, undefined)).toEqual({
            workspaceId: replacement,
          })
          const beforeRevoke = requireSuccess(f.task.readCurrentGrant())
          expect(await f.revoke(replacement)).toBe(true)
          expect(beforeRevoke.canDeliver()).toBe(false)
          expect(await reopened.result(method, undefined)).toEqual({
            workspaceId: null,
          })
          expect(invocations(path)).toEqual([])

          const foreignPath = join(dirname(path), 'foreign.sqlite')
          const foreign = await start(
            foreignPath,
            composition,
            undefined,
            undefined,
            {
              ...f.binding.profileBinding,
              profileId: 'foreign-profile',
            },
          )
          try {
            await foreign.handshake()
            const wrongProfile = connectWire(
              await f.url,
              await foreign.ticketHeaders(),
            )
            wires.push(wrongProfile)
            await expect(wrongProfile.initialize()).rejects.toThrow()
          } finally {
            foreign.input.end()
            await foreign.run
          }
          // 保持一个原授权直到 EOF，后继同 Profile 的新代从空授予开始。
          await f.grant(root, 3)
        } finally {
          f.input.end()
          await f.run
          await Promise.all(wires.map((wire) => wire.close()))
        }
        expect(owner(path)).toBeNull()
        const successor = await start(path, composition)
        try {
          await successor.handshake()
          const reopened = await successor.connect()
          try {
            const { hostEpoch } = await reopened.initialize()
            expect(hostEpoch).not.toBe(f.binding.hostEpoch)
            expect(await reopened.result(method, undefined)).toEqual({
              workspaceId: null,
            })
            expect(invocations(path)).toEqual([])
          } finally {
            await reopened.close()
          }
        } finally {
          successor.input.end()
          await successor.run
        }
        expect(owner(path)).toBeNull()
      }),
    15_000,
  )

  windows(
    `${composition} 定向预览沿用原文件结果、当前授予和唯一派发`,
    () =>
      withSqliteFile(async (path) => {
        const root = join(dirname(path), 'preview')
        const file = join(root, 'file.txt')
        const prefix = `\uFEFF${'a'.repeat(8186)}\r\n`
        const source = `${prefix}😀尾部`
        await mkdir(root)
        await writeFile(file, source)
        const reached = Promise.withResolvers<boolean>()
        const release = Promise.withResolvers<void>()
        let checks: number | undefined
        const f = await start(
          path,
          composition,
          (request) =>
            request.headers.get('authorization') === 'Bearer same-profile',
          async () => {
            if (checks !== undefined && ++checks === 2) {
              reached.resolve(true)
              await release.promise
            }
          },
        )
        const wires: Awaited<ReturnType<typeof f.connect>>[] = []
        const ordinary = connectWire(await f.url, {
          origin: extensionOrigin,
          authorization: 'Bearer same-profile',
        })
        wires.push(ordinary)
        const unsupported = HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED
        const stale = HARNESS_ERROR_CODES.STALE_RESOURCE
        try {
          await f.handshake()
          const signed = await f.connect()
          wires.push(signed)
          await signed.initialize()
          await ordinary.initialize()
          const {
            thread: { threadId },
          } = await signed.result('workspace/read/thread/create', undefined)
          const workspaceId = await f.grant(root, 1)
          const request = {
            threadId,
            workspaceId,
            path: 'file.txt',
            clientRequestId: 'preview',
          }
          const receipt = await signed.result('workspace/read/start', request)
          await completed(path, f.task, receipt)
          const target = { threadId, turnId: receipt.turnId }
          const preview = {
            ...target,
            text: prefix,
            bytes: Buffer.byteLength(source),
            omittedBytes: Buffer.byteLength('😀尾部'),
          }
          expect(
            (await ordinary.call('workspace/read/result', target)).error.data,
          ).toMatchObject({ code: unsupported })
          expect(await signed.result('workspace/read/result', target)).toEqual(
            preview,
          )
          const original = invocations(path)
          expect(original).toHaveLength(1)
          expect(original[0]?.claimed).toBe(1)

          // 本次结果已经结算，文件改写和新的连接票都只影响查询会话。
          await writeFile(file, '文件后来被改写')
          await signed.disconnect()
          const resumed = await f.connect()
          wires.push(resumed)
          await resumed.initialize()
          expect(await resumed.result('workspace/read/result', target)).toEqual(
            preview,
          )
          expect(
            (
              await resumed.call('workspace/read/result', {
                ...target,
                turnId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: stale })

          checks = 0
          const pending = resumed.call('workspace/read/result', target)
          void pending.catch(() => {})
          await waitForValue(() =>
            Promise.race([reached.promise, Bun.sleep(10)]),
          )
          expect(await f.revoke(workspaceId)).toBe(true)
          release.resolve()
          expect((await pending).error.data).toMatchObject({ code: stale })
          expect(await resumed.result('workspace/read/start', request)).toEqual(
            receipt,
          )
          expect(
            (
              await resumed.call('workspace/read/start', {
                ...request,
                clientRequestId: 'after-revoke',
              })
            ).error.data,
          ).toMatchObject({ code: stale })
          const replacement = await f.grant(root, 2)
          expect(replacement).not.toBe(workspaceId)
          expect(await f.revoke(workspaceId)).toBe(false)
          expect(
            (await resumed.call('workspace/read/result', target)).error.data,
          ).toMatchObject({ code: stale })
          expect(invocations(path)).toEqual(original)
          // 旧 ID 的重复撤销保留后继授予，后继仍能被独立撤销。
          expect(await f.revoke(replacement)).toBe(true)
        } finally {
          release.resolve()
          f.input.end()
          await f.run
          await Promise.all(wires.map((wire) => wire.close()))
        }
        expect(owner(path)).toBeNull()
      }),
    15_000,
  )

  windows(
    `${composition} 扩展票据隔离、原请求续接及精确取消`,
    () =>
      withSqliteFile(async (path) => {
        const root = join(dirname(path), 'workspace')
        const privateText = 'stage-12-private-file-text'
        await mkdir(root)
        await writeFile(join(root, 'file.txt'), privateText)
        const f = await start(
          path,
          composition,
          (request) =>
            request.headers.get('authorization') === 'Bearer same-profile',
        )
        const entered = Promise.withResolvers<boolean>()
        const release = Promise.withResolvers<void>()
        checkpoints.set(root, async () => {
          entered.resolve(true)
          await release.promise
        })
        const ordinary = connectWire(await f.url, {
          origin: extensionOrigin,
          authorization: 'Bearer same-profile',
        })
        let signed: Awaited<ReturnType<typeof f.connect>> | undefined
        let resumed: Awaited<ReturnType<typeof f.connect>> | undefined
        const codes = HARNESS_ERROR_CODES
        try {
          await f.handshake()
          await ordinary.initialize()
          const headers = await f.ticketHeaders()
          signed = connectWire(await f.url, headers)
          const signedSession = (await signed.initialize()).session
          const reused = connectWire(await f.url, headers)
          try {
            await expect(reused.initialize()).rejects.toThrow()
          } finally {
            await reused.close()
          }
          expect(
            (await ordinary.call('workspace/read/thread/create', undefined))
              .error.data,
          ).toMatchObject({ code: codes.CAPABILITY_UNSUPPORTED })
          expect(
            (await signed.call('thread/create', {})).error.data,
          ).toMatchObject({ code: codes.PERMISSION_DENIED })
          const {
            thread: { threadId },
          } = await signed.result('workspace/read/thread/create', undefined)
          expect(signedSession.profileId).toBe(
            f.binding.profileBinding.profileId,
          )
          const workspaceId = await f.grant(root, 1)
          const request = {
            threadId,
            workspaceId,
            path: 'file.txt',
            clientRequestId: 'extension-one',
          }
          expect(
            (await ordinary.call('workspace/read/start', request)).error.data,
          ).toMatchObject({ code: codes.CAPABILITY_UNSUPPORTED })
          expect(
            (await ordinary.call('workspace/read/admission', request)).error
              .data,
          ).toMatchObject({ code: codes.CAPABILITY_UNSUPPORTED })
          expect(
            await signed.result('workspace/read/admission', request),
          ).toEqual({
            receipt: null,
          })
          expect(turnCount(path, threadId)).toBe(0)
          expect(invocations(path)).toEqual([])
          expect(
            (
              await signed.call('workspace/read/start', {
                ...request,
                workspaceId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: codes.STALE_RESOURCE })

          // 丢弃发送后的本地等待，直到原生句柄证明调用已经进入。
          const abandon = new AbortController()
          const pending = signed.result('workspace/read/start', request, {
            signal: abandon.signal,
          })
          abandon.abort(new Error('模拟没有收到接纳回执'))
          await expect(pending).rejects.toThrow('模拟没有收到接纳回执')
          await waitForValue(() =>
            Promise.race([entered.promise, Bun.sleep(10)]),
          )
          await signed.disconnect()
          const [original] = invocations(path)
          if (!original) throw new Error('原调用缺少工具账本')
          expect(original).toMatchObject({ claimed: 1 })

          resumed = await f.connect()
          const session = (await resumed.initialize()).session
          expect(session.connectionId).not.toBe(signedSession.connectionId)
          const { receipt } = await resumed.result(
            'workspace/read/admission',
            request,
          )
          if (!receipt) throw new Error('原任务已进入但未核对到接纳回执')
          const target = { threadId, turnId: receipt.turnId }
          const reading = await resumed.result('turn/read', target)
          expect(
            (await resumed.call('workspace/read/result', target)).error.data,
          ).toMatchObject({ code: codes.STALE_RESOURCE })
          expect(reading.turn).toMatchObject({
            ...target,
            status: 'running',
            acceptedSeq: receipt.acceptedSeq,
          })
          expect(JSON.stringify(reading)).not.toContain(privateText)
          expect(
            (await ordinary.call('turn/interrupt', target)).error.data,
          ).toMatchObject({ code: codes.PERMISSION_DENIED })
          expect(
            (
              await resumed.call('workspace/read/admission', {
                ...request,
                path: 'different.txt',
              })
            ).error.data,
          ).toMatchObject({ code: codes.REQUEST_ID_CONFLICT })
          expect(
            (
              await resumed.call('workspace/read/admission', {
                ...request,
                workspaceId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: codes.REQUEST_ID_CONFLICT })
          expect(invocations(path)).toEqual([original])
          await resumed.call('turn/interrupt', {
            ...target,
            turnId: crypto.randomUUID(),
          })
          expect((await resumed.result('turn/read', target)).turn.status).toBe(
            'running',
          )
          expect((await resumed.result('turn/interrupt', target)).status).toBe(
            'cancelling',
          )
          expect(owner(path)).toBe(f.binding.hostEpoch)
          release.resolve()
          const reader = resumed
          const terminal = await waitForValue(async () => {
            const { turn } = await reader.result('turn/read', target)
            return isTerminalTurnStatus(turn.status) ? turn : undefined
          })
          expect(terminal.status).toBe('cancelled')
          expect(
            (await resumed.call('workspace/read/result', target)).error.data,
          ).toMatchObject({ code: codes.STALE_RESOURCE })
          expect(await f.revoke(workspaceId)).toBe(true)
          expect(
            await resumed.result('workspace/read/admission', request),
          ).toEqual({
            receipt,
          })
          expect(turnCount(path, threadId)).toBe(1)
          expect(invocations(path)).toEqual([
            expect.objectContaining({
              claimed: 1,
              call: expect.objectContaining({
                invocationId: original?.call.invocationId,
                output: null,
              }),
            }),
          ])
        } finally {
          release.resolve()
          checkpoints.delete(root)
          f.input.end()
          await f.run
          await Promise.all([
            ordinary.close(),
            signed?.close(),
            resumed?.close(),
          ])
        }
        expect(owner(path)).toBeNull()
      }),
    15_000,
  )

  windows(
    `${composition} 持已确认回执换票接续在途读取，只取消原 Turn`,
    () =>
      withSqliteFile(async (path) => {
        const root = join(dirname(path), 'restore-receipt')
        const contents = '接续原任务时不向状态查询交付的正文'
        await mkdir(root)
        await writeFile(join(root, 'file.txt'), contents)
        const f = await start(path, composition)
        const entered = Promise.withResolvers<boolean>()
        const release = Promise.withResolvers<void>()
        const wires: Awaited<ReturnType<typeof f.connect>>[] = []
        checkpoints.set(root, async () => {
          entered.resolve(true)
          await release.promise
        })
        try {
          await f.handshake()
          const first = await f.connect()
          wires.push(first)
          const originalConnection = await first.initialize()
          const workspaceId = await f.grant(root, 1)
          const {
            thread: { threadId },
          } = await first.result('workspace/read/thread/create', undefined)
          const receipt = await first.result('workspace/read/start', {
            threadId,
            workspaceId,
            path: 'file.txt',
            clientRequestId: 'resume-acknowledged',
          })
          await waitForValue(() =>
            Promise.race([entered.promise, Bun.sleep(10)]),
          )
          const original = invocations(path)
          expect(original).toHaveLength(1)
          expect(original[0]?.claimed).toBe(1)
          await first.disconnect()

          // 新页面拿到的只是已确认回执，从原 ID 开始观察。
          const reopened = await f.connect()
          wires.push(reopened)
          const recoveryConnection = await reopened.initialize()
          expect(recoveryConnection.hostEpoch).toBe(
            originalConnection.hostEpoch,
          )
          expect(recoveryConnection.session).toMatchObject({
            profileId: originalConnection.session.profileId,
            subjectId: originalConnection.session.subjectId,
          })
          expect(recoveryConnection.session.connectionId).not.toBe(
            originalConnection.session.connectionId,
          )
          const target = { threadId: receipt.threadId, turnId: receipt.turnId }
          const readTurn = () => reopened.result('turn/read', target)
          const running = await readTurn()
          expect(running.turn).toMatchObject({
            ...target,
            acceptedSeq: receipt.acceptedSeq,
            status: 'running',
          })
          expect(JSON.stringify(running)).not.toContain(contents)
          expect(invocations(path)).toEqual(original)

          // 用户的显式取消指向原 Turn；撤权后仍可查询它的退出状态。
          expect((await reopened.result('turn/interrupt', target)).status).toBe(
            'cancelling',
          )
          expect(await f.revoke(workspaceId)).toBe(true)
          expect((await readTurn()).turn.status).toBe('cancelling')
          release.resolve()
          const terminal = await waitForValue(async () => {
            const { turn } = await readTurn()
            return isTerminalTurnStatus(turn.status) ? turn : undefined
          })
          expect(terminal).toMatchObject({
            ...target,
            acceptedSeq: receipt.acceptedSeq,
            status: 'cancelled',
          })
          const final = invocations(path)
          expect(final).toHaveLength(1)
          expect(final[0]).toMatchObject({
            claimed: 1,
            call: {
              invocationId: original[0]?.call.invocationId,
              output: null,
            },
          })
        } finally {
          release.resolve()
          checkpoints.delete(root)
          f.input.end()
          await f.run
          await Promise.all(wires.map((wire) => wire.close()))
        }
        expect(owner(path)).toBeNull()
      }),
    15_000,
  )

  windows(
    `${composition} 产品 ToolTask 固定授予并按原请求结算`,
    () =>
      withSqliteFile(async (path) => {
        const root = join(dirname(path), 'one')
        const other = join(dirname(path), 'two')
        await Promise.all([mkdir(root), mkdir(other)])
        await Promise.all([
          writeFile(join(root, 'file.txt'), '原授予文本'),
          writeFile(join(other, 'file.txt'), '替换授予文本'),
        ])
        const f = await start(path, composition)
        checkpoints.set(root, () => {
          opens++
        })
        checkpoints.set(other, () => {
          opens++
        })
        try {
          await f.handshake()
          const threadId = requireSuccess(await f.task.createThread()).thread
            .threadId
          const foreign = await f.request(NATIVE_WORKSPACE_GRANT, {
            ...f.binding,
            profileBinding: {
              ...f.binding.profileBinding,
              profileId: 'foreign-profile',
            },
            root,
            revision: 1,
            directoryIdentity: directoryIdentity(root),
          })
          expect(foreign.error?.code).toBe(-32600)
          expect(invocations(path)).toEqual([])
          const client = await f.connect()
          try {
            const initialization = await client.initialize()
            expect(initialization.capabilities.drivers).toEqual([])
            const deniedStart = await client.call('turn/start', {
              threadId,
              clientRequestId: 'blocked-connection',
              input: [{ type: 'text', text: 'file.txt' }],
            })
            expect(deniedStart.error).toMatchObject({
              data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED },
            })
            expect(invocations(path)).toEqual([])
          } finally {
            await client.close()
          }
          const workspaceId = await f.grant(root, 1)
          const command = {
            threadId,
            workspaceId,
            clientRequestId: 'original',
            path: 'file.txt',
          }
          const before = opens
          expect(
            await f.task.start({
              ...command,
              workspaceId: crypto.randomUUID(),
            }),
          ).toMatchObject({
            ok: false,
            error: { data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE } },
          })
          expect(opens).toBe(before)
          const first = requireSuccess(await f.task.start(command))
          const duplicate = requireSuccess(await f.task.start(command))
          expect(duplicate).toEqual(first)
          const { turnId } = first
          await completed(path, f.task, { threadId, turnId })
          const calls = invocations(path)
          expect(calls).toHaveLength(1)
          expect(calls[0]).toMatchObject({
            claimed: 1,
            call: {
              status: 'succeeded',
              origin: { source: 'tool-task', turn: { turnId } },
              intent: {
                context: {
                  resources: {
                    workspace: {
                      namespace: 'workspace',
                      resourceId: workspaceId,
                    },
                  },
                },
              },
              output: { value: { text: '原授予文本' } },
            },
          })
          const replacement = await f.grant(other, 2)
          expect(requireSuccess(await f.task.start(command))).toEqual(first)
          for (const changed of [
            { workspaceId: replacement },
            { path: 'different.txt' },
          ]) {
            expect(
              await f.task.start({ ...command, ...changed }),
            ).toMatchObject({
              ok: false,
              error: {
                data: { code: HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT },
              },
            })
          }
          expect(
            await f.task.start({ ...command, clientRequestId: 'stale' }),
          ).toMatchObject({
            ok: false,
            error: { data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE } },
          })
          expect(invocations(path)).toEqual(calls)
          expect(opens).toBeGreaterThan(before)
          const next = requireSuccess(
            await f.task.start({
              ...command,
              workspaceId: replacement,
              clientRequestId: 'replacement',
            }),
          )
          await completed(path, f.task, next)
          const settled = invocations(path)
          expect(settled).toHaveLength(2)
          expect(settled[0]).toEqual(calls[0])
          expect(settled[1]).toMatchObject({
            claimed: 1,
            call: {
              status: 'succeeded',
              output: { value: { text: '替换授予文本' } },
            },
          })
          // 新代可返回已结算的原凭据，旧授予仍不能产生新派发。
          f.input.end()
          await f.run
          const restarted = await start(path, composition)
          try {
            expect(restarted.binding.hostEpoch).not.toBe(f.binding.hostEpoch)
            expect(requireSuccess(await restarted.task.start(command))).toEqual(
              first,
            )
            expect(
              await restarted.task.start({
                ...command,
                clientRequestId: 'new-epoch',
              }),
            ).toMatchObject({
              ok: false,
              error: { data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE } },
            })
            expect(invocations(path)).toEqual(settled)
          } finally {
            restarted.input.end()
            await restarted.run
          }
        } finally {
          checkpoints.delete(root)
          checkpoints.delete(other)
          f.input.end()
          await f.run
        }
        expect(owner(path)).toBeNull()
      }),
    15_000,
  )

  for (const stop of ['revoke', 'interrupt'] as const)
    windows(
      `${composition} 产品 ToolTask ${stop} 期间 SQLite writer 仍归原读句柄`,
      () =>
        withSqliteFile(async (path) => {
          const root = join(dirname(path), 'chosen')
          const moved = join(dirname(path), 'closed')
          await mkdir(root)
          const contents = '撤权后丢弃这段正文'
          await writeFile(join(root, 'file.txt'), contents)
          const f = await start(path, composition)
          const entered = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          checkpoints.set(root, async () => {
            entered.resolve()
            await release.promise
          })
          try {
            await f.handshake()
            const threadId = requireSuccess(await f.task.createThread()).thread
              .threadId
            const workspaceId = await f.grant(root, 1)
            const { turnId } = requireSuccess(
              await f.task.start({
                threadId,
                workspaceId,
                clientRequestId: 'revoked',
                path: 'file.txt',
              }),
            )
            await Promise.race([
              entered.promise,
              Bun.sleep(3500).then(() => {
                throw new Error(
                  `未观察到原生文件句柄 ${JSON.stringify(invocations(path))}`,
                )
              }),
            ])
            const before = invocations(path)
            expect(before).toHaveLength(1)
            expect(before[0]?.claimed).toBe(1)
            if (stop === 'revoke') {
              expect(await f.revoke(workspaceId)).toBe(true)
              expect(await f.revoke(workspaceId)).toBe(false)
            } else {
              expect(
                requireSuccess(await f.task.interruptTurn({ threadId, turnId }))
                  .status,
              ).toBe('cancelling')
            }
            f.input.end()
            await expect(rename(root, moved)).rejects.toThrow()
            expect(owner(path)).toBe(f.binding.hostEpoch)
            release.resolve()
            await f.run
            await rename(root, moved)
            const after = invocations(path)
            expect(after).toHaveLength(1)
            expect(after[0]).toMatchObject({
              claimed: 1,
              call: {
                invocationId: before[0]?.call.invocationId,
                origin: { turn: { turnId } },
                output: null,
              },
            })
            expect(JSON.stringify(after)).not.toContain(contents)
            expect(owner(path)).toBeNull()
            const successor = await createSqliteStorage(
              sqliteOptions(path, 'workspace-task-successor'),
            )
            try {
              expect(owner(path)).toBe('workspace-task-successor')
            } finally {
              await successor.owner.close()
            }
          } finally {
            release.resolve()
            checkpoints.delete(root)
            f.input.end()
            await f.run
          }
        }),
      15_000,
    )

  for (const sent of [false, true]) {
    windows(
      `${composition} 原取消${sent ? '回执丢失' : '未发送'}后换票只读续查同一执行`,
      () =>
        withSqliteFile(async (path) => {
          const root = join(dirname(path), 'cancel-recovery')
          const moved = join(dirname(path), 'closed')
          await mkdir(root)
          await writeFile(join(root, 'file.txt'), '原调用正文')
          const f = await start(path, composition)
          const entered = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          checkpoints.set(root, () => {
            entered.resolve()
            return release.promise
          })
          let signed: Awaited<ReturnType<typeof f.connect>> | undefined
          let reopened: Awaited<ReturnType<typeof f.connect>> | undefined
          try {
            await f.handshake()
            signed = await f.connect()
            const originalSession = (await signed.initialize()).session
            const workspaceId = await f.grant(root, 1)
            const {
              thread: { threadId },
            } = await signed.result('workspace/read/thread/create', undefined)
            const receipt = await signed.result('workspace/read/start', {
              threadId,
              workspaceId,
              clientRequestId: 'cancel-recovery',
              path: 'file.txt',
            })
            const target = { threadId, turnId: receipt.turnId }
            await waitForValue(() =>
              Promise.race([entered.promise.then(() => true), Bun.sleep(10)]),
            )
            const original = invocations(path)
            expect(original).toHaveLength(1)
            expect(original[0]?.claimed).toBe(1)

            // 正式 Client 在发送前检查取消信号，也能在发送后仅丢弃本地回执等待。
            const abandon = new AbortController()
            const lost = new Error('取消回执未确认')
            if (!sent) abandon.abort(lost)
            const attempt = signed.result('turn/interrupt', target, {
              signal: abandon.signal,
            })
            abandon.abort(lost)
            await expect(attempt).rejects.toThrow(lost.message)
            await signed.disconnect()

            reopened = await f.connect()
            const reader = reopened
            expect((await reader.initialize()).session.connectionId).not.toBe(
              originalSession.connectionId,
            )
            const expected = sent ? 'cancelling' : 'running'
            await waitForValue(async () => {
              const { turn } = await reader.result('turn/read', target)
              expect(turn.acceptedSeq).toBe(receipt.acceptedSeq)
              return turn.status === expected ? turn : undefined
            })
            expect(owner(path)).toBe(f.binding.hostEpoch)
            await expect(rename(root, moved)).rejects.toThrow()
            if (sent) {
              expect(await f.revoke(workspaceId)).toBe(true)
              expect(
                (await reader.result('turn/read', target)).turn.status,
              ).toBe('cancelling')
            }
            release.resolve()
            const terminal = await waitForValue(async () => {
              const { turn } = await reader.result('turn/read', target)
              return isTerminalTurnStatus(turn.status) ? turn : undefined
            })
            expect(terminal).toMatchObject({
              ...target,
              acceptedSeq: receipt.acceptedSeq,
              status: sent ? 'cancelled' : 'completed',
            })
            const settled = invocations(path)
            expect(settled).toHaveLength(1)
            expect(settled[0]).toMatchObject({
              claimed: 1,
              call: {
                invocationId: original[0]?.call.invocationId,
                origin: { turn: target },
              },
            })
            if (sent)
              expect(settled[0]).toMatchObject({ call: { output: null } })
          } finally {
            release.resolve()
            checkpoints.delete(root)
            await reopened?.close()
            await signed?.close()
            f.input.end()
            await f.run
          }
          expect(owner(path)).toBeNull()
        }),
      15_000,
    )
  }
}
