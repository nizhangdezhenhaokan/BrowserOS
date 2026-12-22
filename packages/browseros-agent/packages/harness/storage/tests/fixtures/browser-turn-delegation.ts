import type { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import assert from 'node:assert/strict'
import type { PersistedTurnAdmission } from '@browseros/harness-core-api/ports/persistence'
import {
  BROWSER_TURN_DELEGATION_CHANGED,
  BrowserTurnDelegationChangedNotificationSchema,
  type BrowserTurnDelegationReadParams,
} from '@browseros/harness-protocol/app/browser-turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { HostLifecycle } from '../../../boot/src/lifecycle/host-runtime'
import { waitForValue } from './tool-task'
import type { connectWire } from './wire-client'

type Wire = ReturnType<typeof connectWire>
type Target = BrowserTurnDelegationReadParams
export const delegationMethod = 'browser/turn/delegation/read'
export const watchDelegation = 'browser/turn/delegation/watch'

/** 正式 Client 已先校验每个通知。另查原始 WebSocket 帧，防止泄漏子事件。 */
export async function waitForDelegationHint(
  wire: Wire,
  status: 'watching' | 'ended',
  start = 0,
) {
  await wire.waitFor(() =>
    wire.frames
      .slice(start)
      .find(
        (frame) =>
          frame.method === BROWSER_TURN_DELEGATION_CHANGED &&
          BrowserTurnDelegationChangedNotificationSchema.parse(frame).params
            .status === status,
      ),
  )
  for (const frame of wire.frames) {
    if (!frame.method) continue
    expect(frame.method).toBe(BROWSER_TURN_DELEGATION_CHANGED)
    expect(
      Object.keys(
        BrowserTurnDelegationChangedNotificationSchema.parse(frame).params,
      ),
    ).toEqual(['status'])
  }
}

/** 拒绝时第二页未启用观察，不能收到第一页的提示。 */
export async function checkFinalWatch(
  wire: Wire,
  outcome: 'approved' | 'snapshot-failed' | 'rejected',
) {
  if (outcome !== 'rejected') return waitForDelegationHint(wire, 'ended')
  expect(wire.frames.filter((frame) => frame.method)).toEqual([])
}

export async function checkDelegationBoundary(
  host: HostLifecycle,
  wire: Wire,
  unsigned: Wire,
  target: Target,
  { context }: PersistedTurnAdmission,
  throughSeq: number,
) {
  const { hostEpoch, principal } = context
  const read = host.readBrowserTurnDelegation
  const watch = host.watchBrowserTurnDelegation
  assert(read && watch)
  for (const override of [
    { hostEpoch: crypto.randomUUID() },
    { principal: { ...principal, profileId: 'different-profile' } },
    { principal: { ...principal, subjectId: 'different-owner' } },
  ]) {
    const result = await read(
      { type: 'internal', hostEpoch, principal, ...override },
      target,
    )
    expect(result.ok).toBe(false)
    const observed = await watch(
      { type: 'internal', hostEpoch, principal, ...override },
      target,
      () => {
        throw new Error('不能观察其他主体')
      },
      () => {},
      {},
    )
    expect(observed.ok).toBe(false)
  }
  expect(
    (await unsigned.call(delegationMethod, target)).error.data,
  ).toMatchObject({
    code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
  })
  expect(
    (await unsigned.call(watchDelegation, target)).error.data,
  ).toMatchObject({
    code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
  })
  for (const wrong of [
    { threadId: crypto.randomUUID() },
    { turnId: crypto.randomUUID() },
    { acceptedSeq: target.acceptedSeq + 1 },
  ]) {
    expect(
      (await wire.call(delegationMethod, { ...target, ...wrong })).error.data,
    ).toMatchObject({
      code: HARNESS_ERROR_CODES.STALE_RESOURCE,
    })
    expect(
      (await wire.call(watchDelegation, { ...target, ...wrong })).error.data,
    ).toMatchObject({ code: HARNESS_ERROR_CODES.STALE_RESOURCE })
  }
  expect(await wire.result(watchDelegation, target)).toEqual({
    status: 'watching',
  })
  expect(await wire.result(delegationMethod, target)).toEqual({
    ...target,
    throughSeq,
    delegation: { approval: 'pending', status: 'prepared', child: null },
  })
}

/** 截住原生返回，独立核对已进入 AX 边界的私账和仍在运行的子任务。 */
export async function checkDispatchedAx(
  db: Database,
  wire: Wire,
  target: Target,
  invocationId: string,
) {
  const statement = db.query<
    {
      throughSeq: number
      threadId: string
      turnId: string
      acceptedSeq: number
    },
    [string]
  >(
    `SELECT t.through_seq throughSeq, u.thread_id threadId, u.turn_id turnId,
     json_extract(u.turn_json, '$.acceptedSeq') acceptedSeq
     FROM harness_tool_invocations i JOIN harness_threads t USING(profile_id,thread_id)
     JOIN harness_turns u ON u.thread_id=i.thread_id AND u.turn_id=i.turn_id
     WHERE i.invocation_id=? AND i.dispatch_claimed=1 AND u.status='running'
     AND json_extract(i.snapshot_json,'$.status')='dispatched'`,
  )
  const { throughSeq, ...child } = await waitForValue(
    () => statement.get(invocationId) ?? undefined,
  )
  expect((await wire.call(delegationMethod, child)).error.data).toMatchObject({
    code: HARNESS_ERROR_CODES.STALE_RESOURCE,
  })
  const result = await wire.result(delegationMethod, target)
  expect(result.delegation).toEqual({
    approval: 'approve_once',
    status: 'dispatched',
    child: {
      status: 'running',
      throughSeq,
      settled: false,
      axStatus: 'dispatched',
    },
  })
}

/** 读独立连接的父子水位。即使原 Tab 已撤权，也只能读到原任务的有限状态。 */
export async function checkDelegationResult(
  db: Database,
  wire: Wire,
  target: Target,
  outcome:
    | 'approved'
    | 'snapshot-failed'
    | 'rejected'
    | 'stop-snapshot'
    | 'stop-revoked'
    | 'stop-pending',
) {
  const root = db
    .query<{ throughSeq: number }, [string]>(
      'SELECT through_seq throughSeq FROM harness_threads WHERE thread_id=?',
    )
    .get(target.threadId)
  assert(root)
  const child = db
    .query<{ throughSeq: number }, [string]>(
      `SELECT through_seq throughSeq FROM harness_delegations d JOIN harness_threads t
     ON d.child_thread_id=t.thread_id WHERE d.parent_turn_id=?`,
    )
    .get(target.turnId)
  const cancelled = outcome === 'stop-snapshot'
  const delegated =
    outcome === 'approved' || outcome === 'snapshot-failed' || cancelled
  const result = await wire.result(delegationMethod, target)
  if (delegated) {
    assert(child)
    expect(result).toEqual({
      ...target,
      ...root,
      delegation: {
        approval: 'approve_once',
        status: cancelled ? 'cancelled' : 'succeeded',
        child: {
          ...child,
          status: cancelled ? 'cancelled' : 'completed',
          settled: true,
          axStatus: cancelled
            ? 'cancelled'
            : outcome === 'approved'
              ? 'succeeded'
              : 'failed',
        },
      },
    })
  } else {
    expect(child).toBeNull()
    expect(result).toEqual({
      ...target,
      ...root,
      delegation:
        outcome === 'rejected'
          ? { approval: 'reject', status: 'failed', child: null }
          : { approval: 'cancelled', status: 'cancelled', child: null },
    })
  }
  expect(await wire.result(delegationMethod, target)).toEqual(result)
}
