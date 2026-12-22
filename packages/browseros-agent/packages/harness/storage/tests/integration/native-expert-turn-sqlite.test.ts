import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { expertTextDigest } from '../../../core/src/runtime/expert-turn'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { startBrowserPresetProvider } from '../fixtures/deepseek-sse'
import {
  readExpertBinding,
  readExpertTaskBindings,
} from '../fixtures/expert-catalog'
import { expertSendFixture } from '../fixtures/expert-turn'
import { owner, profileBinding, start } from '../fixtures/native-expert-host'
import {
  type ExpertCase,
  newTask,
  until,
  withExpertTurn,
} from '../fixtures/native-expert-turn'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'
import { waitForValue } from '../fixtures/tool-task'

const read = 'expert/turn/read'
const admission = 'expert/turn/admission'
const respond = 'expert/turn/approval/respond'
const submit = 'expert/turn/start'
const stop = 'expert/turn/interrupt'
const text = '  保留这条原文\n包含 "引号" 和 🔔  '
function checkFirstReply(
  path: string,
  mode: 'message' | 'task' | 'reject' | 'lost',
  send: ExpertCase['send'],
  before: number,
  view: ExpertTurnView,
) {
  if (mode === 'reject') {
    expect(view.reply).toBeNull()
    expect(send.requests.length).toBe(before)
  } else {
    expect(send.requests.length).toBe(before + 1)
    expect(send.requests[before]?.params.message.parts).toEqual([{ text }])
    if (mode === 'lost') {
      expect(view.reply).toEqual({ kind: 'unconfirmed' })
      expect(view.status).not.toBe('completed')
    } else {
      expect(view.status).toBe('completed')
      expect(view.reply).toMatchObject({
        kind: mode,
        source: 'external-agent-data',
      })
      if (mode === 'task')
        expect(view.reply).toMatchObject({
          state: 'submitted',
          taskId: readExpertTaskBindings(path).at(-1)?.taskId,
        })
      expect(JSON.stringify(view.reply)).toContain('<b>原文</b>')
    }
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 仅授权发现或缺失模型时保留目录，不发布专家执行控制`,
    () =>
      withSqliteFile(async (path) => {
        for (const missing of ['model', 'grant']) {
          const send = missing === 'grant' ? undefined : expertSendFixture()
          await using endpoint = await startNativeExpertFixture(
            profileBinding,
            'preset',
            undefined,
            send,
          )
          const model = await startBrowserPresetProvider(path)
          using _server = model.server
          const host = start(
            path,
            composition,
            await endpoint.options(),
            missing === 'model' ? undefined : model.config,
          )
          try {
            await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
            const wire = await host.connect()
            await host.experts.drain()
            const directory = await wire.result('agent/list', {})
            expect(directory.expertTextTasks).toBeUndefined()
            const [entry] = directory.experts
            assert(entry)
            const { expertId, expertRevision } = entry
            for (const method of [
              'expert/turn/capability',
              'expert/turn/thread/create',
            ] as const)
              expect(
                (await wire.call(method, { expertId, expertRevision })).error
                  .data,
              ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
            expect(model.received).toHaveLength(0)
            expect(endpoint.nonDiscovery()).toBe(0)
            expect(readExpertTaskBindings(path)).toEqual([])
          } finally {
            await host.close()
          }
          expect(owner(path)).toBeNull()
        }
      }),
    30000,
  )
  test(
    `${composition} 原文达到上限，派发后断线和本地停止都不能把未确认的外部结果改成成功`,
    () =>
      withExpertTurn(
        composition,
        async ({ host, panel, other, selection, send, path }) => {
          // 同时触达 UTF-8 与 JSON 转义上限，验证原文连同审批凭据仍能通过原签名帧。
          const raw = `原文${'"'.repeat(2046)}${'x'.repeat(2044)}`
          expect(Buffer.byteLength(raw)).toBe(4096)
          expect(Buffer.byteLength(JSON.stringify(raw))).toBe(6144)
          const { target, request, receipt } = await newTask(
            panel,
            selection,
            raw,
          )
          const approval = await until(panel, target, (v) => !!v.pending)
          expect(approval.approvalText).toBe(raw)
          assert(approval.pending)
          const entered = Promise.withResolvers<void>(),
            release = Promise.withResolvers<void>()
          send.hold(() => {
            entered.resolve()
            return release.promise
          })
          try {
            const { approvalId, invocationId } = approval.pending
            const decision = await panel.result(respond, {
              ...target,
              approvalId,
              invocationId,
              decision: 'approve_once',
            })
            await panel.disconnect()
            await entered.promise
            const active = await other.result(read, target)
            expect(active.decision).toEqual(decision)
            expect(active.pending).toBeNull()
            expect(active.reply).toBeNull()
            expect(isTerminalTurnStatus(active.status)).toBe(false)
            const remounted = await host.connect()
            expect((await remounted.result(read, target)).decision).toEqual(
              decision,
            )
            await remounted.result(stop, target)
            const ended = await until(other, target, () => false)
            expect(ended.status).not.toBe('completed')
            expect(ended.reply).toEqual({ kind: 'unconfirmed' })
            expect(ended.decision).toEqual(decision)
            expect(await other.result(submit, request)).toEqual(receipt)
            expect(send.requests.map((r) => r.params.message.parts)).toEqual([
              [{ text: raw }],
            ])
            expect(send.recorded(path)).toBe(true)
          } finally {
            release.resolve()
          }
        },
      ),
    30000,
  )

  test(
    `${composition} 签名原请求、重连审批、首次发送与远端句柄独立结算`,
    () =>
      withExpertTurn(
        composition,
        async ({
          path,
          panel,
          other,
          selection,
          host,
          endpoint,
          send,
          model,
        }) => {
          expect(
            await panel.result('expert/turn/capability', selection),
          ).toEqual({ ...selection, available: true })
          expect(
            (
              await panel.result('expert/turn/capability', {
                ...selection,
                expertRevision: crypto.randomUUID(),
              })
            ).available,
          ).toBe(false)
          expect(
            (
              await panel.call('thread/create', {
                agentDefinitionId: 'native-expert-text',
              })
            ).error.data,
          ).toBeDefined()
          for (const mode of [
            'message',
            'task',
            'reject',
            'lost',
            'interrupt',
          ] as const) {
            const created = await panel.result(
              'expert/turn/thread/create',
              selection,
            )
            const { threadId } = created.thread
            expect(created.thread.agentDefinitionId).toBe('native-expert-text')
            const original = {
              ...selection,
              threadId,
              clientRequestId: crypto.randomUUID(),
              text,
            }
            const query = {
              ...selection,
              threadId,
              clientRequestId: original.clientRequestId,
              textDigest: expertTextDigest(text),
            }
            const before = send.requests.length
            expect(await panel.result(admission, query)).toEqual({
              receipt: null,
            })
            const [first, second] = await Promise.all([
              panel.result(submit, original),
              other.result(submit, original),
            ])
            expect(second).toEqual(first)
            const { turnId, acceptedSeq } = first
            const target = { ...query, turnId, acceptedSeq }
            expect(await panel.result(admission, query)).toEqual({
              receipt: first,
            })
            expect(readExpertBinding(path, turnId)?.entries).toEqual([
              selection,
            ])
            for (const change of [
              { expertRevision: crypto.randomUUID() },
              { expertId: 'other-expert' },
              { text: text.trim() },
            ]) {
              expect(
                (await panel.call(submit, { ...original, ...change })).error
                  .data,
              ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
              expect(
                (
                  await panel.call(admission, {
                    ...query,
                    ...(change.text
                      ? { textDigest: expertTextDigest(change.text) }
                      : change),
                  })
                ).error.data,
              ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
            }
            for (const change of [
              { turnId: crypto.randomUUID() },
              { acceptedSeq: acceptedSeq + 1 },
              { clientRequestId: 'foreign' },
            ]) {
              expect(
                (await panel.call(read, { ...target, ...change })).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
              expect(
                (await panel.call(stop, { ...target, ...change })).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
            }
            const pending = await until(panel, target, (view) => !!view.pending)
            expect(pending.pending?.toolName).toBe('call_expert_agent')
            assert(pending.pending)
            expect(pending.reply).toBeNull()
            expect(pending.approvalText).toBe(text)
            expect(endpoint.nonDiscovery()).toBe(before)
            const { approvalId, invocationId } = pending.pending
            const decision =
              mode === 'reject'
                ? ('reject' as const)
                : ('approve_once' as const)
            const originalDecision = {
              ...target,
              approvalId,
              invocationId,
              decision,
            }
            const generic = {
              threadId,
              turnId,
              approvalId,
              invocationId,
              decision,
            }
            expect(
              (await panel.call('approval/respond', generic)).error.data,
            ).toBeDefined()
            expect(
              (
                await panel.call(respond, {
                  ...originalDecision,
                  textDigest: expertTextDigest('换文'),
                })
              ).error.data,
            ).toBeDefined()
            if (mode === 'interrupt') {
              await panel.result(stop, target)
              const stopped = await until(other, target, () => false)
              expect(stopped.status).toBe('cancelled')
              expect(stopped.pending).toBeNull()
              expect(stopped.decision).toBeNull()
              expect(stopped.reply).toBeNull()
              expect(send.requests.length).toBe(before)
              continue
            }
            if (mode !== 'reject') send.mode(mode)
            await panel.disconnect()
            panel = await host.connect()
            expect((await panel.result(read, target)).pending).toEqual(
              pending.pending,
            )
            const ack = await panel.result(respond, originalDecision)
            expect(await other.result(respond, originalDecision)).toEqual(ack)
            expect(
              (
                await other.call(respond, {
                  ...originalDecision,
                  decision: decision === 'reject' ? 'approve_once' : 'reject',
                })
              ).error.data,
            ).toBeDefined()
            const view = await until(other, target, () => false)
            expect(view.decision).toEqual(ack)
            expect(view.pending).toBeNull()
            expect(view.approvalText).toBeNull()
            checkFirstReply(path, mode, send, before, view)
            expect(await other.result(submit, original)).toEqual(first)
            expect(
              (
                await other.call(submit, {
                  ...original,
                  clientRequestId: crypto.randomUUID(),
                })
              ).error.data,
            ).toBeDefined()
            expect(await panel.result(read, target)).toEqual(view)
            for (const secret of [
              send.key,
              endpoint.key,
              endpoint.cardUrl,
              'fixture-tenant',
              'remote-task',
              'remote-context',
              'remote-message',
              model.environment.HARNESS_NATIVE_BROWSER_API_KEY,
            ])
              expect(JSON.stringify(view)).not.toContain(secret)
          }
          expect(model.received.map((item) => item.tools)).toEqual(
            Array.from({ length: 5 }, () => ['call_expert_agent']),
          )
          expect(model.received.every((item) => item.committed)).toBe(true)
          expect(send.recorded(path)).toBe(true)
          expect(readExpertTaskBindings(path).length).toBe(3)
          expect(endpoint.nonDiscovery()).toBe(3)
          using db = new Database(path, { readonly: true })
          expect(
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ).toEqual({ n: 5 })
        },
      ),
    30000,
  )
  test(
    `${composition} 模型不得用成功文案、多条调用、改写文本或换专家替代原请求`,
    () =>
      withExpertTurn(
        composition,
        async ({ panel, other, selection, path, send, endpoint, model }) => {
          for (const proposal of [
            '未调用',
            '重复调用',
            '改写内容',
            '替换专家',
          ]) {
            const { target } = await newTask(panel, selection, proposal)
            const ended = await until(other, target, (view) => !!view.pending)
            expect(ended.status).toBe('failed')
            expect(ended.pending).toBeNull()
            expect(ended.approvalText).toBeNull()
            expect(ended.decision).toBeNull()
            expect(ended.reply).toBeNull()
          }
          expect(model.received).toHaveLength(4)
          expect(send.requests).toEqual([])
          expect(endpoint.nonDiscovery()).toBe(0)
          expect(readExpertTaskBindings(path)).toEqual([])
          using db = new Database(path, { readonly: true })
          expect(
            db.query('SELECT * FROM harness_tool_approvals').all(),
          ).toEqual([])
        },
        {
          change(call) {
            switch (call.text) {
              case '未调用':
                return []
              case '重复调用':
                return [call, call]
              case '改写内容':
                return [{ ...call, text: `${call.text} ` }]
              default:
                return [{ ...call, expertId: 'unselected' }]
            }
          },
        },
      ),
    30000,
  )

  test(`${composition} 批准后取任务凭据期间撤权再启用，旧任务不能借用新专家版本派发`, async () => {
    const release = Promise.withResolvers<void>()
    let resolving = false
    await withExpertTurn(
      composition,
      async ({ panel, other, host, selection, path, send, endpoint }) => {
        const { target, request, receipt, query } = await newTask(
          panel,
          selection,
        )
        const { pending } = await until(panel, target, (view) => !!view.pending)
        assert(pending)
        try {
          const decision = await panel.result(respond, {
            ...target,
            approvalId: pending.approvalId,
            invocationId: pending.invocationId,
            decision: 'approve_once',
          })
          await waitForValue(() => resolving || undefined)
          expect((await other.result(read, target)).decision).toEqual(decision)
          expect(readExpertTaskBindings(path)[0]?.observation).toBeNull()
          const settings = await other.result('agent/expert/settings/read', {})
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
          const [renewed] = (await other.result('agent/list', {})).experts
          assert(renewed)
          expect(renewed.expertId).toBe(selection.expertId)
          expect(renewed.expertRevision).not.toBe(selection.expertRevision)
          expect(
            (
              await other.result('expert/turn/capability', {
                expertId: renewed.expertId,
                expertRevision: renewed.expertRevision,
              })
            ).available,
          ).toBe(true)
        } finally {
          release.resolve()
        }
        using db = new Database(path, { readonly: true })
        const turn = db.query<{ status: string }, [string]>(
          'SELECT status FROM harness_turns WHERE turn_id=?',
        )
        await waitForValue(
          () => turn.get(target.turnId)?.status === 'failed' || undefined,
        )
        expect((await panel.call(read, target)).error.data).toMatchObject({
          code: 'STALE_RESOURCE',
        })
        expect(await panel.result(admission, query)).toEqual({ receipt })
        expect(await panel.result(submit, request)).toEqual(receipt)
        expect(readExpertTaskBindings(path)[0]?.observation).toBeNull()
        expect(send.requests).toEqual([])
        expect(endpoint.nonDiscovery()).toBe(0)
      },
      {
        beforeTaskCredential: () => {
          resolving = true
          return release.promise
        },
      },
    )
  }, 30000)

  test(
    `${composition} 只有派发版本、原文、路由和首次观察全部一致才交付原任务回执`,
    () =>
      withExpertTurn(
        composition,
        async ({ panel, other, selection, path, send }) => {
          send.mode('task')
          const { target } = await newTask(panel, selection)
          const { pending } = await until(
            panel,
            target,
            (view) => !!view.pending,
          )
          assert(pending)
          await panel.result(respond, {
            ...target,
            approvalId: pending.approvalId,
            invocationId: pending.invocationId,
            decision: 'approve_once',
          })
          const completed = await until(other, target, () => false)
          expect(completed.status).toBe('completed')
          expect(completed.reply?.kind).toBe('task')
          const [binding] = readExpertTaskBindings(path)
          assert(binding?.observation?.type === 'task')
          // 仅在该用例的临时数据库中替换一项持久事实，保留索引和当前版本。
          using db = new Database(path)
          const update = db.query(
            'UPDATE harness_expert_tasks SET binding_json=? WHERE invocation_id=?',
          )
          for (const change of [
            { claimRevision: crypto.randomUUID() },
            { managerResourceId: expertTextDigest('不同原文') },
            {
              route: {
                ...binding.route,
                endpoint: 'https://invalid.example/tasks',
              },
            },
            { observation: { ...binding.observation, state: 'completed' } },
          ]) {
            try {
              update.run(
                JSON.stringify({ ...binding, ...change }),
                pending.invocationId,
              )
              const result = await other.call(read, target)
              expect(result.error.data).toMatchObject({
                code: 'STALE_RESOURCE',
              })
              expect(JSON.stringify(result)).not.toContain('专家已收到')
            } finally {
              update.run(JSON.stringify(binding), pending.invocationId)
            }
          }
          expect(await panel.result(read, target)).toEqual(completed)
          expect(send.requests.length).toBe(1)
        },
      ),
    30000,
  )

  test(
    `${composition} 审批中禁用专家拒绝新答复，保留接纳核对和停止原本地执行的权利`,
    () =>
      withExpertTurn(
        composition,
        async ({ panel, other, selection, path, send, endpoint, model }) => {
          const { request, receipt, query, target } = await newTask(
            panel,
            selection,
          )
          const { pending } = await until(
            panel,
            target,
            (view) => !!view.pending,
          )
          assert(pending)
          const settings = await other.result('agent/expert/settings/read', {})
          await other.result('agent/expert/enabled/set', {
            expertId: selection.expertId,
            configRevision: 'v1',
            expectedRevision: 0,
            afterDiscoveryId: settings.discoveryId,
            enabled: false,
          })
          expect((await other.result('agent/list', {})).experts).toEqual([])
          expect(
            (await panel.result('expert/turn/capability', selection)).available,
          ).toBe(false)
          expect(
            (await panel.call('expert/turn/thread/create', selection)).error
              .data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(await other.result(submit, request)).toEqual(receipt)
          expect(await panel.result(admission, query)).toEqual({ receipt })
          expect((await panel.call(read, target)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          expect(
            (
              await panel.call(respond, {
                ...target,
                approvalId: pending.approvalId,
                invocationId: pending.invocationId,
                decision: 'approve_once',
              })
            ).error.data,
          ).toBeDefined()
          const stopped = await panel.result(stop, target)
          expect(stopped.turnId).toBe(receipt.turnId)
          using db = new Database(path, { readonly: true })
          const terminal = db.query<{ status: string }, [string]>(
            'SELECT status FROM harness_turns WHERE turn_id=?',
          )
          await waitForValue(
            () =>
              terminal.get(receipt.turnId)?.status === 'cancelled' || undefined,
          )
          expect(
            db
              .query(
                'SELECT decision_json, consumption_id FROM harness_tool_approvals',
              )
              .all(),
          ).toEqual([{ decision_json: null, consumption_id: null }])
          expect(model.received).toHaveLength(1)
          expect(send.requests).toEqual([])
          expect(endpoint.nonDiscovery()).toBe(0)
          expect(readExpertTaskBindings(path)).toEqual([])
        },
      ),
    30000,
  )
}
