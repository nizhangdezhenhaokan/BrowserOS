import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ExpertTaskTarget } from '@browseros/harness-protocol/app/expert-task'
import {
  expertTaskState,
  expertTaskVersion,
} from '@browseros/harness-protocol/app/expert-task'
import { JsonRpcResponseError } from '../../../client/src/client'
import { readExpertTaskBindings } from '../fixtures/expert-catalog'
import {
  approved,
  type Wire,
  withExpertTurn,
} from '../fixtures/native-expert-turn'
import { waitForValue } from '../fixtures/tool-task'

const read = 'expert/task/read'
const refresh = 'expert/task/refresh'
const cancel = 'expert/task/cancel'
const answer = 'expert/task/cancel/approval/respond'
const allow = { allowRead: true, allowCancel: true }
function command(target: ExpertTaskTarget, expectedVersion = 0) {
  return { ...target, expectedVersion, confirmed: true as const }
}
async function current(panel: Wire, target: ExpertTaskTarget, prompt = false) {
  const timeout = AbortSignal.timeout(6500)
  for (;;) {
    const state = await panel.result(read, target)
    const receipt = state.cancellation?.receipt
    if (
      state.phase !== 'refreshing' &&
      (receipt?.outcome !== 'active' || (prompt && receipt.pending))
    )
      return state
    timeout.throwIfAborted()
    await Bun.sleep(15)
  }
}
async function decision(
  panel: Wire,
  target: ExpertTaskTarget,
  decision: 'approve_once' | 'reject' = 'approve_once',
) {
  const view = await current(panel, target, true)
  const receipt = view.cancellation?.receipt
  assert(receipt?.pending, JSON.stringify(view))
  const { approvalId, invocationId, threadId, turnId } = receipt.pending
  return {
    ...target,
    version: receipt.version,
    approval: { approvalId, invocationId, threadId, turnId, decision },
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 原任务查询和取消串行，取消必须单独批准，保留首次回执与最近查询`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, send, path, model } = fixture
          const { target, original, first } = await approved(fixture)
          expect((await panel.result(read, target)).cancellation).toEqual({
            canRefresh: true,
            receipt: null,
          })
          await panel.result(refresh, { ...target, expectedVersion: 0 })
          const query = await current(other, target)
          expect(query.latest?.state).toBe('working')
          send.answer('TASK_STATE_CANCELED', '已结束')
          const cmd = command(target, query.version)
          const responses = await Promise.allSettled([
            panel.result(cancel, cmd),
            other.result(cancel, cmd),
          ])
          expect(
            responses.filter((v) => v.status === 'fulfilled'),
            responses
              .map((x) => (x.status === 'rejected' ? x.reason.message : 'ok'))
              .join(' '),
          ).toHaveLength(1)
          const params = await decision(other, target)
          expect(params.approval.threadId).not.toBe(target.threadId)
          // 知道取消审批的内部根 Thread 标识，仍不能用会话目录读取其快照。
          expect(
            (await other.result('thread/list', {})).items.map(
              (row) => row.threadId,
            ),
          ).toEqual([target.threadId])
          expect(
            (
              await panel.call('thread/read', {
                threadId: params.approval.threadId,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          assert(first.decision)
          expect(params.approval.approvalId).not.toBe(first.decision.approvalId)
          expect(send.cancels).toHaveLength(0)
          expect(
            (
              await panel.call(refresh, {
                ...target,
                expectedVersion: params.version,
              })
            ).error.data,
          ).toBeDefined()
          for (const wrong of [
            { ...params, version: query.version },
            { ...params, taskId: crypto.randomUUID() },
            {
              ...params,
              approval: {
                ...params.approval,
                threadId: target.threadId,
                turnId: target.turnId,
              },
            },
            {
              ...params,
              approval: {
                ...params.approval,
                invocationId: first.decision.invocationId,
              },
            },
          ])
            expect((await panel.call(answer, wrong)).error.data).toBeDefined()
          const recorded = await other.result(answer, params)
          expect(recorded.decision).toBe('approve_once')
          const result = await current(panel, target)
          const receipt = result.cancellation?.receipt
          expect(receipt).toMatchObject({
            version: params.version,
            expectedVersion: query.version,
            status: 'completed',
            outcome: 'settled',
            decision: recorded,
            pending: null,
            observation: { state: 'canceled', taskId: target.taskId },
          })
          expect(result.latest).toEqual(query.latest)
          expect(expertTaskState(result, 'submitted')).toBe('canceled')
          expect(await panel.result(answer, params)).toEqual(recorded)
          expect(await panel.result('expert/turn/read', original)).toEqual(
            first,
          )
          expect(await other.result(read, target)).toEqual(result)
          for (const expectedVersion of [0, query.version, params.version]) {
            expect(
              (await other.call(cancel, command(target, expectedVersion))).error
                .data,
            ).toBeDefined()
            expect(
              (await panel.call(refresh, { ...target, expectedVersion })).error
                .data,
            ).toBeDefined()
          }
          expect(send.cancels).toHaveLength(1)
          expect(send.cancels[0]).toMatchObject({
            method: 'CancelTask',
            params: { id: 'remote-task', tenant: 'fixture-tenant' },
          })
          expect(send.reads).toHaveLength(1)
          expect(send.requests).toHaveLength(1)
          expect(model.received).toHaveLength(1)
          expect(readExpertTaskBindings(path)[0]?.observation).toMatchObject({
            state: 'submitted',
          })
          assert(send.cancelKey && send.readKey)
          for (const value of [
            'remote-task',
            'remote-context',
            'fixture-tenant',
            send.cancelKey,
            send.readKey,
            send.key,
          ])
            expect(JSON.stringify(result)).not.toContain(value)
          using db = new Database(path, { readonly: true })
          const snapshot = db
            .query<{ snapshot_json: string }, [string]>(
              'SELECT snapshot_json FROM harness_tool_invocations WHERE thread_id=? ORDER BY rowid DESC LIMIT 1',
            )
            .get(params.approval.threadId)
          assert(snapshot)
          expect(JSON.parse(snapshot.snapshot_json)).toMatchObject({
            status: 'succeeded',
            dispatch: 'dispatched',
            origin: { source: 'tool-task' },
            tool: { toolName: 'cancel_expert_task' },
            authorization: { approval: { decision: recorded } },
          })
        },
        allow,
      ),
    30000,
  )
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 取消默认关闭，发送与查询许可不能发起取消或答复取消审批`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, send } = fixture
          const { target, first } = await approved(fixture)
          assert(first.decision)
          const state = await panel.result(read, target)
          expect(state.cancellation).toBeUndefined()
          expect(
            (await panel.call(cancel, command(target))).error.data,
          ).toBeDefined()
          const { threadId, turnId, approvalId, invocationId } = first.decision
          expect(
            (
              await panel.call(answer, {
                ...target,
                version: 1,
                approval: {
                  threadId,
                  turnId,
                  approvalId,
                  invocationId,
                  decision: 'approve_once',
                },
              })
            ).error.data,
          ).toBeDefined()
          expect(send.cancels).toHaveLength(0)
          expect(send.reads).toHaveLength(0)
        },
        { allowRead: true },
      ),
    30000,
  )

  test(
    `${composition} 仅授权取消时禁止查询，拒绝不派发，新接纳必须重新确认审批`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, send } = fixture
          const { target, original, first } = await approved(fixture)
          expect((await panel.result(read, target)).cancellation).toEqual({
            canRefresh: false,
            receipt: null,
          })
          expect(
            (await panel.call(refresh, { ...target, expectedVersion: 0 })).error
              .data,
          ).toBeDefined()
          const firstCancel = await panel.result(cancel, command(target))
          const refuse = await decision(other, target, 'reject')
          const rejected = await other.result(answer, refuse)
          expect(
            (await current(panel, target)).cancellation?.receipt,
          ).toMatchObject({
            outcome: 'not-dispatched',
            decision: rejected,
            pending: null,
            observation: null,
          })
          expect(send.cancels).toHaveLength(0)
          expect(
            (await panel.call(cancel, command(target))).error.data,
          ).toBeDefined()
          const again = await panel.result(
            cancel,
            command(target, firstCancel.version),
          )
          expect(again.version).toBeGreaterThan(firstCancel.version)
          const permit = await decision(other, target)
          expect(permit.approval.approvalId).not.toBe(
            refuse.approval.approvalId,
          )
          expect(
            (
              await panel.call(answer, {
                ...permit,
                approval: { ...refuse.approval, decision: 'approve_once' },
              })
            ).error.data,
          ).toBeDefined()
          send.answer('TASK_STATE_COMPLETED', '早已完成')
          await other.result(answer, permit)
          const latest = await current(panel, target)
          expect(expertTaskState(latest, 'submitted')).toBe('completed')
          expect(latest.latest).toBeNull()
          expect(send.cancels).toHaveLength(1)
          expect(send.reads).toHaveLength(0)
          expect(await panel.result('expert/turn/read', original)).toEqual(
            first,
          )
        },
        { allowCancel: true },
      ),
    30000,
  )

  test(
    `${composition} 断线后按同一审批和派发回读，进行中禁止刷新，非终态回执须显式核实`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, host, send } = fixture
          const { target, original, first } = await approved(fixture)
          const accepted = await panel.result(cancel, command(target))
          await panel.close()
          const later = await host.connect()
          const approve = await decision(later, target)
          expect(approve.version).toBe(accepted.version)
          const release = Promise.withResolvers<void>()
          send.hold(() => release.promise)
          try {
            await later.result(answer, approve)
            await waitForValue(() => send.cancels.length === 1 || undefined)
            await later.close()
            const running = await other.result(read, target)
            expect(running.cancellation?.receipt?.outcome).toBe('active')
            expect(expertTaskState(running, 'submitted')).toBe('submitted')
            expect(
              (await other.call(cancel, command(target, accepted.version)))
                .error.data,
            ).toBeDefined()
            expect(
              (
                await other.call(refresh, {
                  ...target,
                  expectedVersion: accepted.version,
                })
              ).error.data,
            ).toBeDefined()
          } finally {
            release.resolve()
          }
          const reattached = await host.connect()
          const settled = await current(reattached, target)
          expect(settled.cancellation?.receipt).toMatchObject({
            outcome: 'settled',
            observation: { state: 'working' },
          })
          expect(expertTaskState(settled, 'submitted')).toBe('working')
          expect(
            (await other.call(cancel, command(target, accepted.version))).error
              .data,
          ).toBeDefined()
          expect(send.reads).toHaveLength(0)
          send.answer('TASK_STATE_CANCELED')
          await other.result(refresh, {
            ...target,
            expectedVersion: expertTaskVersion(settled),
          })
          const verified = await current(reattached, target)
          expect(verified.latest?.state).toBe('canceled')
          expect(expertTaskState(verified, 'submitted')).toBe('canceled')
          expect(verified.cancellation).toEqual(settled.cancellation)
          expect(await other.result('expert/turn/read', original)).toEqual(
            first,
          )
          expect(send.reads).toHaveLength(1)
          expect(send.cancels).toHaveLength(1)
        },
        allow,
      ),
    30000,
  )

  for (const fail of ['lost', 'wrong-id', 'wrong-context']) {
    test(
      `${composition} 响应 ${fail} 保留未确认取消，禁重发并由独立 GetTask 确认远端事实`,
      () =>
        withExpertTurn(
          composition,
          async (fixture) => {
            const { panel, other, send } = fixture
            const { target, first, original } = await approved(fixture)
            await panel.result(refresh, { ...target, expectedVersion: 0 })
            const previous = await current(other, target)
            const attempt = command(target, previous.version)
            await panel.result(cancel, attempt)
            const params = await decision(other, target)
            send.answer(fail)
            await panel.result(answer, params)
            const result = await current(other, target)
            expect(result.cancellation?.receipt).toMatchObject({
              outcome: 'unconfirmed',
              observation: null,
              decision: { decision: 'approve_once' },
            })
            expect(result.latest).toEqual(previous.latest)
            expect(await panel.result(read, target)).toEqual(result)
            for (const n of [previous.version, params.version])
              expect(
                (await other.call(cancel, command(target, n))).error.data,
              ).toBeDefined()
            send.answer('TASK_STATE_FAILED')
            await other.result(refresh, {
              ...target,
              expectedVersion: expertTaskVersion(result),
            })
            const failed = await current(panel, target)
            expect(expertTaskState(failed, 'working')).toBe('failed')
            expect(failed.cancellation).toEqual(result.cancellation)
            expect(await panel.result('expert/turn/read', original)).toEqual(
              first,
            )
            expect(send.cancels).toHaveLength(1)
            expect(send.reads).toHaveLength(2)
          },
          allow,
        ),
      30000,
    )
  }

  test(`${composition} 派发后失去原主体的调用索引不能把未确认取消解释为未派发`, async () => {
    await withExpertTurn(
      composition,
      async (fixture) => {
        const { panel, other, path, send } = fixture
        const { target } = await approved(fixture)
        const { version } = await panel.result(cancel, command(target))
        const permit = await decision(other, target)
        send.answer('lost')
        await other.result(answer, permit)
        const settled = await current(panel, target)
        expect(settled.cancellation?.receipt?.outcome).toBe('unconfirmed')
        using db = new Database(path)
        const { invocationId } = permit.approval
        const row = db
          .query<{ subject_id: string }, [string]>(
            'SELECT subject_id FROM harness_tool_invocations WHERE invocation_id=?',
          )
          .get(invocationId)
        assert(row)
        const change = db.query(
          'UPDATE harness_tool_invocations SET subject_id=? WHERE invocation_id=?',
        )
        try {
          change.run(crypto.randomUUID(), invocationId)
          expect((await other.call(read, target)).error.data).toBeDefined()
          expect(
            (await panel.call(cancel, command(target, version))).error.data,
          ).toBeDefined()
        } finally {
          change.run(row.subject_id, invocationId)
        }
        expect(await panel.result(read, target)).toEqual(settled)
        expect(send.cancels).toHaveLength(1)
        expect(send.reads).toHaveLength(0)
      },
      allow,
    )
  }, 30000)

  test(
    `${composition} 不能替换原任务与专家，GetTask 未结算时拒绝取消，已到终态拒绝取消`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, send } = fixture
          const { target } = await approved(fixture)
          for (const change of [
            { threadId: crypto.randomUUID() },
            { turnId: crypto.randomUUID() },
            { textDigest: 'f'.repeat(64) },
            { clientRequestId: 'other' },
            { taskId: crypto.randomUUID() },
            { acceptedSeq: target.acceptedSeq + 1 },
            { expertRevision: crypto.randomUUID() },
            { expertId: 'other' },
          ])
            expect(
              (await panel.call(cancel, command({ ...target, ...change })))
                .error.data,
            ).toBeDefined()
          const release = Promise.withResolvers<void>()
          send.hold(() => release.promise)
          send.answer('TASK_STATE_REJECTED')
          const attempt = await panel.result(refresh, {
            ...target,
            expectedVersion: 0,
          })
          try {
            await waitForValue(() => send.reads.length === 1 || undefined)
            expect(
              (await other.call(cancel, command(target, attempt.version))).error
                .data,
            ).toBeDefined()
          } finally {
            release.resolve()
          }
          expect((await current(panel, target)).latest?.state).toBe('rejected')
          expect(
            (await other.call(cancel, command(target, attempt.version))).error
              .data,
          ).toBeDefined()
          expect(send.cancels).toHaveLength(0)
        },
        allow,
      ),
    30000,
  )
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 答复时回到原调用，原绑定或审批归属改变均不允许发包`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, path, send } = fixture
          const { target } = await approved(fixture)
          await panel.result(cancel, command(target))
          const params = await decision(other, target)
          const [binding] = readExpertTaskBindings(path)
          assert(binding?.observation?.type === 'task')
          using db = new Database(path)
          const update = db.query(
            'UPDATE harness_expert_tasks SET binding_json=? WHERE task_id=?',
          )
          for (const change of [
            { observation: { ...binding.observation, contextId: 'other' } },
            { observation: { ...binding.observation, remoteTaskId: 'other' } },
            { readerThreadId: crypto.randomUUID() },
            { route: { ...binding.route, tenant: 'other' } },
            { route: { ...binding.route, endpoint: 'https://foreign.test' } },
          ]) {
            try {
              update.run(
                JSON.stringify({ ...binding, ...change }),
                target.taskId,
              )
              expect(
                (await other.call(answer, params)).error.data,
              ).toBeDefined()
              expect((await panel.call(read, target)).error.data).toBeDefined()
            } finally {
              update.run(JSON.stringify(binding), target.taskId)
            }
          }
          expect(send.cancels).toHaveLength(0)
          await panel.result(answer, {
            ...params,
            approval: { ...params.approval, decision: 'reject' },
          })
          expect(
            (await current(other, target)).cancellation?.receipt?.decision
              ?.decision,
          ).toBe('reject')
          expect(send.cancels).toHaveLength(0)
        },
        allow,
      ),
    30000,
  )

  for (const stage of ['approval', 'credential', 'sent'] as const) {
    test(`${composition} ${stage} 时撤销专家，不能新派发或交付已撤权正文`, async () => {
      const release = Promise.withResolvers<void>()
      let credential = false
      await withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, send, selection, path } = fixture
          const { target } = await approved(fixture)
          await panel.result(cancel, command(target))
          const params = await decision(other, target)
          const privateText = '撤权后不得交付的取消结果'
          send.answer('TASK_STATE_CANCELED', privateText)
          try {
            if (stage !== 'approval') {
              if (stage === 'sent') send.hold(() => release.promise)
              await panel.result(answer, params)
              await waitForValue(
                () =>
                  (stage === 'sent' ? send.cancels.length === 1 : credential) ||
                  undefined,
              )
            }
            const settings = await other.result(
              'agent/expert/settings/read',
              {},
            )
            await other.result('agent/expert/enabled/set', {
              expertId: selection.expertId,
              configRevision: 'v1',
              enabled: false,
              expectedRevision: 0,
              afterDiscoveryId: settings.discoveryId,
            })
            if (stage === 'approval')
              expect(
                (await panel.call(answer, params)).error.data,
              ).toBeDefined()
          } finally {
            release.resolve()
          }
          expect((await panel.call(read, target)).error.data).toBeDefined()
          if (stage !== 'approval') {
            using db = new Database(path, { readonly: true })
            const state = db.query<{ status: string }, [string]>(
              'SELECT status FROM harness_turns WHERE thread_id=?',
            )
            await waitForValue(
              () =>
                ['failed', 'interrupted'].includes(
                  state.get(params.approval.threadId)?.status ?? '',
                ) || undefined,
            )
            const invocation = db
              .query<{ snapshot_json: string }, [string]>(
                'SELECT snapshot_json FROM harness_tool_invocations WHERE thread_id=?',
              )
              .get(params.approval.threadId)
            assert(invocation)
            expect(invocation.snapshot_json).not.toContain(privateText)
            expect(JSON.parse(invocation.snapshot_json).output).toBeNull()
          }
          expect(send.cancels).toHaveLength(stage === 'sent' ? 1 : 0)
        },
        {
          ...allow,
          beforeCancelCredential: async () => {
            if (stage === 'credential') {
              credential = true
              await release.promise
            }
          },
        },
      )
    }, 30000)
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 首次回执为远端终态时取消拒绝且零管理接纳`, async () => {
    await withExpertTurn(
      composition,
      async (fixture) => {
        const { send, panel, path } = fixture
        send.firstState('TASK_STATE_COMPLETED')
        const { target } = await approved(fixture)
        expect(
          (await panel.call(cancel, command(target))).error.data,
        ).toMatchObject({ code: 'STALE_RESOURCE' })
        expect(readExpertTaskBindings(path)[0]?.readerThreadId).toBeUndefined()
        expect(send.reads).toHaveLength(0)
        expect(send.cancels).toHaveLength(0)
      },
      allow,
    )
  }, 30000)

  test(`${composition} 同一前驱并发刷新和取消只接纳一次，通用审批不可绕过，决定竞争只认持久胜者`, async () => {
    await withExpertTurn(
      composition,
      async (fixture) => {
        const { panel, other, send } = fixture
        const { target, first, original } = await approved(fixture)
        const attempts = await Promise.allSettled([
          panel.result(cancel, command(target)),
          other.result(refresh, { ...target, expectedVersion: 0 }),
        ])
        const failed = attempts.filter((r) => r.status === 'rejected')
        expect(failed).toHaveLength(1)
        expect(failed[0]?.reason).toBeInstanceOf(JsonRpcResponseError)
        const queried = attempts[1].status === 'fulfilled'
        if (queried) {
          const seen = await current(other, target)
          expect(seen.latest?.state).toBe('working')
          await panel.result(cancel, command(target, seen.version))
        }
        const permit = await decision(panel, target)
        const deny = {
          ...permit,
          approval: { ...permit.approval, decision: 'reject' as const },
        }
        expect(
          (await other.call('approval/respond', permit.approval)).error.data,
        ).toBeDefined()
        expect(
          (
            await other.call('expert/turn/approval/respond', {
              ...original,
              ...permit.approval,
            })
          ).error.data,
        ).toBeDefined()
        expect(
          (
            await other.call('turn/interrupt', {
              threadId: permit.approval.threadId,
              turnId: permit.approval.turnId,
            })
          ).error.data,
        ).toBeDefined()
        expect(send.cancels).toHaveLength(0)
        send.answer('TASK_STATE_CANCELED')
        const replies = await Promise.allSettled([
          panel.result(answer, permit),
          other.result(answer, deny),
        ])
        const success = replies.filter((r) => r.status === 'fulfilled')
        expect(
          replies.find((r) => r.status === 'rejected')?.reason,
        ).toBeInstanceOf(JsonRpcResponseError)
        expect(success).toHaveLength(1)
        const settled = await current(other, target)
        const winner = settled.cancellation?.receipt?.decision
        assert(winner)
        expect(success[0]?.value).toEqual(winner)
        const approvedOnce = winner.decision === 'approve_once'
        expect(settled.cancellation?.receipt?.outcome).toBe(
          approvedOnce ? 'settled' : 'not-dispatched',
        )
        expect(
          await panel.result(answer, approvedOnce ? permit : deny),
        ).toEqual(winner)
        expect(
          (await other.call(answer, approvedOnce ? deny : permit)).error.data,
        ).toBeDefined()
        expect(send.reads).toHaveLength(queried ? 1 : 0)
        expect(send.cancels).toHaveLength(approvedOnce ? 1 : 0)
        expect(await panel.result('expert/turn/read', original)).toEqual(first)
      },
      allow,
    )
  }, 30000)
  test(`${composition} 取消私账的派发占用、审批消费、绑定或结果矛盾时不返回回执也不重新执行`, async () => {
    await withExpertTurn(
      composition,
      async (fixture) => {
        const { panel, other, path, send } = fixture
        const { target, original, first } = await approved(fixture)
        const { version } = await panel.result(cancel, command(target))
        const permit = await decision(other, target)
        send.answer('TASK_STATE_WORKING')
        await other.result(answer, permit)
        const settled = await current(panel, target)
        const { invocationId } = permit.approval
        using db = new Database(path)
        const row = db
          .query<{ snapshot_json: string; claimed_revision: string }, [string]>(
            'SELECT snapshot_json,claimed_revision FROM harness_tool_invocations WHERE invocation_id=?',
          )
          .get(invocationId)
        assert(row?.claimed_revision)
        const update = db.query(
          'UPDATE harness_tool_invocations SET snapshot_json=?, dispatch_claimed=?, claimed_revision=? WHERE invocation_id=?',
        )
        const snapshot = JSON.parse(row.snapshot_json)
        expect(snapshot.output.value).toEqual(
          settled.cancellation?.receipt?.observation,
        )
        assert(send.cancelKey && send.readKey)
        for (const value of [
          send.key,
          send.cancelKey,
          send.readKey,
          'remote-task',
          'remote-context',
          'fixture-tenant',
        ])
          expect(row.snapshot_json).not.toContain(value)
        for (const variant of ['claim', 'consumption', 'binding', 'output']) {
          const changed = structuredClone(snapshot)
          if (variant === 'consumption')
            changed.authorization.approval.decision.invocationId =
              crypto.randomUUID()
          if (variant === 'binding')
            changed.intent.context.resources.references[3].resourceId =
              'b'.repeat(64)
          if (variant === 'output')
            changed.output.value.taskId = crypto.randomUUID()
          const claimed = variant !== 'claim'
          try {
            update.run(
              JSON.stringify(changed),
              Number(claimed),
              claimed ? row.claimed_revision : null,
              invocationId,
            )
            expect((await other.call(read, target)).error.data).toBeDefined()
            expect(
              (
                await panel.call(refresh, {
                  ...target,
                  expectedVersion: version,
                })
              ).error.data,
            ).toBeDefined()
            expect(
              (await other.call(cancel, command(target, version))).error.data,
            ).toBeDefined()
            expect(await panel.result('expert/turn/read', original)).toEqual(
              first,
            )
          } finally {
            update.run(row.snapshot_json, 1, row.claimed_revision, invocationId)
          }
        }
        expect(await panel.result(read, target)).toEqual(settled)
        expect(send.cancels).toHaveLength(1)
        expect(send.reads).toHaveLength(0)
      },
      allow,
    )
  }, 30000)
}
