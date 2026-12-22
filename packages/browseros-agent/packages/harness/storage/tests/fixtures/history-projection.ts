import type {
  HarnessPersistence,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { Turn } from '@browseros/harness-protocol/app/turn'
import type {
  TurnSettledEvent,
  TurnStartedEvent,
  TurnStatusChangedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import { projectEvent } from '../../../core/src/events/project-event'

type WriteScope = Parameters<HarnessPersistence['write']>[0]
export const historyReadScope = {
  access: 'read',
  hostEpoch: 'history-host',
  principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
} as const
export const historyWriteScope = {
  ...historyReadScope,
  access: 'write',
} as const
/** 测试通过事实和仓储创建 Thread，可保留完整前缀用于无检查点的回放。 */
export async function seedThread(
  storage: Pick<HarnessPersistence, 'write'>,
  threadId: string,
  {
    scope = historyWriteScope,
    checkpoint = true,
    origin = { type: 'root' },
    agentDefinitionId = 'agent-1',
  }: {
    scope?: WriteScope
    checkpoint?: boolean
    origin?: Thread['origin']
    agentDefinitionId?: string
  } = {},
) {
  const thread: Thread = {
    threadId,
    profileId: scope.principal.profileId,
    agentDefinitionId,
    driver: 'native-loop',
    title: '',
    archived: false,
    origin,
    createdAt: 1,
    updatedAt: 1,
  }
  const result = await storage.write(scope, async (tx) => {
    await tx.threads.insert(thread)
    const fact = await tx.events.append(threadId, 0, (position) => ({
      ...position,
      type: 'thread/created',
      payload: { thread },
    }))
    const state = projectEvent(null, fact)
    await tx.threads.save(state.snapshot, 0)
    if (checkpoint) await tx.checkpoints.insert(state)
    return { action: 'commit', value: state }
  })
  if (result.status !== 'committed')
    throw new Error('测试 Thread 创建失败', { cause: result })
  return result.value
}

/** 附件标签有历史版本，使用真实的 Item 投影与统一提交入口。 */
export async function addItems(
  storage: Pick<HarnessPersistence, 'write'>,
  before: ThreadProjectionCheckpoint,
  entries: readonly (readonly [string, string])[],
  {
    scope = historyWriteScope,
    checkpoint = false,
  }: { scope?: WriteScope; checkpoint?: boolean } = {},
) {
  const { thread, throughSeq } = before.snapshot
  const result = await storage.write(scope, async (tx) => {
    let state = before
    for (const [itemId, label] of entries) {
      const fact = await tx.events.append(
        thread.threadId,
        state.snapshot.throughSeq,
        (position) => ({
          ...position,
          type: 'item/created',
          itemId,
          payload: {
            item: {
              itemId,
              threadId: thread.threadId,
              profileId: thread.profileId,
              turnId: null,
              createdAt: 1,
              updatedAt: 1,
              createdSeq: position.seq,
              lastSeq: position.seq,
              payload: {
                type: 'artifact_reference',
                artifactId: itemId,
                label,
              },
            },
          },
        }),
      )
      state = projectEvent(state, fact)
      await tx.items.insert(fact.payload.item)
    }
    await tx.threads.save(state.snapshot, throughSeq)
    if (checkpoint) await tx.checkpoints.insert(state)
    return { action: 'commit', value: state }
  })
  if (result.status !== 'committed')
    throw new Error('测试 Item 创建失败', { cause: result })
  return result.value
}

/** 状态与 Thread 水位由 Core 投影，再由两个仓储一起保存。 */
export async function advanceProjectedTurn(
  writeScope: WriteScope,
  storage: Pick<HarnessPersistence, 'write'>,
  before: ThreadProjectionCheckpoint,
  turn: Turn,
  type: (TurnStartedEvent | TurnStatusChangedEvent | TurnSettledEvent)['type'],
) {
  const previous = before.turns.find((entry) => entry.turnId === turn.turnId)
  if (previous === undefined) throw new Error('缺少测试 Turn 前态')
  const result = await storage.write(writeScope, async (tx) => {
    const fact = await tx.events.append(
      turn.threadId,
      before.snapshot.throughSeq,
      (position) => ({
        ...position,
        type,
        turnId: turn.turnId,
        payload: { turn },
      }),
    )
    const state = projectEvent(before, fact)
    await tx.turns.save(turn, previous.status)
    await tx.threads.save(state.snapshot, before.snapshot.throughSeq)
    await tx.checkpoints.insert(state)
    return { action: 'commit', value: state }
  })
  if (result.status === 'committed') return result.value
  if ('cause' in result) throw result.cause
  throw new Error('测试 Turn 状态推进失败', { cause: result })
}
