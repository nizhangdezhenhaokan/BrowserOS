import type { WorkspacePreview } from '@browseros/harness-client-ui/workspace-progress'
import { WorkspaceReadResultSchema } from '@browseros/harness-protocol/app/workspace-read'
import type { ThreadDetailConnection } from './harness-thread-detail-watch'
import { watchHarnessWorkspaceGrantInvalidation } from './harness-workspace-grant-invalidation'
import type { RecentHarnessWorkspaceReceipt } from './harness-workspace-receipt'
import { createHarnessWorkspaceTaskClient } from './harness-workspace-task'

/** 两个入口共用原 Thread、Turn 与 UTF-8 容量校验。预览只能取 Host 结算，不接受路径。 */
export function workspacePreview(
  {
    threadId,
    turnId,
  }: Pick<RecentHarnessWorkspaceReceipt['receipt'], 'threadId' | 'turnId'>,
  raw: unknown,
  invalidated: AbortSignal,
): WorkspacePreview {
  invalidated.throwIfAborted()
  const result = WorkspaceReadResultSchema.parse(raw)
  if (result.threadId !== threadId || result.turnId !== turnId)
    throw new Error('预览与原任务不匹配')
  const { text, bytes, omittedBytes } = result
  return { text, bytes, omittedBytes, invalidated }
}

/** 预览仍受原工作区授权约束。查询完成后保留监听，直到正文被隐藏或授权失效。 */
export async function openHarnessWorkspacePreview(
  saved: RecentHarnessWorkspaceReceipt,
  lifetime: AbortSignal,
): Promise<WorkspacePreview> {
  lifetime.throwIfAborted()
  if (!saved.workspaceId) throw new Error('原回执缺少工作区授予')

  const revoked = new AbortController()
  const invalidate = () => revoked.abort()
  const invalidated = AbortSignal.any([lifetime, revoked.signal])
  const client = createHarnessWorkspaceTaskClient(invalidate, invalidate)
  invalidated.addEventListener('abort', () => client.close(), { once: true })
  try {
    await client.reconnect()
    invalidated.throwIfAborted()
    const connection = client.connectionSignal
    if (!connection || !client.matchesReceiptBinding(saved))
      throw new Error('原工作区任务的来源已变更')

    // readCurrentGrant 在同一连接上先启用监听再读授予。旧 Host 无监听时不交付正文。
    const current = await client.readCurrentGrant(invalidated)
    invalidated.throwIfAborted()
    if (
      !client.hasGrantWatch ||
      client.connectionSignal !== connection ||
      current !== saved.workspaceId
    )
      throw new Error('无法确认原工作区授权')

    const result = await client.readResult(saved.receipt, invalidated, saved)
    invalidated.throwIfAborted()
    if (client.connectionSignal !== connection)
      throw new Error('预览连接已更换')
    return workspacePreview(saved.receipt, result, invalidated)
  } catch (error) {
    invalidate()
    throw error
  }
}

/** 先装好当前页授予监听，再由 Host 校验原调用账本内的授予。当前目录不作为原任务的授权证据。 */
export function openThreadWorkspacePreview(
  { slot, client }: ThreadDetailConnection,
  saved: RecentHarnessWorkspaceReceipt,
  owner: AbortSignal,
  lifetime: AbortSignal,
  readResult: ReturnType<typeof createHarnessWorkspaceTaskClient>['readResult'],
) {
  const local = new AbortController()
  const invalidated = AbortSignal.any([lifetime, owner, local.signal])
  invalidated.throwIfAborted()
  const result = Promise.withResolvers<WorkspacePreview>()
  const invalidate = () => local.abort()
  const unwatch = watchHarnessWorkspaceGrantInvalidation(invalidate)
  invalidated.addEventListener(
    'abort',
    () => {
      unwatch()
      result.reject(new Error('原工作区预览已失效'))
    },
    { once: true },
  )
  async function read() {
    const signal = AbortSignal.any([invalidated, AbortSignal.timeout(10_000)])
    const current = () =>
      client.request('workspace/read/grant/current', undefined, { signal })
    const { workspaceId } = await current()
    signal.throwIfAborted()
    if (!workspaceId) throw new Error('未授予工作区')
    const raw = await readResult(saved.receipt, signal, saved)
    signal.throwIfAborted()
    if ((await current()).workspaceId !== workspaceId)
      throw new Error('工作区已更换')
    signal.throwIfAborted()
    result.resolve(workspacePreview(saved.receipt, raw, invalidated))
  }
  void slot
    .run(invalidated, {
      open: (signal) =>
        client.request(
          'workspace/read/grant/watch',
          { releasable: true },
          { signal },
        ),
      release: (watchId, signal) =>
        client.request('workspace/read/grant/unwatch', { watchId }, { signal }),
      ready(receipt) {
        if (!receipt?.watchId) {
          if (receipt) slot.reconnect()
          invalidate()
          return
        }
        void read().catch(invalidate)
      },
      changed(message) {
        if (message.method === 'workspace/read/grant/changed') invalidate()
      },
    })
    .catch(invalidate)
  return result.promise
}
