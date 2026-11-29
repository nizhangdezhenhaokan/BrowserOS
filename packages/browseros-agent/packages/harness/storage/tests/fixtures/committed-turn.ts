import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import type { HookMap } from '../../../core/src/hooks/hook-types'

/** 在观察回调内打开独立连接，核对冻结的事实和同次提交的 Turn 投影。 */
export function checkCommittedTurn(
  path: string,
  input: Parameters<HookMap['turn/started' | 'turn/settled']>[0],
) {
  const { event, signal } = input
  assert.equal(signal.aborted, false)
  assert(
    [input, event, event.payload, event.payload.turn].every(Object.isFrozen),
  )
  assert.equal(Reflect.set(event.payload.turn, 'status', 'invalid'), false)

  const db = new Database(path, { readonly: true })
  try {
    const row = db
      .query<
        {
          event_id: string
          seq: number
          event_json: string
          turn_json: string
        },
        [string, string, number, string]
      >(`SELECT e.event_id, e.seq, e.event_json, u.turn_json
       FROM harness_events e JOIN harness_turns u USING (profile_id, thread_id)
       WHERE e.profile_id = ? AND e.thread_id = ? AND e.seq = ? AND u.turn_id = ?`)
      .get(event.profileId, event.threadId, event.seq, event.turnId)
    assert(row, '独立连接未读到已提交的事实和投影')
    assert.equal(row.event_id, event.eventId)
    assert.equal(row.seq, event.seq)
    assert.deepEqual(JSON.parse(row.event_json), event)
    assert.deepEqual(JSON.parse(row.turn_json), event.payload.turn)
  } finally {
    db.close()
  }
  return {
    eventId: event.eventId,
    seq: event.seq,
    status: event.payload.turn.status,
  }
}
