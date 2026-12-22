import assert from 'node:assert/strict'
import type {
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { ItemPayload } from '@browseros/harness-protocol/app/item'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import { createAdmissionResolver } from '../../../core/src/access/admission-resolver'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../../core/src/events/project-event'
import { stageAdmissionFacts } from '../../../core/src/persistence/admission-facts'
import { loadProjection } from '../../../core/src/persistence/projection-transaction'
import { caller, coreOptions, requireSuccess } from './core-sqlite-harness'

/** 真实接纳与公共输入投影，允许同一线程连续提交多轮。 */
export async function stageTranscriptAdmission(
  tx: PersistenceTransaction,
  snapshot: ThreadSnapshot,
  hostEpoch: string,
  suffix = snapshot.thread.threadId,
) {
  const { threadId, createdAt } = snapshot.thread
  const turnId = `turn-${suffix}`
  const { callerAccess, resolveAdmissionPlan } = coreOptions(hostEpoch)
  const resolve = createAdmissionResolver(
    callerAccess,
    () => createdAt,
    resolveAdmissionPlan,
  )
  const prepared = requireSuccess(
    await resolve.resolve(
      {
        caller: caller(hostEpoch),
        thread: snapshot,
        params: {
          threadId,
          clientRequestId: `request-${suffix}`,
          input: [
            { type: 'text', text: `提问 ${threadId}` },
            { type: 'text', text: '\n<img src=x onerror="alert(1)">' },
          ],
        },
        execution: {
          threadId,
          turnId,
          agentInstanceId: `instance-${suffix}`,
        },
      },
      new AbortController().signal,
    ),
  )
  const { createdFact: start } = await stageAdmissionFacts(
    tx,
    snapshot,
    prepared,
    `question-${suffix}`,
    () => {},
  )
  const admitted = await tx.threads.read(threadId)
  assert(admitted)
  // 多轮检查点同时覆盖已结束的原轮次。
  const state = await loadProjection(tx, admitted, () => {})
  return { state, start, admitted }
}

/** 离线写入一轮已结束的公共展示夹具，不派发模型、工具、审批或外部专家。 */
export async function stageThreadTranscript(
  tx: PersistenceTransaction,
  snapshot: ThreadSnapshot,
  hostEpoch: string,
) {
  const { threadId, profileId, createdAt } = snapshot.thread
  const invocationId = `call-${threadId}`
  const initial = await stageTranscriptAdmission(tx, snapshot, hostEpoch)
  const { start, admitted } = initial
  const { turnId } = start.payload.turn
  let state: ThreadProjectionCheckpoint = initial.state
  const running = await tx.events.append(
    threadId,
    state.snapshot.throughSeq,
    (position) => ({
      ...position,
      type: 'turn/started',
      turnId,
      payload: {
        turn: {
          ...start.payload.turn,
          status: 'running',
          startedAt: createdAt,
        },
      },
    }),
  )
  state = projectEvent(state, running)
  await tx.turns.save(running.payload.turn, 'created')

  const records: ItemPayload[] = [
    {
      type: 'assistant_message',
      text: '第一条助手公开回复',
      status: 'completed',
    },
    {
      type: 'tool_call',
      invocationId,
      toolName: 'read',
      argumentsDigest: 'digest',
      argumentsSummary: '已脱敏的参数',
      status: 'succeeded',
      resultSummary: '公开调用说明',
      artifactIds: [],
      error: null,
    },
    {
      type: 'approval',
      status: 'cancelled',
      resolution: null,
      request: {
        approvalId: `approval-${threadId}`,
        profileId,
        threadId,
        turnId,
        invocationId,
        toolName: 'read',
        reason: '历史审批原因',
        argumentsDigest: 'digest',
        argumentsSummary: '参数说明',
        resourceScopeSummary: '只读范围',
        policyRevision: 'policy-1',
        requestedAt: createdAt,
        expiresAt: createdAt + 1000,
      },
    },
    {
      type: 'context_compaction',
      fromSeq: 1,
      throughSeq: 4,
      projectorVersion: CORE_PROJECTOR_VERSION,
      summary: '公开压缩说明',
    },
    {
      type: 'expert_task_reference',
      remoteTaskBindingId: 'local-reference',
      expertId: 'example-expert',
      expertRevision: 'revision-1',
      label: '历史专家任务',
    },
    {
      type: 'artifact_reference',
      artifactId: 'opaque-file',
      label: '报告 <script>alert(1)</script>',
    },
    { type: 'user_message', content: [{ type: 'text', text: '继续查看' }] },
    {
      type: 'assistant_message',
      text: `最后一条回复 ${threadId}`,
      status: 'completed',
    },
  ]
  for (const payload of records) {
    const fact = await tx.events.append(
      threadId,
      state.snapshot.throughSeq,
      (position) => {
        const itemId = `item-${threadId}-${position.seq}`
        return {
          ...position,
          type: 'item/created',
          itemId,
          turnId,
          payload: {
            item: {
              profileId,
              threadId,
              turnId,
              itemId,
              createdAt,
              updatedAt: createdAt,
              createdSeq: position.seq,
              lastSeq: position.seq,
              payload,
            },
          },
        }
      },
    )
    state = projectEvent(state, fact)
    await tx.items.insert(fact.payload.item)
  }
  const end = await tx.events.append(
    threadId,
    state.snapshot.throughSeq,
    (position) => ({
      ...position,
      type: 'turn/settled',
      turnId,
      payload: {
        turn: {
          ...running.payload.turn,
          status: 'completed',
          completedAt: createdAt,
        },
      },
    }),
  )
  state = projectEvent(state, end)
  await tx.turns.save(end.payload.turn, 'running')
  await tx.threads.save(state.snapshot, admitted.throughSeq)
  return state
}
