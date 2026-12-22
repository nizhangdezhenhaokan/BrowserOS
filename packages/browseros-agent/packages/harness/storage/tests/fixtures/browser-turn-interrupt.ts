import type { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import assert from 'node:assert/strict'
import type { PersistedTurnAdmission } from '@browseros/harness-core-api/ports/persistence'
import type { BrowserTurnInterruptParams } from '@browseros/harness-protocol/app/browser-turn'
import { NATIVE_BROWSER_CANCEL } from '@browseros/harness-protocol/native/browser-gateway'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { HostLifecycle } from '../../../boot/src/lifecycle/host-runtime'
import { observeBrowserRoot } from './browser-turn-observation'
import { waitForValue } from './tool-task'
import type { connectWire } from './wire-client'

type Wire = ReturnType<typeof connectWire>
const method = 'browser/turn/interrupt'

/** 已接纳的根任务不能由其他主体、通用工作区入口或错误的接纳目标中断。 */
export async function checkBrowserInterruptBoundary(
  host: HostLifecycle,
  wire: Wire,
  target: BrowserTurnInterruptParams,
  admission: PersistedTurnAdmission,
) {
  const { threadId, turnId, acceptedSeq } = target
  const { principal, hostEpoch } = admission.context
  const interrupt = host.interruptBrowserTurn
  assert(interrupt)
  for (const override of [
    { hostEpoch: crypto.randomUUID() },
    { principal: { ...principal, profileId: 'different-profile' } },
    { principal: { ...principal, subjectId: 'another-subject' } },
  ]) {
    const result = await interrupt(
      { type: 'internal', hostEpoch, principal, ...override },
      target,
    )
    expect(result.ok).toBe(false)
  }
  for (const wrong of [
    { threadId: crypto.randomUUID() },
    { turnId: crypto.randomUUID() },
    { acceptedSeq: acceptedSeq + 1 },
  ]) {
    expect(
      (await wire.call(method, { ...target, ...wrong })).error.data,
    ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
  }
  expect(
    (await wire.call('turn/interrupt', { threadId, turnId })).error.data,
  ).toMatchObject({ code: HARNESS_ERROR_CODES.PERMISSION_DENIED })
  const { snapshot, pendingApproval } = await wire.result(
    'browser/turn/approval/read',
    { threadId, turnId },
  )
  expect(snapshot.turn.status).toBe('running')
  expect(pendingApproval).not.toBeNull()
}

/** 在保持目录或固定历史窗口的连接上停止原执行。 */
export async function interruptFromHistory(
  wire: Wire,
  target: BrowserTurnInterruptParams,
  history: boolean,
) {
  const { threadId } = target
  const { throughSeq, reference, confirmChange } = await observeBrowserRoot(
    wire,
    target,
    history,
  )
  const reply = await wire.result(method, target)
  expect(reply.throughSeq).toBeGreaterThan(throughSeq)
  await confirmChange()
  return {
    reply,
    async confirm(restored: Wire) {
      const snapshot = await wire.result('thread/read', { threadId })
      expect(snapshot.activeTurnId).toBeNull()
      const terminal = await wire.result('thread/turn/read', reference)
      expect(terminal).toMatchObject({
        ...target,
        status: 'cancelled',
        throughSeq: snapshot.throughSeq,
      })
      expect(terminal.throughSeq).toBeGreaterThanOrEqual(reply.throughSeq)
      expect(await restored.result('thread/turn/read', reference)).toEqual(
        terminal,
      )
      await confirmChange()
    },
  }
}

/** 原终态必须能从独立 SQLite 连接回读；原请求迟到不能再派发。 */
export async function checkInterruptedRoot(
  wire: Wire,
  db: Database,
  target: BrowserTurnInterruptParams,
  throughSeq: number,
) {
  const { threadId, turnId } = target
  const read = db.query<
    { turn_json: string; through_seq: number },
    [string, string]
  >(
    `SELECT u.turn_json,t.through_seq FROM harness_turns u JOIN harness_threads t USING(profile_id,thread_id)
      WHERE u.thread_id=? AND u.turn_id=? AND u.status='cancelled'`,
  )
  const terminal = await waitForValue(
    () => read.get(threadId, turnId) ?? undefined,
  )
  expect(terminal.through_seq).toBeGreaterThanOrEqual(throughSeq)
  expect(
    await wire.result('browser/turn/approval/read', { threadId, turnId }),
  ).toEqual({
    snapshot: {
      turn: JSON.parse(terminal.turn_json),
      throughSeq: terminal.through_seq,
    },
    pendingApproval: null,
  })
  expect(await wire.result(method, target)).toEqual({
    threadId,
    turnId,
    status: 'cancelled',
    throughSeq: terminal.through_seq,
  })
  expect(
    await wire.result('browser/turn/result/read', { threadId, turnId }),
  ).toEqual({ summary: null })
}

/** 先截住 AX 退出帧，独立检查根取消、子任务退出和审批回执。 */
export async function checkStoppingSnapshot(
  db: Database,
  third: Wire,
  fourth: Wire,
  interruptTarget: BrowserTurnInterruptParams,
  {
    grantId,
    invocationId,
    id,
    lines,
    send,
  }: {
    grantId: string
    invocationId: string
    id: string | number
    lines: AsyncIterator<string>
    send: (frame: object) => void
  },
) {
  const { threadId, turnId } = interruptTarget
  const target = { threadId, turnId }
  const child = db
    .query<{ threadId: string; turnId: string; acceptedSeq: number }, []>(
      `SELECT child_thread_id threadId, child_turn_id turnId, json_extract(turn_json, '$.acceptedSeq') acceptedSeq
     FROM harness_delegations JOIN harness_turns ON turn_id=child_turn_id AND thread_id=child_thread_id`,
    )
    .get()
  assert(child)
  expect(
    (await third.call('browser/turn/interrupt', child)).error.data,
  ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
  const readInvocation = db.query<{ status: string }, [string]>(
    "SELECT json_extract(snapshot_json, '$.status') AS status FROM harness_tool_invocations WHERE invocation_id = ?",
  )
  const status = () => readInvocation.get(invocationId)
  await waitForValue(() => status()?.status === 'dispatched' || undefined)
  const stopped = await third.result('browser/turn/interrupt', interruptTarget)
  expect(stopped).toMatchObject({
    ...target,
    status: 'cancelling',
  })
  const cancel = await lines.next()
  assert(!cancel.done)
  expect(JSON.parse(cancel.value)).toMatchObject({
    method: NATIVE_BROWSER_CANCEL,
    params: { grantId, invocationId },
  })
  expect(status()?.status).toBe('dispatched')
  // 另一签名连接迟到的请求仍指向同一根任务。子执行退出前不能提前结算。
  expect(await fourth.result(method, interruptTarget)).toEqual(stopped)
  expect(
    (await fourth.result('browser/turn/approval/read', target)).snapshot.turn
      .status,
  ).toBe('cancelling')
  send({
    id,
    result: {
      grantId,
      invocationId,
      status: 'exited',
      outcome: 'cancelled',
    },
  })
  await checkInterruptedRoot(fourth, db, interruptTarget, stopped.throughSeq)
  expect(status()?.status).toBe('cancelled')
  expect(
    db
      .query('SELECT status FROM harness_turns WHERE turn_id = ?')
      .get(child.turnId),
  ).toEqual({ status: 'cancelled' })
}
