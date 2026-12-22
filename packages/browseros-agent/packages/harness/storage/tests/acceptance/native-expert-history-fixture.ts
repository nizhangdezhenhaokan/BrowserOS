import type { ExpertTaskTarget } from '@browseros/harness-protocol/app/expert-task'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { createBrowserOSHarnessClient } from '../../../../../apps/app/lib/browseros/harness-connection'
import { expertTextDigest } from '../../../../../apps/app/lib/browseros/harness-expert-turn-record'

type FixtureClient = ReturnType<typeof createBrowserOSHarnessClient>
async function wait<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const budget = AbortSignal.timeout(6500)
  for (;;) {
    const value = await read()
    if (ready(value)) return value
    budget.throwIfAborted()
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
}

async function send(client: FixtureClient, expertId: 'reports' | 'support') {
  const { experts } = await wait(
    () => client.request('agent/list', {}),
    (list) => list.experts.some((e) => e.expertId === expertId),
  )
  const entry = experts.find((e) => e.expertId === expertId)
  if (!entry) throw new Error('缺少受控专家')
  const selection = { expertId, expertRevision: entry.expertRevision }
  const {
    thread: { threadId },
  } = await client.request('expert/turn/thread/create', selection)
  const text = '原会话专家历史验收'
  const identity = {
    ...selection,
    threadId,
    clientRequestId: crypto.randomUUID(),
  }
  const { turnId, acceptedSeq } = await client.request('expert/turn/start', {
    ...identity,
    text,
  })
  const target = {
    ...identity,
    textDigest: await expertTextDigest(text),
    turnId,
    acceptedSeq,
  }
  const read = () => client.request('expert/turn/read', target)
  const { pending } = await wait(
    read,
    (current) => !!current.pending || isTerminalTurnStatus(current.status),
  )
  if (!pending) throw new Error('没有原审批')
  await client.request('expert/turn/approval/respond', {
    ...target,
    approvalId: pending.approvalId,
    invocationId: pending.invocationId,
    decision: 'approve_once',
  })
  const { reply } = await wait(read, (current) =>
    isTerminalTurnStatus(current.status),
  )
  if (reply?.kind !== (expertId === 'reports' ? 'task' : 'message'))
    throw new Error('没有首次任务回执')
  return { ...target, ...(reply?.kind === 'task' && { taskId: reply.taskId }) }
}

async function manage(
  client: FixtureClient,
  target: ExpertTaskTarget,
  action: 'query' | 'cancel',
) {
  const read = () => client.request('expert/task/read', target)
  const { version: expectedVersion } = await read()
  const input = { ...target, expectedVersion }
  if (action === 'query') {
    await client.request('expert/task/refresh', input)
    await wait(
      read,
      (state) => state.phase === 'updated' && state.version > expectedVersion,
    )
    return 'updated'
  }
  const { version } = await client.request('expert/task/cancel', {
    ...input,
    confirmed: true,
  })
  const state = await wait(read, (s) => !!s.cancellation?.receipt?.pending)
  const pending = state.cancellation?.receipt?.pending
  if (!pending) throw new Error('缺少取消审批')
  const { threadId, turnId, approvalId, invocationId } = pending
  await client.request('expert/task/cancel/approval/respond', {
    ...target,
    version,
    approval: {
      threadId,
      turnId,
      approvalId,
      invocationId,
      decision: 'approve_once',
    },
  })
  await wait(read, (s) => s.cancellation?.receipt?.outcome === 'settled')
  return 'settled'
}

/** 仅在临时签名夹具中主动产生执行。此入口与两页被测只读组件分离，不写最近任务登记。 */
export async function expertHistoryFixture(
  command:
    | { action: 'reports' | 'support' | 'disable' }
    | { action: 'query' | 'cancel'; target: ExpertTaskTarget },
) {
  const client = createBrowserOSHarnessClient()
  try {
    await client.connect()
    if ('target' in command)
      return await manage(client, command.target, command.action)
    if (command.action !== 'disable') return await send(client, command.action)
    const settings = await client.request('agent/expert/settings/read', {})
    await client.request('agent/expert/enabled/set', {
      expertId: 'support',
      configRevision: 'v1',
      enabled: false,
      expectedRevision: 0,
      afterDiscoveryId: settings.discoveryId,
    })
    return 'disabled'
  } finally {
    client.close()
  }
}
