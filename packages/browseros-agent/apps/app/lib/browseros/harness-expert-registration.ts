import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ExpertRegistrationActions,
  ExpertRegistrationSnapshot,
  ExpertRegistrationTarget,
  PendingExpertRegistration,
} from '@browseros/harness-client-ui/expert-registration'
import {
  type AgentExpertRegistrationParams,
  AgentExpertRegistrationParamsSchema,
  type AgentExpertRegistrationReceipt,
} from '@browseros/harness-protocol/app/agent'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { watchHarnessAgentList } from './harness-agent-list-watch'
import {
  invalidateAgentDiscovery,
  subscribeAgentRefresh,
} from './harness-agent-refresh'
import { createBrowserOSHarnessClient } from './harness-connection'
import { createExpertRequestStore } from './harness-expert-request'
import { captureHarnessReceiptBinding } from './harness-session-receipt'
import { withShortHarnessConnection } from './harness-short-connection'
import { isRegularHarnessWindow } from './harness-sidebar-progress'
import {
  unsupportedHarnessCapability,
  waitForHarnessReconnect,
} from './harness-subscription'

type Client = ReturnType<typeof createBrowserOSHarnessClient>
type Snapshot = ExpertRegistrationSnapshot
type Pending = PendingExpertRegistration
const unsupported = { state: 'unsupported' } as const
const stale = { state: 'stale' } as const
const pending = (original: Pending, missing = false): Snapshot => ({
  state: 'pending',
  original,
  missing,
})
const errorCode = (error: unknown) =>
  error instanceof JsonRpcResponseError
    ? HarnessErrorDataSchema.safeParse(error.data).data?.code
    : undefined

function sameRequest(
  a: AgentExpertRegistrationParams,
  b: AgentExpertRegistrationParams,
) {
  return (
    a.requestId === b.requestId &&
    a.expertId === b.expertId &&
    a.configRevision === b.configRevision &&
    a.afterDiscoveryId === b.afterDiscoveryId
  )
}

const { saved, reserve, release } = createExpertRequestStore(
  'registration',
  AgentExpertRegistrationParamsSchema,
  sameRequest,
)

async function confirmed(
  original: Pending,
  receipt: AgentExpertRegistrationReceipt,
): Promise<Snapshot> {
  const { request } = original
  if (
    !sameRequest(request, {
      ...receipt,
      afterDiscoveryId: receipt.previousDiscoveryId,
    }) ||
    receipt.discoveryId === request.afterDiscoveryId
  )
    return pending(original)
  await release(original)
  const { expertId, configRevision } = request
  return { state: 'registered', expert: { expertId, configRevision } }
}

async function signed(
  lifetime: AbortSignal,
  run: (
    client: Client,
    signal: AbortSignal,
    identity: { owner: string; scope: string },
  ) => Promise<Snapshot>,
): Promise<Snapshot> {
  lifetime.throwIfAborted()
  if (!(await isRegularHarnessWindow())) throw new Error('当前窗口不可管理专家')
  return withShortHarnessConnection(
    lifetime,
    createBrowserOSHarnessClient,
    async (client, signal, connection: InitializeResult) => {
      if (!connection.capabilities.transport.subscriptions) return unsupported
      const binding = captureHarnessReceiptBinding(connection)
      // 新提交必须与打开时同代。回执存储按主体隔离，同一 Profile 重启后仍可只读核对。
      const owner = JSON.stringify([binding.profileId, binding.subjectId])
      return run(client, signal, { owner, scope: JSON.stringify(binding) })
    },
    // 发现批次限时 12 秒，留出握手和提交回读时间。
    18_000,
  )
}

async function reconcile(
  client: Client,
  signal: AbortSignal,
  original: Pending,
  releaseMissing: boolean,
) {
  try {
    const { receipt } = await client.request(
      'agent/expert/registration/read',
      original.request,
      { signal },
    )
    if (receipt) return confirmed(original, receipt)
  } catch (error) {
    signal.throwIfAborted()
    const code = errorCode(error)
    if (
      code !== HARNESS_ERROR_CODES.STALE_RESOURCE &&
      code !== HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT
    )
      return pending(original)
  }
  // 空回执没有确认任何副作用。只有用户明确放弃核对才释放同一条会话记录。
  if (releaseMissing && (await release(original))) return
  return pending(original, true)
}

const read: ExpertRegistrationActions['read'] = async (
  lifetime,
  original,
  mode,
) => {
  // 目录与设置先用原来的两条连接核权。弹窗错开一次补读，容量不足时保留手动核对。
  if (mode === 'sync') await waitForHarnessReconnect(1, lifetime)
  let reconciled: string | undefined
  const query = () =>
    signed(lifetime, async (client, signal, { owner, scope }) => {
      if (original && original.owner !== owner) return stale
      const waiting = original ?? (await saved(owner))
      if (waiting) {
        const result = await reconcile(
          client,
          signal,
          waiting,
          mode === 'release',
        )
        if (result?.state === 'registered')
          reconciled = waiting.request.afterDiscoveryId
        if (result) return result
      }
      signal.throwIfAborted()
      const candidates = await client.request(
        'agent/expert/candidates/read',
        {},
        { signal },
      )
      return { state: 'ready', scope, candidates }
    })
  try {
    const first = await query()
    if (first.state !== 'ready' || !first.candidates.discovering) return first
    // 首次发现或其他面板正在发布。复用目录的一次性订阅，释放原连接后再等。
    const current = await watchHarnessAgentList(lifetime, () => {})
    if (current?.scope !== first.scope) return stale
    return await query()
  } catch (error) {
    lifetime.throwIfAborted()
    if (unsupportedHarnessCapability(error)) return unsupported
    if (errorCode(error) === HARNESS_ERROR_CODES.STALE_RESOURCE) return stale
    if (original) return pending(original)
    throw error
  } finally {
    if (reconciled) invalidateAgentDiscovery(reconciled)
  }
}

async function submit(
  target: ExpertRegistrationTarget,
  lifetime: AbortSignal,
): Promise<Snapshot> {
  let sent: Pending | undefined
  try {
    return await signed(lifetime, async (client, signal, { owner, scope }) => {
      if (scope !== target.scope) return stale
      const { expertId, configRevision, afterDiscoveryId } = target
      const request = AgentExpertRegistrationParamsSchema.parse({
        expertId,
        configRevision,
        afterDiscoveryId,
        requestId: crypto.randomUUID(),
      })
      const original = { owner, request }
      const existing = await reserve(original, signal)
      if (existing) return pending(existing)
      if (signal.aborted) {
        await release(original)
        signal.throwIfAborted()
      }
      sent = original
      const receipt = await client.request('agent/expert/register', request, {
        signal,
      })
      return confirmed(original, receipt)
    })
  } catch (error) {
    if (!sent) throw error
    const code = errorCode(error)
    if (
      unsupportedHarnessCapability(error) ||
      code === HARNESS_ERROR_CODES.PERMISSION_DENIED ||
      code === HARNESS_ERROR_CODES.STALE_RESOURCE ||
      code === HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT ||
      code === HARNESS_ERROR_CODES.HOST_UNAVAILABLE
    ) {
      await release(sent)
      if (
        unsupportedHarnessCapability(error) ||
        code === HARNESS_ERROR_CODES.PERMISSION_DENIED
      )
        return unsupported
      return code === HARNESS_ERROR_CODES.HOST_UNAVAILABLE
        ? { state: 'failed' }
        : stale
    }
    // 写出以后所有恢复均为原键只读。即使已卸载，下一次打开也能继续核对。
    lifetime.throwIfAborted()
    await waitForHarnessReconnect(1, lifetime)
    const result = await read(lifetime, sent)
    // 已核对的注册由读取方在释放连接后统一通知。
    if (result.state === 'registered') sent = undefined
    return result
  } finally {
    if (sent) invalidateAgentDiscovery(sent.request.afterDiscoveryId)
  }
}

export const harnessExpertRegistration: ExpertRegistrationActions = {
  subscribe: subscribeAgentRefresh,
  read,
  register: submit,
}
