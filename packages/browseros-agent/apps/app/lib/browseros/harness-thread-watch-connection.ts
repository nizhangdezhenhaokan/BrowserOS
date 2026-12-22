import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  ThreadDirectoryError,
  type ThreadDirectoryScope,
} from '@browseros/harness-client-ui/thread-history'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { createBrowserOSHarnessClient } from './harness-connection'
import {
  captureHarnessReceiptBinding,
  sameHarnessReceiptBinding,
} from './harness-session-receipt'
import { isRegularHarnessWindow } from './harness-sidebar-progress'
import {
  unsupportedHarnessCapability,
  waitForHarnessReconnect,
} from './harness-subscription'
import {
  createThreadDetailSlot,
  type ThreadDetailSlot,
} from './harness-thread-detail-watch'
import { threadReadError } from './harness-thread-list'

type Client = ReturnType<typeof createBrowserOSHarnessClient>

type ThreadWatch = {
  purpose?: 'presentation'
  ready(
    client: Client,
    watching: boolean,
    signal: AbortSignal,
    scope: ThreadDirectoryScope,
    details?: ThreadDetailSlot,
  ): void
  unavailable(): void
  reconnecting(): void
} & (
  | { method: 'detail' }
  | {
      method:
        | 'thread/list/changed'
        | 'history/changed'
        | 'service/catalog/changed'
        | 'jobs/changed'
      subscribe(client: Client, signal: AbortSignal): Promise<unknown>
      changed(): void
    }
)

/** 活连接上的归属和响应校验错误必须撤下原视图；超时、断线和显式 RPC 错误另行处理。 */
export async function checkedThreadRead<T>(
  connected: AbortSignal,
  request: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const signal = AbortSignal.any([
    connected,
    request,
    AbortSignal.timeout(10_000),
  ])
  signal.throwIfAborted()
  try {
    const result = await read(signal)
    signal.throwIfAborted()
    return result
  } catch (error) {
    if (
      signal.aborted ||
      error instanceof JsonRpcResponseError ||
      error instanceof ThreadDirectoryError
    )
      throw error
    throw new ThreadDirectoryError('invalid')
  }
}

async function subscribe(
  client: Client,
  observer: Exclude<ThreadWatch, { method: 'detail' }>,
  signal: AbortSignal,
) {
  try {
    await observer.subscribe(
      client,
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    )
    return true
  } catch (error) {
    if (unsupportedHarnessCapability(error)) return false
    // 任务读取与观察独立授权。观察被拒时仍可手动读取，容量错误不能走降级。
    if (
      (observer.method === 'jobs/changed' ||
        observer.method === 'service/catalog/changed') &&
      error instanceof JsonRpcResponseError &&
      HarnessErrorDataSchema.safeParse(error.data).data?.code ===
        'PERMISSION_DENIED'
    )
      return false
    throw threadReadError(
      error,
      observer.method === 'history/changed' ? 'history' : 'directory',
    )
  }
}

/** 一代只认本连接的提示。订阅回执前的变化由 ready 后的强制核对覆盖。 */
async function generation(
  identity: { scope: ThreadDirectoryScope | undefined },
  lifetime: AbortSignal,
  observer: ThreadWatch,
) {
  lifetime.throwIfAborted()
  if (!(await isRegularHarnessWindow()))
    throw new ThreadDirectoryError('denied')
  lifetime.throwIfAborted()
  let connected: AbortSignal | undefined
  let watching = false
  let details: ThreadDetailSlot | undefined
  const client = createBrowserOSHarnessClient((message) => {
    if (!connected || connected.aborted || lifetime.aborted) return
    if (observer.method === 'detail' || message.method !== observer.method)
      return details?.notify(message)
    if (message.params.status === 'unavailable') observer.unavailable()
    else if (watching) observer.changed()
  }, observer.purpose)
  lifetime.addEventListener('abort', client.close, { once: true })
  try {
    const connection = await client.connect()
    lifetime.throwIfAborted()
    const scope = captureHarnessReceiptBinding(connection)
    if (identity.scope && !sameHarnessReceiptBinding(identity.scope, scope))
      throw new ThreadDirectoryError('changed')
    identity.scope = scope
    connected = client.connectionSignal
    if (!connected || connected.aborted) return
    const signal = AbortSignal.any([lifetime, connected])
    watching =
      connection.capabilities.transport.subscriptions &&
      (observer.method === 'detail' ||
        (await subscribe(client, observer, signal)))
    signal.throwIfAborted()
    if (
      observer.method !== 'service/catalog/changed' &&
      observer.method !== 'jobs/changed' &&
      connection.capabilities.transport.subscriptions
    )
      details = createThreadDetailSlot(signal, client.close)
    observer.ready(client, watching, signal, scope, details)
    if (!signal.aborted)
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
  } catch (error) {
    lifetime.throwIfAborted()
    if (
      !connected?.aborted ||
      error instanceof JsonRpcResponseError ||
      error instanceof ThreadDirectoryError
    )
      throw threadReadError(error, 'directory')
  } finally {
    connected = undefined
    lifetime.removeEventListener('abort', client.close)
    if (!lifetime.aborted) client.close()
  }
}

/** 只在已认证连接中断后退避换票。容量、授权与目标错误不通过新连接绕过。 */
export async function watchThreadConnection(
  expected: ThreadDirectoryScope | undefined,
  lifetime: AbortSignal,
  observer: ThreadWatch,
) {
  const identity = { scope: expected }
  for (let attempt = 0; ; attempt++) {
    await generation(identity, lifetime, observer)
    if (lifetime.aborted) return
    if (attempt >= 3) throw new Error('历史连接已断开')
    observer.reconnecting()
    await waitForHarnessReconnect(attempt + 1, lifetime)
  }
}
