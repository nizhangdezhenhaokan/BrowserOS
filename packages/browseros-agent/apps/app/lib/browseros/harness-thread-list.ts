import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  maxPendingTurnLocators,
  ThreadDirectoryError,
  type ThreadDirectoryReader,
  type ThreadDirectoryScope,
  type ThreadLocator,
  type ThreadReadOptions,
} from '@browseros/harness-client-ui/thread-history'
import { DriverKindSchema } from '@browseros/harness-protocol/app/capabilities'
import {
  isDirectoryThread,
  ThreadListResultSchema,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { z } from 'zod'
import { createBrowserOSHarnessClient } from './harness-connection'
import {
  captureHarnessReceiptBinding,
  harnessReceiptBindingSchema,
  sameHarnessReceiptBinding,
} from './harness-session-receipt'
import { withShortHarnessConnection } from './harness-short-connection'
import { isRegularHarnessWindow } from './harness-sidebar-progress'
import {
  unsupportedHarnessCapability,
  waitForHarnessReconnect,
} from './harness-subscription'

const key = 'browseros.harness.thread-selection.v1'
const turnReference = z.strictObject({
  turnId: z.string().min(1),
  throughSeq: z.int().positive(),
})
// 每个面板只记上一次已核对的定位。标题、游标、快照和连接票都不进入存储。
const locator = z.strictObject({
  scope: harnessReceiptBindingSchema,
  threadId: z.string().min(1),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
  throughSeq: z.int().positive().exactOptional(),
  historyThroughSeq: z.int().positive().exactOptional(),
  turns: z
    .strictObject({
      last: turnReference.exactOptional(),
      prior: turnReference.exactOptional(),
      open: turnReference
        .extend({
          executionOpen: z.literal(true).exactOptional(),
          delegationOpen: z.literal(true).exactOptional(),
          summaryOpen: z.literal(true).exactOptional(),
          previewOpen: z.literal(true).exactOptional(),
          exact: z.literal(true).exactOptional(),
        })
        .exactOptional(),
      pending: z
        .array(turnReference)
        .max(maxPendingTurnLocators)
        .exactOptional(),
    })
    .exactOptional(),
  agentDefinitionId: z.string().min(1),
  driver: DriverKindSchema,
  archived: z.boolean(),
})
const pageSize = 16
type Client = ReturnType<typeof createBrowserOSHarnessClient>
class Disconnected extends Error {}

/** 只有明确来自 history/read 的拒绝可保留已授权目录，握手或 thread/read 失败必须撤下旧元数据。 */
export function threadReadError(
  error: unknown,
  resource: ThreadDirectoryError['resource'],
) {
  if (unsupportedHarnessCapability(error))
    return new ThreadDirectoryError('unsupported', resource)
  if (error instanceof JsonRpcResponseError) {
    const code = HarnessErrorDataSchema.safeParse(error.data).data?.code
    if (code === HARNESS_ERROR_CODES.PERMISSION_DENIED)
      return new ThreadDirectoryError('denied', resource)
    if (code === HARNESS_ERROR_CODES.STALE_RESOURCE)
      return new ThreadDirectoryError('stale', resource)
  }
  return error
}

/** 每次读取重新握手。换票只允许继续原主体的只读请求，不把旧游标或 Thread 发给新主体。 */
export async function readSignedThread<T>(
  expected: ThreadDirectoryScope | undefined,
  { signal, reconnecting }: ThreadReadOptions,
  request: (
    client: Client,
    scope: ThreadDirectoryScope,
    signal: AbortSignal,
  ) => Promise<T>,
): Promise<T> {
  let original = expected
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    if (!(await isRegularHarnessWindow()))
      throw new ThreadDirectoryError('denied')
    try {
      return await withShortHarnessConnection(
        signal,
        createBrowserOSHarnessClient,
        async (client, lifetime, connection) => {
          const scope = captureHarnessReceiptBinding(connection)
          if (original && !sameHarnessReceiptBinding(original, scope))
            throw new ThreadDirectoryError('changed')
          original = scope
          const connected = client.connectionSignal
          if (!connected || connected.aborted) throw new Disconnected()
          try {
            const value = await request(client, scope, lifetime)
            if (connected.aborted) throw new Disconnected()
            return value
          } catch (error) {
            lifetime.throwIfAborted()
            if (
              error instanceof JsonRpcResponseError ||
              error instanceof ThreadDirectoryError
            )
              throw error
            if (
              error instanceof z.ZodError ||
              (error instanceof Error && error.cause instanceof z.ZodError)
            )
              throw new ThreadDirectoryError('invalid')
            if (connected.aborted) throw new Disconnected()
            // 活连接上 readThread 还会独立核对 Profile 和 Thread，失败时丢弃整份目录。
            throw new ThreadDirectoryError('invalid')
          }
        },
      )
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof Disconnected) || attempt >= 3)
        throw threadReadError(error, 'directory')
    }
    reconnecting()
    await waitForHarnessReconnect(attempt + 1, signal)
  }
}

export async function confirmThread(
  client: Client,
  identity: ThreadDirectoryScope,
  target: ThreadLocator,
  signal: AbortSignal,
) {
  const snapshot = ThreadSnapshotSchema.safeParse(
    await client.readThread({ threadId: target.threadId }, { signal }),
  ).data
  const row = snapshot?.thread
  if (
    !snapshot ||
    !row ||
    !isDirectoryThread(row) ||
    row.profileId !== identity.profileId ||
    row.threadId !== target.threadId ||
    row.createdAt !== target.createdAt ||
    row.updatedAt < target.updatedAt ||
    (target.throughSeq !== undefined &&
      snapshot.throughSeq < target.throughSeq) ||
    row.driver !== target.driver ||
    row.agentDefinitionId !== target.agentDefinitionId ||
    row.archived !== target.archived
  )
    throw new ThreadDirectoryError('invalid')
  return snapshot
}

export async function readThreadListPage(
  client: Client,
  identity: ThreadDirectoryScope,
  { archived, cursor }: Parameters<ThreadDirectoryReader['page']>[0],
  signal: AbortSignal,
) {
  // query 还会匹配消息正文。标题筛选仅作用于本页已授权元数据。
  const result = ThreadListResultSchema.safeParse(
    await client.request(
      'thread/list',
      {
        archived,
        limit: pageSize,
        ...(cursor !== undefined && { cursor }),
      },
      { signal },
    ),
  ).data
  if (
    !result ||
    result.items.length > pageSize ||
    result.items.some(
      (row) =>
        row.profileId !== identity.profileId || row.archived !== archived,
    )
  )
    throw new ThreadDirectoryError('invalid')
  // 兼容仍把管理线程作为根线程返回的旧 Host。
  return {
    scope: identity,
    items: result.items.filter(isDirectoryThread),
    nextCursor: result.nextCursor,
  }
}

export const harnessThreadList: ThreadDirectoryReader = {
  async page(params, options) {
    if (params.cursor !== undefined && !params.scope)
      throw new ThreadDirectoryError('invalid')
    return readSignedThread(params.scope, options, (client, identity, signal) =>
      readThreadListPage(client, identity, params, signal),
    )
  },
  select(target, options) {
    return readSignedThread(target.scope, options, (client, identity, signal) =>
      confirmThread(client, identity, target, signal),
    )
  },
  recall() {
    try {
      const value = sessionStorage.getItem(key)
      return value ? locator.safeParse(JSON.parse(value)).data : undefined
    } catch {
      return undefined
    }
  },
  remember(value) {
    try {
      if (value)
        sessionStorage.setItem(key, JSON.stringify(locator.parse(value)))
      else sessionStorage.removeItem(key)
    } catch {
      // 禁用页会话存储时仍可在当前视图选择，不退到跨面板共享存储。
    }
  },
}
