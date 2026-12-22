import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  CHAT_TURN_AGENT,
  type ChatTurnStartParams,
} from '@browseros/harness-protocol/app/chat-turn'
import {
  isTerminalTurnStatus,
  type TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { turnTextDigest } from '../../../core/src/runtime/text-digest'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  readDeepSeekAttempts,
  startBrowserPresetProvider,
} from '../fixtures/deepseek-sse'
import { chatAnswer, startChatProvider } from '../fixtures/native-chat-provider'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import type { connectWire } from '../fixtures/wire-client'

type Wire = ReturnType<typeof connectWire>
const create = 'chat/turn/thread/create'
const submit = 'chat/turn/start'
const check = 'chat/turn/admission'
const text = '  !echo hello\n@active /stop "普通文本" 🔔   '
function identity({ text, ...request }: ChatTurnStartParams) {
  return { ...request, textDigest: turnTextDigest(text) }
}
async function untilSettled(
  wire: Wire,
  { threadId, turnId, acceptedSeq }: TurnStartResult,
) {
  const deadline = AbortSignal.timeout(12_000)
  for (;;) {
    const turn = await wire.result('thread/turn/read', {
      threadId,
      turnId,
      throughSeq: acceptedSeq,
    })
    if (isTerminalTurnStatus(turn.status)) return turn
    deadline.throwIfAborted()
    await Bun.sleep(15)
  }
}
function counts(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query(`SELECT (SELECT COUNT(*) FROM harness_turns) AS turns,
    (SELECT COUNT(*) FROM harness_admissions) AS admissions,
    (SELECT COUNT(*) FROM harness_model_attempts) AS attempts`)
    .get()
}
async function verifyReplay(
  wire: Wire,
  request: ChatTurnStartParams,
  receipt: TurnStartResult,
) {
  expect(await wire.result(submit, request)).toEqual(receipt)
  expect(await wire.result(check, identity(request))).toEqual({ receipt })
  for (const change of [
    { text: request.text.trim() },
    { expectedThroughSeq: request.expectedThroughSeq + 1 },
  ]) {
    const conflict = { ...request, ...change }
    expect((await wire.call(submit, conflict)).error.data).toMatchObject({
      code: 'REQUEST_ID_CONFLICT',
    })
    expect(
      (await wire.call(check, identity(conflict))).error.data,
    ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
  }
  expect(
    await wire.result(check, {
      ...identity(request),
      clientRequestId: crypto.randomUUID(),
    }),
  ).toEqual({ receipt: null })
}
test('混合装配不能把同一个路由对象、Provider 或凭据引用分配给两种用途', () =>
  withSqliteFile(async (path) => {
    using provider = await startChatProvider(path, profileBinding)
    const browser = await startBrowserPresetProvider(path)
    using _browser = browser.server
    const { model } = provider.config
    for (const alias of [
      model,
      { ...browser.config, provider: model.provider },
      { ...browser.config, credentialRef: model.credentialRef },
    ]) {
      expect(() =>
        prepare(path, undefined, undefined, provider.config, alias),
      ).toThrow('Native Chat 需要独立的模型与凭据引用')
    }
    expect(provider.received).toHaveLength(0)
    expect(browser.received).toHaveLength(0)
  }))

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 已启用普通文本的真实连接拒绝串用工作区和异 Profile 的空根会话`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const origin = startProduct(
          composition,
          prepare(path, undefined, undefined, provider.config),
        )
        async function rejected(wire: Wire, threadId: string) {
          const attempt = {
            threadId,
            text,
            clientRequestId: crypto.randomUUID(),
            expectedThroughSeq: 1,
          }
          expect((await wire.call(submit, attempt)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
          expect(
            (await wire.call(check, identity(attempt))).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
        }
        let selected: string
        try {
          await origin.request(HOST_IPC_HANDSHAKE_METHOD, origin.handshake)
          const wire = await origin.connect()
          const workspace = await wire.result(
            'workspace/read/thread/create',
            undefined,
          )
          await rejected(wire, workspace.thread.threadId)
          selected = (await wire.result(create, {})).thread.threadId
        } finally {
          await origin.close()
        }
        const foreign = { ...profileBinding, profileId: 'unrelated-profile' }
        const other = startProduct(
          composition,
          prepare(
            path,
            undefined,
            undefined,
            { ...provider.config, profileBinding: foreign },
            undefined,
            foreign,
          ),
        )
        try {
          await other.request(HOST_IPC_HANDSHAKE_METHOD, other.handshake)
          const wire = await other.connect()
          expect((await wire.result(create, {})).thread.profileId).toBe(
            foreign.profileId,
          )
          await rejected(wire, selected)
          expect(
            (await wire.call('thread/read', { threadId: selected })).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
        } finally {
          await other.close()
        }
        expect(owner(path)).toBeNull()
        expect(provider.received).toHaveLength(0)
        expect(counts(path)).toEqual({ turns: 0, admissions: 0, attempts: 0 })
      }),
    20_000,
  )
  test(
    `${composition} 两个不同请求基于同一水位竞发只有一轮接纳，关闭执行授权后仍可独立读历史`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const host = startProduct(
          composition,
          prepare(path, undefined, undefined, provider.config),
        )
        let original: ChatTurnStartParams | undefined
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const first = await host.connect()
          const second = await host.connect()
          const {
            thread: { threadId },
            throughSeq,
          } = await first.result(create, {})
          const requests = ['甲', '乙'].map((value) => ({
            threadId,
            clientRequestId: crypto.randomUUID(),
            text: value,
            expectedThroughSeq: throughSeq,
          }))
          const results = await Promise.allSettled(
            requests.map((request, index) =>
              (index === 0 ? first : second).result(submit, request),
            ),
          )
          expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(
            1,
          )
          const index = results.findIndex((r) => r.status === 'fulfilled')
          const winner = results[index]
          const loser = results[1 - index]
          assert(winner?.status === 'fulfilled' && loser?.status === 'rejected')
          expect(loser.reason.data).toMatchObject({ code: 'STALE_RESOURCE' })
          original = requests[index]
          assert(original)
          const denied = requests[1 - index]
          assert(denied)
          expect((await untilSettled(first, winner.value)).status).toBe(
            'completed',
          )
          expect(await second.result(check, identity(original))).toEqual({
            receipt: winner.value,
          })
          expect(await first.result(check, identity(denied))).toEqual({
            receipt: null,
          })
          expect((await second.call(submit, denied)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        assert(original)
        const disabled = startProduct(composition, prepare(path, undefined))
        try {
          await disabled.request(HOST_IPC_HANDSHAKE_METHOD, disabled.handshake)
          const wire = await disabled.connect()
          const { threadId } = original
          const current = await wire.result('thread/read', { threadId })
          const page = await wire.result('history/read', {
            threadId,
            throughSeq: current.throughSeq,
          })
          expect(JSON.stringify(page.items)).toContain(original.text)
          expect(
            (await wire.call(check, identity(original))).error.data,
          ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
          expect(
            (
              await wire.call(submit, {
                ...original,
                expectedThroughSeq: current.throughSeq,
                clientRequestId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' })
        } finally {
          await disabled.close()
        }
        expect(owner(path)).toBeNull()
        expect(provider.received).toHaveLength(1)
        expect(counts(path)).toEqual({ turns: 1, admissions: 1, attempts: 1 })
      }),
    20_000,
  )
  test(
    `${composition} 原生两面板并发幂等、只读回执、续写水位、模型上下文与工具隔离`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const prepared = prepare(path, undefined, undefined, provider.config)
        const host = startProduct(composition, prepared)
        const gate = Promise.withResolvers<void>()
        provider.hold(gate.promise)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const first = await host.connect()
          const second = await host.connect()
          const snapshot = await first.result(create, {})
          const { threadId } = snapshot.thread
          expect(snapshot.thread.agentDefinitionId).toBe(CHAT_TURN_AGENT)
          expect(counts(path)).toEqual({ turns: 0, admissions: 0, attempts: 0 })
          const request = {
            threadId,
            clientRequestId: crypto.randomUUID(),
            text,
            expectedThroughSeq: snapshot.throughSeq,
          }
          expect(
            (
              await first.call('thread/create', {
                agentDefinitionId: CHAT_TURN_AGENT,
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(
            (
              await first.call('turn/start', {
                threadId,
                clientRequestId: request.clientRequestId,
                input: [{ type: 'text', text }],
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(await first.result(check, identity(request))).toEqual({
            receipt: null,
          })
          const [receipt, concurrent] = await Promise.all([
            first.result(submit, request),
            second.result(submit, request),
          ])
          expect(concurrent).toEqual(receipt)
          expect(receipt.acceptedSeq).toBe(2)
          await first.disconnect()
          const returned = await host.connect()
          await verifyReplay(returned, request, receipt)
          const busy = await second.result('thread/read', { threadId })
          expect(busy.activeTurnId).toBe(receipt.turnId)
          expect(
            (
              await second.call(submit, {
                ...request,
                expectedThroughSeq: busy.throughSeq,
                clientRequestId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: 'TURN_ALREADY_ACTIVE' })
          gate.resolve()
          const settled = await untilSettled(second, receipt)
          expect(settled.status).toBe('completed')
          expect(provider.received).toHaveLength(1)
          expect(
            (
              await returned.call(submit, {
                ...request,
                clientRequestId: crypto.randomUUID(),
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          const next = {
            threadId,
            clientRequestId: crypto.randomUUID(),
            text: '请继续回答。',
            expectedThroughSeq: settled.throughSeq,
          }
          const secondReceipt = await returned.result(submit, next)
          const end = await untilSettled(returned, secondReceipt)
          expect(end.status).toBe('completed')
          const page = await second.result('history/read', {
            threadId,
            throughSeq: end.throughSeq,
          })
          expect(page.items.map((entry) => entry.payload)).toEqual([
            { type: 'user_message', content: [{ type: 'text', text }] },
            expect.objectContaining({
              type: 'assistant_message',
              text: chatAnswer(1),
            }),
            {
              type: 'user_message',
              content: [{ type: 'text', text: next.text }],
            },
            expect.objectContaining({
              type: 'assistant_message',
              text: chatAnswer(2),
            }),
          ])
          expect(
            (
              await second.result('history/read', {
                threadId,
                throughSeq: settled.throughSeq,
              })
            ).items,
          ).toHaveLength(2)
          await verifyReplay(second, request, receipt)
          expect(provider.received).toHaveLength(2)
          expect(
            provider.received[1]?.messages
              .filter((message) => message.role !== 'system')
              .map((m) => m.content),
          ).toEqual([text, chatAnswer(1), next.text])
          expect(
            provider.received.every((r) => (r.tools?.length ?? 0) === 0),
          ).toBe(true)
          expect(provider.rejected).toBe(0)
          expect(counts(path)).toEqual({ turns: 2, admissions: 2, attempts: 2 })
          expect(
            readDeepSeekAttempts(path).every((a) => a.settlement !== null),
          ).toBe(true)
        } finally {
          gate.resolve()
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    30_000,
  )
  test(
    `${composition} 两轮上限原文和摘要不裁剪，固定历史跨帧完整重组`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const host = startProduct(
          composition,
          prepare(path, undefined, undefined, provider.config),
        )
        const inputs = [
          `  ${'🔔'.repeat(1023)}  `,
          '"'.repeat(2046) + 'a'.repeat(2050),
        ]
        expect(Buffer.byteLength(JSON.stringify(inputs[1]))).toBe(6144)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const sender = await host.connect()
          const reader = await host.connect()
          const snapshot = await sender.result(create, {})
          const { threadId } = snapshot.thread
          let throughSeq = snapshot.throughSeq
          for (const value of inputs) {
            expect(Buffer.byteLength(value)).toBe(4096)
            const request = {
              threadId,
              expectedThroughSeq: throughSeq,
              clientRequestId: crypto.randomUUID(),
              text: value,
            }
            const receipt = await sender.result(submit, request)
            const result = await untilSettled(reader, receipt)
            expect(result.status).toBe('completed')
            throughSeq = result.throughSeq
            expect(await reader.result(check, identity(request))).toEqual({
              receipt,
            })
          }
          const page = await reader.result('history/read', {
            threadId,
            throughSeq,
          })
          expect(Buffer.byteLength(JSON.stringify(page))).toBeGreaterThan(8192)
          expect(
            page.items.flatMap(({ payload }) =>
              payload.type === 'user_message' ? payload.content : [],
            ),
          ).toEqual(inputs.map((value) => ({ type: 'text', text: value })))
          expect(provider.received).toHaveLength(2)
          expect(counts(path)).toEqual({ turns: 2, admissions: 2, attempts: 2 })
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    30_000,
  )
  test(
    `${composition} 未授权、其他 Profile、其他主体及仅启用 Browser 时不允许普通对话`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const browser = await startBrowserPresetProvider(path)
        using _browser = browser.server
        for (const chat of [
          undefined,
          {
            ...provider.config,
            profileBinding: { ...profileBinding, profileId: 'other' },
          },
          {
            ...provider.config,
            profileBinding: { ...profileBinding, subjectId: 'other' },
          },
        ]) {
          const host = startProduct(
            composition,
            prepare(path, undefined, undefined, chat, browser.config),
          )
          try {
            await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
            const wire = await host.connect()
            expect((await wire.call(create, {})).error.data).toMatchObject({
              code: 'CAPABILITY_UNSUPPORTED',
            })
          } finally {
            await host.close()
          }
          expect(owner(path)).toBeNull()
        }
        expect(counts(path)).toEqual({ turns: 0, admissions: 0, attempts: 0 })
        expect(provider.received).toHaveLength(0)
      }),
    20_000,
  )
  test(
    `${composition} 混合模型路由不串用，旧 Host 接纳不可重放，跨主体历史拒绝续写，模型不能调用委派`,
    () =>
      withSqliteFile(async (path) => {
        const browser = await startBrowserPresetProvider(path)
        using _browser = browser.server
        using provider = await startChatProvider(path, profileBinding)
        const host = startProduct(
          composition,
          prepare(path, undefined, undefined, provider.config, browser.config),
        )
        let original: ChatTurnStartParams | undefined
        let latest = 0
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const wire = await host.connect()
          const {
            thread: { threadId },
          } = await wire.result(create, {})
          original = {
            threadId,
            clientRequestId: crypto.randomUUID(),
            text,
            expectedThroughSeq: 1,
          }
          const receipt = await wire.result(submit, original)
          const end = await untilSettled(wire, receipt)
          expect(end.status).toBe('completed')
          latest = end.throughSeq
          expect(browser.received).toHaveLength(0)
          expect(provider.received).toHaveLength(1)
        } finally {
          await host.close()
        }
        assert(original)
        for (const binding of [
          { ...profileBinding, subjectId: 'other' },
          profileBinding,
        ]) {
          const next = startProduct(
            composition,
            prepare(
              path,
              undefined,
              undefined,
              { ...provider.config, profileBinding: binding },
              browser.config,
              binding,
            ),
          )
          try {
            await next.request(HOST_IPC_HANDSHAKE_METHOD, next.handshake)
            const panel = await next.connect()
            expect(
              (await panel.call(check, identity(original))).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            expect(
              (await panel.call(submit, original)).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            const updated = {
              ...original,
              clientRequestId: crypto.randomUUID(),
              expectedThroughSeq: latest,
            }
            if (binding.subjectId !== profileBinding.subjectId) {
              expect(
                (await panel.call(submit, updated)).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
              expect(counts(path)).toEqual({
                turns: 1,
                admissions: 1,
                attempts: 1,
              })
            } else {
              provider.proposeTool()
              const receipt = await panel.result(submit, updated)
              expect((await untilSettled(panel, receipt)).status).toBe('failed')
              expect(counts(path)).toEqual({
                turns: 2,
                admissions: 2,
                attempts: 2,
              })
              expect(provider.received[1]?.tools ?? []).toEqual([])
              expect(provider.rejected).toBe(0)
            }
          } finally {
            await next.close()
          }
          expect(owner(path)).toBeNull()
        }
        expect(browser.received).toHaveLength(0)
      }),
    30_000,
  )
}

/** 通过原请求查证，不读取当前目录猜测已经执行的模型。 */
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 混合目录隔离、两条受信路由、同键冲突、保留与撤权、持久配置核对`,
    () =>
      withSqliteFile(async (path) => {
        using main = await startChatProvider(path, profileBinding)
        using backup = await startChatProvider(path, profileBinding, true)
        const browser = await startBrowserPresetProvider(path)
        using _server = browser.server
        const prepared = prepare(
          path,
          undefined,
          undefined,
          { ...main.config, alternate: backup.config.model },
          browser.config,
        )
        const { presets } = prepared.product.bootstrap
        assert(presets)
        const host = startProduct(composition, prepared)
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const one = await host.connect(),
            two = await host.connect()
          const models = await one.result('model/list', {})
          const directory = await two.result('preset/list', {})
          const encoded = JSON.stringify({ models, directory })
          for (const secret of [
            'localhost',
            '127.0.0.1',
            'fixture-key',
            'native-deepseek',
            'orchestrator',
            'instructions',
            'credential',
          ])
            expect(encoded).not.toContain(secret)
          expect(models.models.map((m) => m.providerId).sort()).toEqual([
            'native-chat-alternate',
            'native-chat-deepseek',
          ])
          const [a, b] = directory.presets
          assert(a?.isDefault && b && !b.isDefault)
          expect(directory.presets).toHaveLength(2)
          expect(counts(path)).toEqual({ turns: 0, admissions: 0, attempts: 0 })
          const {
            thread: { threadId },
          } = await one.result(create, {})
          const first = {
            threadId,
            expectedThroughSeq: 1,
            clientRequestId: crypto.randomUUID(),
            text,
            selection: a.selection,
          }
          for (const selection of [
            { ...a.selection, model: b.selection.model },
            { ...a.selection, revision: 'expired' },
            { ...a.selection, agentRevision: 'invalid' },
          ]) {
            expect(
              (await two.call(submit, { ...first, selection })).error.data,
            ).toMatchObject({ code: 'PERMISSION_DENIED' })
          }
          const receipt = await one.result(submit, first)
          const confirmed = await untilSettled(two, receipt)
          expect(confirmed.status).toBe('completed')
          const { selection: _choice, ...implicit } = first
          for (const changed of [
            implicit,
            { ...first, selection: b.selection },
          ]) {
            for (const result of [
              await two.call(submit, changed),
              await two.call(check, identity(changed)),
            ])
              expect(result.error.data).toMatchObject({
                code: 'REQUEST_ID_CONFLICT',
              })
          }
          const next = {
            ...first,
            selection: b.selection,
            text: '第二个配置',
            clientRequestId: crypto.randomUUID(),
            expectedThroughSeq: confirmed.throughSeq,
          }
          const second = await two.result(submit, next)
          expect((await untilSettled(one, second)).status).toBe('completed')
          expect(
            backup.received[0]?.messages
              .filter((m) => m.role === 'user')
              .map((m) => m.content),
          ).toEqual([text, next.text])
          expect(main.received).toHaveLength(1)
          expect(backup.received).toHaveLength(1)
          expect(browser.received).toHaveLength(0)
          expect(main.rejected + backup.rejected).toBe(0)
          const pid = profileBinding.profileId
          const old = presets.exact(pid, b.selection)
          const mainDefinition = presets.select(pid, CHAT_TURN_AGENT)
          assert(old && mainDefinition)
          const base = JSON.parse(JSON.stringify(mainDefinition.definition))
          const replacement = {
            ...JSON.parse(JSON.stringify(old.definition)),
            revision: '2',
          }
          const publication = {
            revision: 2,
            defaultRootAgentId: CHAT_TURN_AGENT,
            agents: [base],
            alternatives: [replacement],
          }
          presets.publish(pid, {
            ...publication,
            retained: [
              {
                presetId: b.selection.presetId,
                revision: b.selection.revision,
              },
            ],
          })
          expect(old.lifetime.aborted).toBe(false)
          const stale = {
            ...next,
            expectedThroughSeq: (await two.result('thread/read', { threadId }))
              .throughSeq,
            clientRequestId: crypto.randomUUID(),
          }
          expect((await one.call(submit, stale)).error.data).toMatchObject({
            code: 'PERMISSION_DENIED',
          })
          const current = await one.result('preset/list', {})
          assert(current.presets[1])
          expect(current.presets[1].selection.revision).toBe('2')
          presets.publish(pid, {
            ...publication,
            revision: 3,
            alternatives: [],
          })
          expect(old.lifetime.aborted).toBe(true)
          expect((await one.result('model/list', {})).models).toHaveLength(1)
          expect(
            (
              await one.call(submit, {
                ...stale,
                selection: current.presets[1].selection,
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          await two.disconnect()
          const back = await host.connect()
          for (const [request, accepted] of [
            [first, receipt],
            [next, second],
          ] as const) {
            expect(await back.result(submit, request)).toEqual(accepted)
            expect(
              await back.result(check, {
                ...identity(request),
                includeConfiguration: true,
              }),
            ).toEqual({ receipt: accepted, configuration: request.selection })
            using db = new Database(path, { readonly: true })
            const row = db
              .query<{ body: string }, [string]>(
                'SELECT admission_json body FROM harness_admissions WHERE client_request_id=?',
              )
              .get(request.clientRequestId)
            assert(row)
            expect(row.body).not.toContain('fixture-key')
            const { configuration } = JSON.parse(row.body)
            expect(configuration.preset).toEqual({
              presetId: request.selection.presetId,
              revision: request.selection.revision,
            })
            expect(configuration.driver.model).toEqual(request.selection.model)
          }
          expect(counts(path)).toEqual({ turns: 2, admissions: 2, attempts: 2 })
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    45000,
  )
}
