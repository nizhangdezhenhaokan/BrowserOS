import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ExpertComposerActions,
  ExpertObservation,
  ExpertTask,
  ExpertTextTarget,
  WatchExpertTask,
} from '@browseros/harness-client-ui/expert-turn'
import {
  matchesApprovalTarget,
  samePendingApproval,
} from '@browseros/harness-protocol/app/approval'
import {
  expertTaskVersion,
  isTerminalExpertTask,
} from '@browseros/harness-protocol/app/expert-task'
import {
  EXPERT_TURN_AGENT,
  type ExpertTurnTarget,
  ExpertTurnTextSchema,
  ExpertTurnViewSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import {
  isTerminalTurnStatus,
  type TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { createAgentBatch, subscribeAgentBatch } from './harness-agent-batch'
import { subscribeAgentRefresh } from './harness-agent-refresh'
import { createBrowserOSHarnessClient } from './harness-connection'
import {
  confirmedCancellation,
  expertCancelAction,
  publishedTask,
  readExpertTask,
  refreshExpertTask,
  verifyExpertRefresh,
} from './harness-expert-task'
import {
  type ExpertTurnRecord,
  expertTextDigest,
  readExpertRecord,
  recordId,
  requireExpertRecord,
  singleExpertAction,
  updateExpertRecord,
  waitForExpertAction,
  watchExpertRecord,
} from './harness-expert-turn-record'
import {
  captureHarnessReceiptBinding,
  type HarnessReceiptBinding,
  sameHarnessReceiptBinding,
} from './harness-session-receipt'
import { withShortHarnessConnection } from './harness-short-connection'
import {
  isRegularHarnessWindow,
  watchSidebarProgress,
} from './harness-sidebar-progress'
import {
  unsupportedHarnessCapability,
  waitForHarnessReconnect,
} from './harness-subscription'
import { presentationFor } from './harness-ui-contributions'

type Client = ReturnType<typeof createBrowserOSHarnessClient>
type Channel = {
  client: Client
  signal: AbortSignal
  binding: HarnessReceiptBinding
  batch?: ReturnType<typeof createAgentBatch>
}
function code(error: unknown) {
  return error instanceof JsonRpcResponseError
    ? HarnessErrorDataSchema.safeParse(error.data).data?.code
    : undefined
}
export function staleExpertSnapshot(error: unknown) {
  const value = code(error)
  return (
    value === HARNESS_ERROR_CODES.PERMISSION_DENIED ||
    value === HARNESS_ERROR_CODES.STALE_RESOURCE ||
    value === HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT
  )
}

class Disconnected extends Error {}
class Changed extends Error {}

async function channel<T>(
  lifetime: AbortSignal,
  work: (channel: Channel) => Promise<T>,
  batch?: ReturnType<typeof createAgentBatch>,
) {
  lifetime.throwIfAborted()
  if (!(await isRegularHarnessWindow())) throw new Changed()
  return withShortHarnessConnection(
    lifetime,
    () => createBrowserOSHarnessClient(batch?.receive),
    async (client, signal, connection) => {
      const connected = client.connectionSignal
      if (!connected || connected.aborted) throw new Disconnected()
      try {
        return await work({
          client,
          signal,
          binding: captureHarnessReceiptBinding(connection),
          ...(batch &&
            connection.capabilities.transport.subscriptions && { batch }),
        })
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof JsonRpcResponseError) && connected.aborted)
          throw new Disconnected()
        throw error
      }
    },
    // 只读恢复允许等待一个发现批次。写入仍使用原短连接时限。
    batch ? 25_000 : undefined,
  )
}

function assertSelection(
  target: ExpertTextTarget,
  { signal, binding }: Channel,
) {
  signal.throwIfAborted()
  if (!target.isCurrent() || JSON.stringify(binding) !== target.scope)
    throw new Changed()
}
async function available(target: ExpertTextTarget, connection: Channel) {
  const { expertId, expertRevision } = target
  assertSelection(target, connection)
  const result = await connection.client.request(
    'expert/turn/capability',
    { expertId, expertRevision },
    { signal: connection.signal },
  )
  assertSelection(target, connection)
  return (
    result.available &&
    result.expertId === expertId &&
    result.expertRevision === expertRevision
  )
}

function receiptMatches(
  request: ExpertTurnRecord['request'],
  receipt: TurnStartResult,
) {
  return (
    receipt.threadId === request.threadId &&
    receipt.status === 'created' &&
    receipt.acceptedSeq >= 2
  )
}

/** 新线程无历史。写入原请求指纹后才允许发出唯一一次 start。 */
async function submit(
  target: ExpertTextTarget,
  raw: string,
  connection: Channel,
): ReturnType<ExpertComposerActions['submit']> {
  const { client, binding, signal } = connection
  const text = ExpertTurnTextSchema.parse(raw)
  const textDigest = await expertTextDigest(text)
  assertSelection(target, connection)
  return singleExpertAction(
    binding,
    async () => {
      const existing = await readExpertRecord()
      if (existing && sameHarnessReceiptBinding(existing, binding))
        return 'occupied' as const
      if (!(await available(target, connection))) throw new Changed()
      const { expertId, expertRevision } = target
      const created = await client.request(
        'expert/turn/thread/create',
        { expertId, expertRevision },
        { signal },
      )
      assertSelection(target, connection)
      const { thread } = created
      if (
        thread.profileId !== binding.profileId ||
        thread.agentDefinitionId !== EXPERT_TURN_AGENT ||
        thread.driver !== 'native-loop' ||
        thread.origin.type !== 'root' ||
        created.activeTurnId ||
        created.throughSeq !== 1 ||
        thread.archived
      )
        throw new Changed()
      const request = {
        expertId,
        expertRevision,
        threadId: thread.threadId,
        clientRequestId: crypto.randomUUID(),
      }
      const saved = { ...binding, request: { ...request, textDigest } }
      if (!(await updateExpertRecord(null, saved, signal)))
        throw new Error('无法登记专家任务')
      let posted = false
      try {
        assertSelection(target, connection)
        posted = true
        const receipt = await client.request(
          'expert/turn/start',
          { ...request, text },
          { signal },
        )
        if (!receiptMatches(saved.request, receipt))
          return 'unconfirmed' as const
        return (await updateExpertRecord(saved, { ...saved, receipt }))
          ? ('started' as const)
          : ('unconfirmed' as const)
      } catch (error) {
        // 只有明确拒绝或发出前退出可以释放占位。其余情况只能按原指纹查询。
        if (
          !posted ||
          staleExpertSnapshot(error) ||
          unsupportedHarnessCapability(error)
        ) {
          await updateExpertRecord(saved, null)
          throw new Changed()
        }
        return 'unconfirmed' as const
      }
    },
    'occupied' as const,
  )
}

export const expertComposerActions: ExpertComposerActions = {
  async available(target, signal) {
    try {
      return await channel(signal, (connection) =>
        available(target, connection),
      )
    } catch (error) {
      if (
        staleExpertSnapshot(error) ||
        error instanceof Changed ||
        unsupportedHarnessCapability(error)
      )
        return false
      throw error
    }
  },
  submit: (target, text, signal) =>
    channel(signal, (connection) => submit(target, text, connection)),
}

function original(saved: ExpertTurnRecord): ExpertTurnTarget {
  if (!saved.receipt || !receiptMatches(saved.request, saved.receipt))
    throw new Changed()
  const { turnId, acceptedSeq } = saved.receipt
  return { ...saved.request, turnId, acceptedSeq }
}

/** 显示审批和发出新决定前均核对 Host 返回的原文。无法匹配绝不交给按钮。 */
async function readView(
  saved: ExpertTurnRecord,
  { client, signal, binding }: Channel,
) {
  return readAuthorizedExpertTurn(
    original(saved),
    { client, signal, binding },
    saved.attempt,
  )
}

/** 任务页和历史页使用相同的原接纳和指纹核验。历史适配层不持有最近提交记录。 */
export async function readAuthorizedExpertTurn(
  target: ExpertTurnTarget,
  { client, signal, binding }: Channel,
  attempt?: ExpertTurnRecord['attempt'],
) {
  const view = ExpertTurnViewSchema.parse(
    await client.request('expert/turn/read', target, { signal }),
  )
  const approval = view.pending ?? view.decision
  if (
    view.turnId !== target.turnId ||
    view.acceptedSeq !== target.acceptedSeq ||
    view.threadId !== target.threadId ||
    view.clientRequestId !== target.clientRequestId ||
    view.textDigest !== target.textDigest ||
    view.expertId !== target.expertId ||
    view.expertRevision !== target.expertRevision ||
    (attempt?.kind === 'approval' &&
      approval &&
      !matchesApprovalTarget(approval, { ...target, ...attempt })) ||
    (view.pending &&
      (view.pending.profileId !== binding.profileId ||
        !view.approvalText ||
        (await expertTextDigest(view.approvalText)) !== target.textDigest))
  )
    throw new Error('原任务回执不匹配')
  signal.throwIfAborted()
  return view
}

async function inspect(
  saved: ExpertTurnRecord,
  connection: Channel,
): Promise<ExpertObservation> {
  if (!sameHarnessReceiptBinding(saved, connection.binding))
    return { state: 'hidden' }
  let current = saved
  if (!saved.receipt) {
    const { receipt } = await connection.client.request(
      'expert/turn/admission',
      saved.request,
      { signal: connection.signal },
    )
    if (!receipt) return { state: 'missing' }
    if (!receiptMatches(saved.request, receipt))
      throw new Error('接纳回执不匹配')
    current = { ...saved, receipt }
    if (!(await updateExpertRecord(saved, current, connection.signal)))
      await requireExpertRecord(current)
  }
  connection.signal.throwIfAborted()
  const snapshot = await readLocalExpertSnapshot(
    original(current),
    connection,
    current.attempt,
  )
  await requireExpertRecord(current)
  return snapshot
}

/** 仅复核已持久化的首次回执、查询和取消。此路径不派发任何 A2A 操作。 */
export async function readLocalExpertSnapshot(
  original: ExpertTurnTarget,
  connection: Channel,
  attempt?: ExpertTurnRecord['attempt'],
): Promise<ExpertObservation> {
  const view = await readAuthorizedExpertTurn(original, connection, attempt)
  const target = publishedTask(original, view)
  if (attempt && 'taskId' in attempt && attempt.taskId !== target?.taskId)
    return { state: 'stale' }
  let remote: Extract<ExpertObservation, { state: 'ready' }>['remote']
  if (target) {
    try {
      remote = await readExpertTask(connection, target)
    } catch (error) {
      connection.signal.throwIfAborted()
      if (connection.client.connectionSignal?.aborted) throw new Disconnected()
      // 未开通查询的老 Host、仅发送的配置仍然展示原始回执。
      if (!unsupportedHarnessCapability(error) && !staleExpertSnapshot(error))
        remote = 'unavailable'
    }
  }
  return {
    state: 'ready',
    view,
    ...presentationFor(connection.client.initialization),
    ...(remote && { remote }),
  }
}

// 已接纳查询会推进版本，即使随后 GetTask 失败也不再重发。原版本保持不变时仅重读快照。
async function confirmAttempt(
  saved: ExpertTurnRecord,
  result: Extract<ExpertObservation, { state: 'ready' }>,
  signal: AbortSignal,
) {
  const { attempt, ...confirmed } = saved
  if (!attempt) return true
  const { remote, view } = result
  if (attempt.kind === 'cancel' || attempt.kind === 'cancel-approval') {
    if (!remote || remote === 'unavailable') return true
    if (!confirmedCancellation(attempt, remote)) return false
  } else if (attempt.kind === 'query') {
    if (!remote || remote === 'unavailable' || remote.taskId !== attempt.taskId)
      return true
    if (remote.version <= attempt.expectedVersion) return false
  } else if (
    !isTerminalTurnStatus(view.status) &&
    !(attempt.kind === 'approval' && view.decision) &&
    !(attempt.kind === 'interrupt' && view.status === 'cancelling')
  )
    return true
  await updateExpertRecord(saved, confirmed, signal)
  return true
}

/** 失效提示可能比目录发布早。先在原连接订阅，完成后再读原任务，禁止把旧版结果交回另一页。 */
async function observeExpertTask(
  saved: ExpertTurnRecord,
  connection: Channel,
): Promise<ExpertObservation> {
  const { batch, client, signal, binding } = connection
  if (!sameHarnessReceiptBinding(saved, binding)) return { state: 'hidden' }
  const status = batch && (await subscribeAgentBatch(client, signal))
  const read = () =>
    inspect(saved, {
      ...connection,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })
  if (batch && status?.status === 'discovering') {
    // 首次审批仍需即时交付。尚无执行回执时不因目录换版阻塞 Shell。
    const initial = await read()
    if (
      initial.state !== 'ready' ||
      !initial.view.reply ||
      initial.view.reply.kind === 'unconfirmed'
    )
      return initial
    const connected = client.connectionSignal
    if (!connected) throw new Disconnected()
    await batch.wait(status, AbortSignal.any([signal, connected]))
  }
  return read()
}

/** 只在原握手后的连接丢失时退避，容量或握手失败留给用户。恢复永远不会重新接纳、答复或取消。 */
async function recover(
  saved: ExpertTurnRecord,
  signal: AbortSignal,
  reconnecting: () => void,
): Promise<ExpertObservation> {
  await waitForExpertAction(saved, signal)
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await channel(
        signal,
        (connection) => observeExpertTask(saved, connection),
        createAgentBatch(),
      )
      const retry =
        result.state === 'missing' ||
        (result.state === 'ready' &&
          !(await confirmAttempt(saved, result, signal)))
      if (!retry || attempt >= 3) return result
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Changed) return { state: 'hidden' }
      if (staleExpertSnapshot(error) || unsupportedHarnessCapability(error))
        return { state: 'stale' }
      if (!(error instanceof Disconnected) || attempt >= 3) throw error
    }
    reconnecting()
    await waitForHarnessReconnect(attempt + 1, signal)
  }
}

function bindTask(saved: ExpertTurnRecord): ExpertTask {
  const command = (
    lifetime: AbortSignal,
    perform: (connection: Channel) => Promise<void>,
  ) =>
    singleExpertAction(saved, async () => {
      await requireExpertRecord(saved)
      return channel(lifetime, async (connection) => {
        if (!sameHarnessReceiptBinding(saved, connection.binding))
          throw new Changed()
        await perform(connection)
      })
    })
  async function post(
    connection: Channel,
    attempt: NonNullable<ExpertTurnRecord['attempt']>,
    send: () => Promise<boolean>,
  ) {
    const marked = { ...saved, attempt }
    if (!(await updateExpertRecord(saved, marked, connection.signal)))
      throw new Changed()
    connection.signal.throwIfAborted()
    if (!(await send())) throw new Error('操作回执不匹配')
    const { attempt: _previous, ...confirmed } = saved
    await updateExpertRecord(marked, confirmed)
  }
  return {
    key: recordId(saved),
    accepted: !!saved.receipt,
    attempt: saved.attempt?.kind,
    read: (signal, reconnecting) => recover(saved, signal, reconnecting),
    cancelTask: (shown, decision, signal) =>
      command(signal, async (connection) => {
        if (saved.attempt) throw new Changed()
        const view = await readView(saved, connection)
        const target = publishedTask(original(saved), view)
        if (!target) throw new Changed()
        await expertCancelAction(
          connection,
          target,
          view,
          shown,
          decision,
          (attempt, send) => post(connection, attempt, send),
        )
      }),
    refreshTask: (shown, signal) =>
      command(signal, async (connection) => {
        if (saved.attempt && saved.attempt.kind !== 'query') throw new Changed()
        const view = await readView(saved, connection)
        const target = publishedTask(original(saved), view)
        if (
          !target ||
          view.reply?.kind !== 'task' ||
          isTerminalExpertTask(view.reply.state) ||
          !(await verifyExpertRefresh(
            connection,
            target,
            shown,
            view.reply.state,
          ))
        )
          throw new Changed()
        const { taskId } = target
        const expectedVersion = expertTaskVersion(shown)
        await post(
          connection,
          { kind: 'query', id: crypto.randomUUID(), taskId, expectedVersion },
          () => refreshExpertTask(connection, target, expectedVersion),
        )
      }),
    answer: (pending, decision, signal) =>
      command(signal, async (connection) => {
        const view = await readView(saved, connection)
        if (
          !view.pending ||
          !samePendingApproval(view.pending, pending) ||
          Date.now() >= pending.expiresAt
        )
          throw new Changed()
        const { approvalId, invocationId } = pending
        await post(
          connection,
          {
            kind: 'approval',
            id: crypto.randomUUID(),
            approvalId,
            invocationId,
          },
          async () => {
            if (Date.now() >= pending.expiresAt) throw new Changed()
            const receipt = await connection.client.request(
              'expert/turn/approval/respond',
              { ...original(saved), approvalId, invocationId, decision },
              { signal: connection.signal },
            )
            return (
              matchesApprovalTarget(pending, receipt) &&
              receipt.decision === decision
            )
          },
        )
      }),
    stop: (signal) =>
      command(signal, async (connection) => {
        const target = original(saved)
        await post(
          connection,
          { kind: 'interrupt', id: crypto.randomUUID() },
          async () => {
            const result = await connection.client.request(
              'expert/turn/interrupt',
              target,
              { signal: connection.signal },
            )
            return (
              result.threadId === target.threadId &&
              result.turnId === target.turnId &&
              result.throughSeq >= target.acceptedSeq
            )
          },
        )
      }),
    dismiss: (signal) =>
      command(signal, async (connection) => {
        // 只移除用户确认过的原定位。接纳姗姗来迟时先恢复任务，不能误清运行中的任务。
        try {
          const checked = await inspect(saved, connection)
          if (
            checked.state === 'ready' &&
            (!isTerminalTurnStatus(checked.view.status) ||
              (checked.remote &&
                checked.remote !== 'unavailable' &&
                checked.remote.cancellation?.receipt?.outcome === 'active'))
          )
            throw new Changed()
        } catch (error) {
          if (
            !staleExpertSnapshot(error) &&
            !unsupportedHarnessCapability(error)
          )
            throw error
        }
        if (!(await updateExpertRecord(saved, null, connection.signal)))
          throw new Changed()
      }),
  }
}

export const watchExpertTask: WatchExpertTask = (offer) =>
  watchSidebarProgress<ExpertTurnRecord, ExpertTask>(
    (notify) => {
      const watch = watchExpertRecord(notify)
      const unsubscribe = subscribeAgentRefresh(() => {
        notify(null)
        void watch.refresh()
      })
      return {
        unwatch() {
          watch.unwatch()
          unsubscribe()
        },
      }
    },
    bindTask,
    offer,
  )
