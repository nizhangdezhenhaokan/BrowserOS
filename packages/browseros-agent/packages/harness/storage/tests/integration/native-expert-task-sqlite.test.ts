import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ExpertTaskTarget } from '@browseros/harness-protocol/app/expert-task'
import { readExpertTaskBindings } from '../fixtures/expert-catalog'
import {
  approved,
  type Wire,
  withExpertTurn,
} from '../fixtures/native-expert-turn'
import { waitForValue } from '../fixtures/tool-task'

const read = 'expert/task/read'
const refresh = 'expert/task/refresh'
const allow = { allowRead: true }

async function settled(panel: Wire, target: ExpertTaskTarget) {
  const timeout = AbortSignal.timeout(6000)
  for (;;) {
    const view = await panel.result(read, target)
    if (view.phase !== 'refreshing') return view
    timeout.throwIfAborted()
    await Bun.sleep(10)
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} GetTask 仅经受控只读执行，原审批与首次观察不变，两页恢复上次有效结果`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, send, path, model } = fixture
          const { target, original, first } = await approved(fixture)
          assert(first.reply?.kind === 'task')
          expect(await other.result(read, target)).toEqual({
            ...target,
            phase: 'initial',
            version: 0,
            observedVersion: 0,
            latest: null,
          })
          expect(send.reads).toHaveLength(0)
          const receipt = await panel.result(refresh, {
            ...target,
            expectedVersion: 0,
          })
          const working = await settled(other, target)
          expect(working).toMatchObject({
            version: receipt.version,
            observedVersion: receipt.version,
            phase: 'updated',
            latest: {
              state: 'working',
              taskId: target.taskId,
              source: 'external-agent-data',
            },
          })
          // GetTask 已提交管理线程。签名目录仍只显示专家的原始用户会话。
          expect(
            (await panel.result('thread/list', {})).items.map(
              (row) => row.threadId,
            ),
          ).toEqual([target.threadId])
          expect(
            (await other.result('thread/read', { threadId: target.threadId }))
              .thread.agentDefinitionId,
          ).toBe('native-expert-text')
          const selected = await other.result('thread/read', {
            threadId: target.threadId,
          })
          const history = await panel.result('history/read', {
            threadId: target.threadId,
            throughSeq: selected.throughSeq,
          })
          expect(history.items.map((item) => item.payload.type)).toContain(
            'approval',
          )
          expect(JSON.stringify(history)).toContain(target.expertRevision)
          expect(JSON.stringify(history)).not.toContain('外部文本')
          expect(working.latest?.text).toContain('<i>外部文本</i>')
          assert(send.readKey)
          for (const secret of [
            'remote-task',
            'remote-context',
            'fixture-tenant',
            send.readKey,
            send.key,
          ])
            expect(JSON.stringify([working, history])).not.toContain(secret)
          expect(send.reads[0]).toMatchObject({
            method: 'GetTask',
            params: { id: 'remote-task', tenant: 'fixture-tenant' },
          })
          expect(await panel.result('expert/turn/read', original)).toEqual(
            first,
          )
          expect(
            (await other.call(refresh, { ...target, expectedVersion: 0 })).error
              .data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          let expectedVersion = working.version
          for (const state of ['wrong-id', 'wrong-context', 'lost']) {
            send.answer(state)
            const accepted = await panel.result(refresh, {
              ...target,
              expectedVersion,
            })
            const failed = await settled(other, target)
            expect(failed).toEqual({
              ...working,
              phase: 'failed',
              version: accepted.version,
            })
            expectedVersion = failed.version
          }
          send.answer('TASK_STATE_COMPLETED', `结果${'🔔'.repeat(2000)}`)
          await panel.result(refresh, { ...target, expectedVersion })
          const done = await settled(other, target)
          expect(done.latest?.state).toBe('completed')
          expect(Array.from(done.latest?.text ?? '')).toHaveLength(1024)
          expect(await panel.result('expert/turn/read', original)).toEqual(
            first,
          )
          expect(
            (
              await panel.call(refresh, {
                ...target,
                expectedVersion: done.version,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(send.reads).toHaveLength(5)
          expect(send.requests).toHaveLength(1)
          expect(model.received).toHaveLength(1)
          const [binding] = readExpertTaskBindings(path)
          expect(binding?.observation).toMatchObject({ state: 'submitted' })
          assert(binding?.readerThreadId)
          using db = new Database(path, { readonly: true })
          expect(
            db
              .query(
                'SELECT count(*) AS n FROM harness_turns WHERE thread_id=?',
              )
              .get(binding.readerThreadId),
          ).toEqual({ n: 5 })
          expect(await other.result(read, target)).toEqual(done)
        },
        allow,
      ),
    30000,
  )
  test(
    `${composition} 首次响应已抵达远端终态，后续读取不产生查询线程和网络调用`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, path, send } = fixture
          send.firstState('TASK_STATE_REJECTED')
          const { first, target } = await approved(fixture)
          expect(first.reply).toMatchObject({ kind: 'task', state: 'rejected' })
          expect(await panel.result(read, target)).toMatchObject({
            phase: 'initial',
            version: 0,
            latest: null,
          })
          expect(
            (await panel.call(refresh, { ...target, expectedVersion: 0 })).error
              .data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(
            readExpertTaskBindings(path)[0]?.readerThreadId,
          ).toBeUndefined()
          expect(send.reads).toHaveLength(0)
        },
        allow,
      ),
    30000,
  )
  test(
    `${composition} 独立回读工具账本，替换查询请求或正文时拒绝交付和继续派发`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, other, path, send } = fixture
          const { first, target, original } = await approved(fixture)
          const { version } = await panel.result(refresh, {
            ...target,
            expectedVersion: 0,
          })
          const state = await settled(panel, target)
          const [binding] = readExpertTaskBindings(path)
          assert(binding?.readerThreadId && state.latest && send.readKey)
          using db = new Database(path)
          const row = db
            .query<
              {
                turn_id: string
                client_request_id: string
                snapshot_json: string
              },
              [string, number]
            >(
              `SELECT t.turn_id, t.client_request_id, i.snapshot_json FROM harness_turns t
        JOIN harness_tool_invocations i USING (profile_id,thread_id,turn_id)
        WHERE t.thread_id=? AND t.accepted_seq=?`,
            )
            .get(binding.readerThreadId, version)
          assert(row)
          const snapshot = JSON.parse(row.snapshot_json)
          expect(snapshot.output.value).toEqual(state.latest)
          expect(snapshot.origin.source).toBe('tool-task')
          for (const value of [
            send.readKey,
            send.key,
            'remote-task',
            'remote-context',
            'fixture-tenant',
          ])
            expect(row.snapshot_json).not.toContain(value)
          const request = db.query(
            'UPDATE harness_turns SET client_request_id=? WHERE turn_id=?',
          )
          const result = db.query(
            'UPDATE harness_tool_invocations SET snapshot_json=? WHERE turn_id=?',
          )
          for (const change of ['request', 'text']) {
            try {
              if (change === 'request')
                request.run(crypto.randomUUID(), row.turn_id)
              else {
                snapshot.output.value.text = '伪造查询结果'
                result.run(JSON.stringify(snapshot), row.turn_id)
              }
              expect((await other.call(read, target)).error.data).toBeDefined()
              expect(
                (
                  await panel.call(refresh, {
                    ...target,
                    expectedVersion: version,
                  })
                ).error.data,
              ).toBeDefined()
              expect(await panel.result('expert/turn/read', original)).toEqual(
                first,
              )
            } finally {
              request.run(row.client_request_id, row.turn_id)
              result.run(row.snapshot_json, row.turn_id)
            }
          }
          expect(await other.result(read, target)).toEqual(state)
          expect(send.reads).toHaveLength(1)
        },
        allow,
      ),
    30000,
  )
  test(
    `${composition} 独立发送许可未开启读取，首次回执仍可用`,
    () =>
      withExpertTurn(composition, async (fixture) => {
        const { target, original, first } = await approved(fixture)
        const { panel, send } = fixture
        expect((await panel.call(read, target)).error.data).toMatchObject({
          code: 'CAPABILITY_UNSUPPORTED',
        })
        expect(
          (await panel.call(refresh, { ...target, expectedVersion: 0 })).error
            .data,
        ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
        expect(await panel.result('expert/turn/read', original)).toEqual(first)
        expect(send.reads).toHaveLength(0)
      }),
    30000,
  )
  test(
    `${composition} 只承认首次发布的本地句柄和原请求，拒绝未知回执及被替换的私有绑定`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { panel, send, path } = fixture
          const { target } = await approved(fixture)
          const message = await approved(fixture, 'message')
          const lost = await approved(fixture, 'lost')
          for (const change of [
            message.target,
            lost.target,
            { ...message.target, taskId: target.taskId },
            { threadId: crypto.randomUUID() },
            { turnId: crypto.randomUUID() },
            { clientRequestId: 'other' },
            { acceptedSeq: target.acceptedSeq + 1 },
            { expertRevision: crypto.randomUUID() },
            { expertId: 'other' },
            { taskId: crypto.randomUUID() },
            { textDigest: 'f'.repeat(64) },
          ]) {
            const bad = { ...target, ...change }
            expect((await panel.call(read, bad)).error.data).toBeDefined()
            expect(
              (await panel.call(refresh, { ...bad, expectedVersion: 0 })).error
                .data,
            ).toBeDefined()
          }
          const [binding] = readExpertTaskBindings(path)
          assert(binding?.observation?.type === 'task')
          using db = new Database(path)
          const update = db.query(
            'UPDATE harness_expert_tasks SET binding_json=? WHERE invocation_id=?',
          )
          for (const change of [
            { claimRevision: crypto.randomUUID() },
            {
              route: { ...binding.route, endpoint: 'https://other.test/tasks' },
            },
            { observation: { ...binding.observation, remoteTaskId: 'other' } },
            { observation: { ...binding.observation, contextId: 'other' } },
            { observation: { ...binding.observation, state: 'completed' } },
            { readerThreadId: crypto.randomUUID() },
          ]) {
            try {
              update.run(
                JSON.stringify({ ...binding, ...change }),
                binding.invocationId,
              )
              expect(
                (await panel.call(refresh, { ...target, expectedVersion: 0 }))
                  .error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
            } finally {
              update.run(JSON.stringify(binding), binding.invocationId)
            }
          }
          expect(send.reads).toHaveLength(0)
          expect(send.requests).toHaveLength(3)
          expect((await panel.result(read, target)).version).toBe(0)
        },
        allow,
      ),
    30000,
  )
  test(
    `${composition} 两页同时刷新只接纳一次，提交后断线由原执行完成，重挂只读`,
    () =>
      withExpertTurn(
        composition,
        async (fixture) => {
          const { other, panel, host, send, model } = fixture
          const { target } = await approved(fixture)
          const release = Promise.withResolvers<void>()
          send.hold(() => release.promise)
          try {
            const params = { ...target, expectedVersion: 0 }
            const race = await Promise.allSettled([
              other.result(refresh, params),
              panel.result(refresh, params),
            ])
            expect(race.filter((v) => v.status === 'fulfilled')).toHaveLength(1)
            await waitForValue(() => send.reads.length === 1 || undefined)
            const running = await panel.result(read, target)
            expect(running.phase).toBe('refreshing')
            expect(
              (
                await other.call(refresh, {
                  ...target,
                  expectedVersion: running.version,
                })
              ).error.data,
            ).toBeDefined()
            await (race[0]?.status === 'fulfilled' ? other : panel).close()
          } finally {
            release.resolve()
          }
          const again = await host.connect()
          const done = await settled(again, target)
          expect(done.latest?.state).toBe('working')
          expect(send.reads).toHaveLength(1)
          expect(send.requests).toHaveLength(1)
          expect(model.received.map((r) => r.tools)).toEqual([
            ['call_expert_agent'],
          ])
        },
        allow,
      ),
    30000,
  )
  for (const stage of ['等待查询凭据', '已发出 GetTask'] as const)
    test(`${composition} ${stage}时禁用再启用原专家，旧任务不能借用新版本`, async () => {
      const sent = stage === '已发出 GetTask'
      const release = Promise.withResolvers<void>()
      let resolving = false
      await withExpertTurn(
        composition,
        async (fixture) => {
          const { other, panel, host, send, selection, path } = fixture
          const { target } = await approved(fixture)
          const withheld = '旧专家的迟到结果'
          if (sent) {
            send.answer('TASK_STATE_COMPLETED', withheld)
            send.hold(() => release.promise)
          }
          try {
            await panel.result(refresh, { ...target, expectedVersion: 0 })
            await waitForValue(
              () => (sent ? send.reads.length === 1 : resolving) || undefined,
            )
            const settings = await other.result(
              'agent/expert/settings/read',
              {},
            )
            const grant = { expertId: selection.expertId, configRevision: 'v1' }
            const disabled = await other.result('agent/expert/enabled/set', {
              ...grant,
              enabled: false,
              expectedRevision: 0,
              afterDiscoveryId: settings.discoveryId,
            })
            await other.result('agent/expert/enabled/set', {
              ...grant,
              enabled: true,
              expectedRevision: 1,
              afterDiscoveryId: disabled.discoveryId,
            })
            await host.experts.drain()
          } finally {
            release.resolve()
          }
          const [binding] = readExpertTaskBindings(path)
          assert(binding?.readerThreadId)
          using db = new Database(path, { readonly: true })
          const { readerThreadId } = binding
          const turn = db.query<{ status: string }, [string]>(
            'SELECT status FROM harness_turns WHERE thread_id=?',
          )
          await waitForValue(
            () => turn.get(readerThreadId)?.status === 'failed' || undefined,
          )
          expect((await panel.call(read, target)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          expect(
            (await other.call(refresh, { ...target, expectedVersion: 0 })).error
              .data,
          ).toBeDefined()
          expect(send.reads).toHaveLength(Number(sent))
          const record = db
            .query<{ snapshot_json: string }, [string]>(
              'SELECT snapshot_json FROM harness_tool_invocations WHERE thread_id=?',
            )
            .get(readerThreadId)
          assert(record)
          const invocation = JSON.parse(record.snapshot_json)
          expect(invocation.dispatch).toBe(
            sent ? 'dispatched' : 'not-dispatched',
          )
          expect(invocation.output).toBeNull()
          expect(record.snapshot_json).not.toContain(withheld)
        },
        {
          ...allow,
          beforeReadCredential: async () => {
            if (sent) return
            resolving = true
            await release.promise
          },
        },
      )
    }, 30000)
}
