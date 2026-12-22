import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  ExpertTurnChangedNotificationSchema,
  type ExpertTurnTarget,
} from '@browseros/harness-protocol/app/expert-turn'
import { readExpertTaskBindings } from '../fixtures/expert-catalog'
import {
  approved,
  type Wire,
  withExpertTurn,
} from '../fixtures/native-expert-turn'

const watch = 'expert/turn/watch'
const unwatch = 'expert/turn/unwatch'
const changed = 'expert/turn/changed'
const taskRead = 'expert/task/read'
const denied = { code: 'STALE_RESOURCE' }
function reference({ threadId, turnId, acceptedSeq }: ExpertTurnTarget) {
  return { threadId, turnId, acceptedSeq }
}
function notices(panel: Wire, id: string) {
  return panel.frames.flatMap((frame) => {
    if (frame.method !== changed) return []
    const { params } = ExpertTurnChangedNotificationSchema.parse(frame)
    return params.watchId === id ? [params.status] : []
  })
}
function counts(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query(`SELECT
   (SELECT count(*) FROM harness_turns) AS turns,
   (SELECT count(*) FROM harness_events) AS events,
   (SELECT count(*) FROM harness_tool_invocations) AS calls,
   (SELECT count(*) FROM harness_model_attempts) AS attempts`)
    .get()
}
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 非最近专家 Message 按接纳定位，串任务、旧实例与跨页退订均不生效，原版本撤回后不能重用`,
    () =>
      withExpertTurn(composition, async (fixture) => {
        const { panel, other, send, path, model, selection } = fixture
        const { original, first } = await approved(fixture, 'message')
        const second = await approved(fixture, 'task')
        const before = counts(path)
        const ref = reference(original)
        expect(first.reply?.kind).toBe('message')
        for (const patch of [
          { acceptedSeq: ref.acceptedSeq + 1 },
          { turnId: second.original.turnId },
          { threadId: second.original.threadId },
        ]) {
          expect(
            (await panel.call(watch, { ...ref, ...patch })).error.data,
          ).toMatchObject(denied)
        }
        const a = await panel.result(watch, ref)
        const b = await other.result(watch, ref)
        expect(a.target).toEqual(original)
        expect(b.target).toEqual(original)
        expect(a.watchId).not.toBe(b.watchId)
        expect(await panel.result('expert/turn/read', a.target)).toEqual(first)
        expect(
          (await panel.call(watch, reference(second.original))).error.data,
        ).toMatchObject({ code: 'HOST_UNAVAILABLE' })
        const release = { ...ref, watchId: a.watchId }
        expect(await other.result(unwatch, release)).toEqual({
          status: 'not_found',
        })
        expect(
          await panel.result(unwatch, {
            ...reference(second.original),
            watchId: a.watchId,
          }),
        ).toEqual({ status: 'not_found' })
        expect(await panel.result(unwatch, release)).toEqual({
          status: 'unsubscribed',
        })
        const next = await panel.result(watch, ref)
        expect(await panel.result(unwatch, release)).toEqual({
          status: 'not_found',
        })
        expect(counts(path)).toEqual(before)
        const settings = await other.result('agent/expert/settings/read', {})
        const grant = { expertId: selection.expertId, configRevision: 'v1' }
        const disabled = await other.result('agent/expert/enabled/set', {
          ...grant,
          enabled: false,
          expectedRevision: 0,
          afterDiscoveryId: settings.discoveryId,
        })
        for (const [wire, id] of [
          [panel, next.watchId],
          [other, b.watchId],
        ] as const) {
          await wire.waitFor(() =>
            notices(wire, id).find((s) => s === 'revoked'),
          )
          expect(notices(wire, id)).toEqual(['revoked'])
        }
        expect(notices(panel, a.watchId)).toEqual([])
        await other.result('agent/expert/enabled/set', {
          ...grant,
          enabled: true,
          expectedRevision: 1,
          afterDiscoveryId: disabled.discoveryId,
        })
        await fixture.host.experts.drain()
        expect((await panel.call(watch, ref)).error.data).toMatchObject(denied)
        expect(
          (await panel.call('expert/turn/read', original)).error.data,
        ).toMatchObject(denied)
        expect(send.requests).toHaveLength(2)
        expect(send.reads).toHaveLength(0)
        expect(model.received).toHaveLength(2)
      }),
    30000,
  )

  test(
    `${composition} 已安装历史和专家观察各占一席，首次关联管理线程后收到查询和取消结算提示，重挂零额外工具`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, send, path, model } = fixture
          const { original, first, target } = await approved(fixture)
          const ref = reference(original)
          const { threadId } = ref
          const { throughSeq } = await panel.result('thread/read', { threadId })
          const history = { threadId, throughSeq }
          await panel.result('history/watch', history)
          const page = await panel.result('history/read', history)
          const a = await panel.result(watch, ref)
          expect(a.target).toEqual(original)
          expect(
            (await panel.call('thread/list/watch', {})).error.data,
          ).toMatchObject({ code: 'HOST_UNAVAILABLE' })
          expect(send.reads).toHaveLength(0)
          await other.result('expert/task/refresh', {
            ...target,
            expectedVersion: 0,
          })
          const task = async (
            predicate: (x: Awaited<ReturnType<typeof state>>) => boolean,
          ) => {
            const timeout = AbortSignal.timeout(6000)
            for (;;) {
              const value = await state()
              if (predicate(value)) return value
              timeout.throwIfAborted()
              await Bun.sleep(10)
            }
          }
          function state() {
            return panel.result(taskRead, target)
          }
          const queried = await task((x) => x.phase === 'updated')
          await panel.waitFor(() =>
            notices(panel, a.watchId).find((s) => s === 'changed'),
          )
          const count = notices(panel, a.watchId).length
          const { version } = await other.result('expert/task/cancel', {
            ...target,
            expectedVersion: queried.version,
            confirmed: true,
          })
          const pending = (
            await task((x) => !!x.cancellation?.receipt?.pending)
          ).cancellation?.receipt?.pending
          assert(pending)
          const { approvalId, invocationId } = pending
          await other.result('expert/task/cancel/approval/respond', {
            ...target,
            version,
            approval: {
              threadId: pending.threadId,
              turnId: pending.turnId,
              approvalId,
              invocationId,
              decision: 'approve_once',
            },
          })
          const settled = await task(
            (x) => x.cancellation?.receipt?.outcome === 'settled',
          )
          expect(settled.latest).toEqual(queried.latest)
          await panel.waitFor(() => notices(panel, a.watchId)[count])
          expect(notices(panel, a.watchId)).not.toContain('revoked')
          const [binding] = readExpertTaskBindings(path)
          assert(binding?.readerThreadId)
          expect(
            (
              await other.call(watch, {
                ...ref,
                threadId: binding.readerThreadId,
              })
            ).error.data,
          ).toMatchObject(denied)
          expect(await panel.result('history/read', history)).toEqual(page)
          const baseline = counts(path)
          expect(
            await panel.result(unwatch, { ...ref, watchId: a.watchId }),
          ).toEqual({ status: 'unsubscribed' })
          for (let i = 0; i < 3; i++) {
            const fresh = await panel.result(watch, ref)
            expect(
              await panel.result('expert/turn/read', fresh.target),
            ).toEqual(first)
            expect(await state()).toEqual(settled)
            expect(
              await panel.result(unwatch, { ...ref, watchId: fresh.watchId }),
            ).toEqual({ status: 'unsubscribed' })
          }
          expect(counts(path)).toEqual(baseline)
          expect(model.received).toHaveLength(1)
          expect(send.reads).toHaveLength(1)
          expect(send.requests).toHaveLength(1)
          expect(send.cancels).toHaveLength(1)
        },
        { allowRead: true, allowCancel: true },
      ),
    30000,
  )
}
