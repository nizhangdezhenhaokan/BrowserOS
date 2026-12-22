import {
  type ApprovalDecision,
  matchesApprovalTarget,
  samePendingApproval,
} from '@browseros/harness-protocol/app/approval'
import {
  canCancelExpertTask,
  ExpertTaskCancelResultSchema,
  type ExpertTaskObservation,
  ExpertTaskRefreshResultSchema,
  type ExpertTaskTarget,
  type ExpertTaskView,
  ExpertTaskViewSchema,
  expertTaskState,
  expertTaskVersion,
  isTerminalExpertTask,
  sameExpertTaskTarget,
} from '@browseros/harness-protocol/app/expert-task'
import type {
  ExpertTurnTarget,
  ExpertTurnView,
} from '@browseros/harness-protocol/app/expert-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import type { createBrowserOSHarnessClient } from './harness-connection'
import type { ExpertTurnRecord } from './harness-expert-turn-record'

type Channel = {
  client: ReturnType<typeof createBrowserOSHarnessClient>
  signal: AbortSignal
  binding: Pick<ExpertTurnRecord, 'profileId'>
}

/** 不从目录选择项或远端文本推断句柄。仅使用原 Turn 的已批准任务回执。 */
export function publishedTask(
  original: ExpertTurnTarget,
  view: ExpertTurnView,
): ExpertTaskTarget | undefined {
  if (
    !isTerminalTurnStatus(view.status) ||
    view.decision?.decision !== 'approve_once' ||
    view.reply?.kind !== 'task'
  )
    return undefined
  return { ...original, taskId: view.reply.taskId }
}

/** 重连、换页和挂载仅走本地快照。读取失败不得触发刷新命令。 */
export async function readExpertTask(
  { client, signal, binding }: Channel,
  target: ExpertTaskTarget,
) {
  const result = ExpertTaskViewSchema.parse(
    await client.request('expert/task/read', target, { signal }),
  )
  signal.throwIfAborted()
  const pending = result.cancellation?.receipt?.pending
  if (
    !sameExpertTaskTarget(target, result) ||
    (pending && pending.profileId !== binding.profileId)
  )
    throw new Error('专家查询结果与原任务不匹配')
  return result
}

export async function verifyExpertRefresh(
  channel: Channel,
  target: ExpertTaskTarget,
  shown: ExpertTaskView,
  initial: ExpertTaskObservation['state'],
) {
  if (!sameExpertTaskTarget(target, shown)) return false
  const current = await readExpertTask(channel, target)
  return (
    expertTaskVersion(current) === expertTaskVersion(shown) &&
    current.cancellation?.canRefresh !== false &&
    current.cancellation?.receipt?.outcome !== 'active' &&
    current.phase !== 'refreshing' &&
    !isTerminalExpertTask(expertTaskState(current, initial))
  )
}

/** 仅按钮发起，持久登记由 Shell 的跨页命令锁保护。确认接纳后仍需等待实际结算。 */
export async function refreshExpertTask(
  { client, signal }: Channel,
  target: ExpertTaskTarget,
  expectedVersion: number,
) {
  const receipt = ExpertTaskRefreshResultSchema.parse(
    await client.request(
      'expert/task/refresh',
      { ...target, expectedVersion },
      { signal },
    ),
  )
  return (
    sameExpertTaskTarget(target, receipt) &&
    receipt.expectedVersion === expectedVersion
  )
}

type CancelAttempt = Extract<
  NonNullable<ExpertTurnRecord['attempt']>,
  { kind: 'cancel' | 'cancel-approval' }
>

/** 只按前驱和原审批身份确认。其他面板更新的独立查询不能清除待核对的取消。 */
export function confirmedCancellation(
  attempt: CancelAttempt,
  remote: ExpertTaskView,
) {
  const receipt = remote.cancellation?.receipt
  if (!receipt || attempt.taskId !== remote.taskId) return false
  if (attempt.kind === 'cancel')
    return receipt.expectedVersion === attempt.expectedVersion
  const proof = receipt.decision ?? receipt.closed
  return (
    receipt.version === attempt.version &&
    !!proof &&
    matchesApprovalTarget(proof, attempt)
  )
}

/** 风险确认和批准一次分两步。二者在各自的短连接上重新取原任务快照，落下定位后才允许发包。 */
export async function expertCancelAction(
  channel: Channel,
  target: ExpertTaskTarget,
  view: ExpertTurnView,
  shown: ExpertTaskView,
  decision: ApprovalDecision | undefined,
  post: (attempt: CancelAttempt, send: () => Promise<boolean>) => Promise<void>,
) {
  if (!sameExpertTaskTarget(target, shown) || view.reply?.kind !== 'task')
    throw new Error('原任务已变化')
  const { client, signal } = channel
  const current = await readExpertTask(channel, target)
  const expectedVersion = expertTaskVersion(shown)
  if (expertTaskVersion(current) !== expectedVersion)
    throw new Error('原任务状态已变化')
  const identity = { id: crypto.randomUUID(), taskId: target.taskId }
  if (!decision) {
    if (
      !canCancelExpertTask(current, view.reply.state) ||
      !canCancelExpertTask(shown, view.reply.state)
    )
      throw new Error('原任务不能取消')
    return post({ ...identity, kind: 'cancel', expectedVersion }, async () => {
      const receipt = ExpertTaskCancelResultSchema.parse(
        await client.request(
          'expert/task/cancel',
          { ...target, expectedVersion, confirmed: true },
          { signal },
        ),
      )
      return (
        sameExpertTaskTarget(target, receipt) &&
        receipt.expectedVersion === expectedVersion
      )
    })
  }
  const pending = current.cancellation?.receipt?.pending
  const prompt = shown.cancellation?.receipt?.pending
  if (
    !pending ||
    !prompt ||
    !samePendingApproval(pending, prompt) ||
    Date.now() >= pending.expiresAt
  )
    throw new Error('取消审批已变化')
  const { threadId, turnId, invocationId, approvalId } = pending
  const ids = { threadId, turnId, invocationId, approvalId }
  const version = expectedVersion
  return post(
    { ...identity, ...ids, kind: 'cancel-approval', version },
    async () => {
      if (Date.now() >= pending.expiresAt) throw new Error('取消审批已到期')
      const response = await client.request(
        'expert/task/cancel/approval/respond',
        { ...target, version, approval: { ...ids, decision } },
        { signal },
      )
      return (
        matchesApprovalTarget(pending, response) &&
        response.decision === decision
      )
    },
  )
}
