/** 根接纳和本地委派共用事务内事实、接纳凭据和投影写入。 */
import type {
  PersistedTurnAdmission,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import { TurnStartResultSchema } from '@browseros/harness-protocol/app/turn'
import {
  ItemCreatedEventSchema,
  ThreadCreatedEventSchema,
  TurnCreatedEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import type { ResolvedAdmission } from '../access/admission-resolver'
import { freeze } from '../access/execution-data'
import { projectEvent } from '../events/project-event'
import {
  appendLifecycleFact,
  loadTurnProjection,
} from './projection-transaction'

export async function stageThreadCreation(
  tx: PersistenceTransaction,
  thread: Thread,
) {
  await tx.threads.insert(thread)
  const event = await appendLifecycleFact(
    tx,
    { thread, activeTurnId: null, throughSeq: 0 },
    0,
    (position) =>
      ThreadCreatedEventSchema.parse({
        ...position,
        type: 'thread/created',
        payload: { thread },
      }),
  )
  const checkpoint = projectEvent(null, event)
  await tx.threads.save(checkpoint.snapshot, 0)
  await tx.checkpoints.insert(checkpoint)
  return checkpoint.snapshot
}

export async function stageAdmissionFacts(
  transaction: PersistenceTransaction,
  current: ThreadSnapshot,
  prepared: ResolvedAdmission,
  itemId: string,
  checkOwner: () => void,
  toolTaskFingerprint?: string,
  browserGrantFingerprint?: string,
) {
  const { request: params, context } = prepared
  const {
    signal: _signal,
    resources: _resources,
    ...persistedContext
  } = context
  const { execution, principal } = context
  checkOwner()
  if (current.throughSeq > Number.MAX_SAFE_INTEGER - 2)
    throw new Error('接纳事件序号溢出')
  let checkpoint = await loadTurnProjection(
    transaction,
    current,
    execution.turnId,
    checkOwner,
  )
  checkOwner()
  const created = TurnCreatedEventSchema.parse(
    await appendLifecycleFact(
      transaction,
      current,
      current.throughSeq,
      (position) =>
        TurnCreatedEventSchema.parse({
          ...position,
          turnId: execution.turnId,
          type: 'turn/created',
          payload: {
            turn: {
              threadId: params.threadId,
              turnId: execution.turnId,
              clientRequestId: params.clientRequestId,
              driver: current.thread.driver,
              status: 'created',
              acceptedSeq: position.seq,
              createdAt: prepared.createdAt,
              startedAt: null,
              completedAt: null,
              error: null,
            },
          },
        }),
    ),
  )
  checkpoint = projectEvent(checkpoint, created)
  const input = ItemCreatedEventSchema.parse(
    await appendLifecycleFact(transaction, current, created.seq, (position) =>
      ItemCreatedEventSchema.parse({
        ...position,
        turnId: execution.turnId,
        itemId,
        type: 'item/created',
        payload: {
          item: {
            profileId: principal.profileId,
            threadId: params.threadId,
            turnId: execution.turnId,
            itemId,
            createdAt: prepared.createdAt,
            updatedAt: prepared.createdAt,
            createdSeq: position.seq,
            lastSeq: position.seq,
            payload: {
              type: 'user_message',
              content: params.input,
            },
          },
        },
      }),
    ),
  )
  checkpoint = projectEvent(checkpoint, input)
  const admission: PersistedTurnAdmission = freeze({
    request: params,
    ...(toolTaskFingerprint === undefined ? {} : { toolTaskFingerprint }),
    ...(browserGrantFingerprint === undefined
      ? {}
      : { browserGrantFingerprint }),
    receipt: TurnStartResultSchema.parse({
      threadId: params.threadId,
      turnId: execution.turnId,
      status: 'created',
      acceptedSeq: created.seq,
    }),
    configuration: prepared.configuration,
    context: persistedContext,
  })
  // 所有记录与事实同事务，不以公共 Item 代替完整接纳请求或私有账本。
  await transaction.turns.insert({
    ...created.payload.turn,
    status: 'created',
  })
  await transaction.items.insert(input.payload.item)
  await transaction.admissions.insert(admission)
  await transaction.threads.save(checkpoint.snapshot, current.throughSeq)
  if (!transaction.readTurnProjection)
    await transaction.checkpoints.insert(checkpoint)
  checkOwner()
  return { admission, createdFact: created }
}
