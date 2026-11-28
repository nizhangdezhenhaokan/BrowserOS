/** 同一脚本比对真实 SQLite 业务事实，只有本地 sink 的状态随场景改变。 */
import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import type {
  DiagnosticRecord,
  MetricSample,
} from '@browseros/harness-core-api/ports/observability'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { normalizeTranscript } from '../../../boot/tests/fixtures/normalize-transcript'
import { toolPlugin } from '../../../boot/tests/fixtures/tool-plugin'
import { toolBoundaryRejection } from '../../../core/src/tools/tool-dispatch'
import type { ObservabilityOptions } from '../../../observability/src/controller'
import {
  caller,
  requireSuccess,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

type Composition = 'static' | 'cordis'
type Mode = 'healthy' | 'disabled' | 'throws' | 'full'
const host = 'diagnostics-test'
const who = caller(host)
const secrets = {
  prompt: 'FAKE-PROMPT-CREDENTIAL',
  argument: 'FAKE-TOOL-CREDENTIAL',
  error: 'FAKE-ERROR-CREDENTIAL',
  output: 'FAKE-RESULT-CREDENTIAL',
}
const deadline = () => ({
  signal: new AbortController().signal,
  deadlineAt: Date.now() + 3000,
})

function compose(
  mode: Composition,
  fixture: ReturnType<typeof loopFixture>,
  observability: ObservabilityOptions,
) {
  const options = { ...fixture.options, observability }
  return mode === 'static'
    ? createCoreBootstrap(options)
    : createPluginBootstrap(options, toolPlugin(fixture))
}
async function waitForTurn(
  boot: CoreBootstrap,
  target: { threadId: string; turnId: string },
  status: 'completed' | 'cancelled',
) {
  const until = AbortSignal.timeout(3000)
  for (;;) {
    until.throwIfAborted()
    const snapshot = requireSuccess(await boot.facade.readTurn(who, target))
    if (snapshot.turn.status === status) return snapshot
    if (
      snapshot.turn.status === 'failed' ||
      snapshot.turn.status === 'interrupted'
    )
      throw new Error(JSON.stringify(snapshot))
    await Bun.sleep(2)
  }
}

type ModelRow = {
  model_request_id: string
  attempt: number
  input: number
  output: number
}
type ToolRow = {
  invocation_id: string
  request: string
  status: string
  error: string | null
}

// 对照同一次执行的实际事件和私有账本，动态分配的 ID 必须逐条匹配。
function verifyExport(
  outputs: (DiagnosticRecord | MetricSample)[],
  target: { threadId: string; turnId: string },
  principal: ReturnType<typeof loopFixture>['own'],
  events: HarnessLifecycleEvent[],
  models: ModelRow[],
  tools: ToolRow[],
) {
  const diagnostics = outputs.filter(
    (r): r is DiagnosticRecord => 'operation' in r,
  )
  const metrics = outputs.filter((r): r is MetricSample => 'name' in r)
  for (const marker of [...Object.values(secrets), '内部推理'])
    expect(JSON.stringify(outputs)).not.toContain(marker)
  const facts = diagnostics.filter((d) => d.context.scope === 'turn')
  expect(facts.map((d) => d.operation)).toEqual([
    'turn/admit',
    'turn/execute',
    'turn/commit',
  ])
  for (const d of facts) {
    expect(d.context).toMatchObject({
      execution: target,
      principal,
    })
    const event = events.find((e) => e.seq === d.event?.seq)
    expect(event).toMatchObject({ ...d.event, turnId: target.turnId })
  }
  const attempts = diagnostics.filter((d) => d.context.scope === 'model')
  expect(attempts).toHaveLength(models.length * 2)
  for (const m of models) {
    const pair = attempts.filter(
      (d) =>
        d.context.scope === 'model' &&
        d.context.call.modelRequestId === m.model_request_id,
    )
    expect(pair.map((d) => d.message)).toEqual(['requested', 'completed'])
    for (const d of pair)
      expect(d.context).toMatchObject({
        execution: target,
        call: { attempt: m.attempt },
      })
  }
  expect(metrics).toEqual(
    models.flatMap((m) =>
      (['input', 'output'] as const).map((direction) => ({
        name: 'model.tokens',
        kind: 'counter',
        unit: 'tokens',
        labels: { direction },
        value: m[direction],
      })),
    ),
  )
  for (const tool of tools) {
    const pair = diagnostics.filter(
      (d) =>
        d.context.scope === 'tool' &&
        d.context.invocationId === tool.invocation_id,
    )
    expect(pair.map((d) => d.operation)).toEqual([
      'tool/dispatch',
      'tool/commit',
    ])
    expect(pair[1]?.message).toBe(tool.status)
    for (const d of pair)
      expect(d.context).toMatchObject({
        origin: {
          source: 'model',
          turn: target,
          call: { modelRequestId: tool.request, attempt: 1 },
        },
      })
  }
}

async function run(composition: Composition, mode: Mode) {
  let transcript: unknown
  await withSqliteFile(async (path) => {
    const model = modelFixture({
      argumentsText: (step) => JSON.stringify(`${secrets.argument}-${step}`),
    })
    const calls: string[] = []
    const fixture = loopFixture(
      path,
      model,
      false,
      undefined,
      host,
      composition === 'static' ? 'static' : 'plugin',
      {
        inputSchema: { type: 'string' },
        async execute(intent) {
          calls.push(String(intent.arguments))
          if (calls.length === 2)
            throw toolBoundaryRejection(intent, {
              status: 'failed',
              dispatch: 'dispatched',
              output: null,
              error: { code: 'test-tool-failure', message: secrets.error },
            })
          return {
            value: 1,
            modelContent: [{ type: 'text', text: secrets.output }],
            artifactIds: [],
            delegation: null,
            effects: { coverage: 'complete', resources: [] },
          }
        },
      },
    )
    const outputs: (DiagnosticRecord | MetricSample)[] = []
    const gate = Promise.withResolvers<void>()
    let closes = 0
    const boot = await compose(
      composition,
      fixture,
      mode === 'disabled'
        ? {}
        : {
            maxRecords: mode === 'full' ? 1 : 256,
            sink: {
              write(row) {
                if (mode === 'throws') throw new Error('本地写入失败')
                outputs.push(row)
                if (mode === 'full') return gate.promise
              },
              shutdown() {
                closes++
              },
            },
          },
    )
    const db = new Database(path, { readonly: true })
    try {
      await boot.start()
      const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
      const params = {
        threadId: thread.threadId,
        clientRequestId: 'diagnostic-turn',
        input: [{ type: 'text' as const, text: secrets.prompt }],
      }
      const receipt = requireSuccess(await boot.facade.startTurn(who, params))
      const target = { threadId: thread.threadId, turnId: receipt.turnId }
      // 满队列的首条 write 挂起到 Turn 已完成，证明执行业务没有等待 sink。
      const turn = await waitForTurn(boot, target, 'completed')
      expect(requireSuccess(await boot.facade.startTurn(who, params))).toEqual(
        receipt,
      )
      const history = requireSuccess(
        await boot.facade.readHistory(who, {
          threadId: target.threadId,
          limit: 32,
        }),
      )
      const events: HarnessLifecycleEvent[] = db
        .query<{ event_json: string }, []>(
          'SELECT event_json FROM harness_events ORDER BY seq',
        )
        .all()
        .map((row) => JSON.parse(row.event_json))
      const models = db
        .query<ModelRow, []>(`SELECT model_request_id, attempt,
        json_extract(settlement_json, '$.result.usage.inputTokens') AS input,
        json_extract(settlement_json, '$.result.usage.outputTokens') AS output FROM harness_model_attempts ORDER BY rowid`)
        .all()
      const tools = db
        .query<ToolRow, []>(`SELECT invocation_id,
        json_extract(snapshot_json, '$.origin.call.modelRequestId') AS request,
        json_extract(snapshot_json, '$.status') AS status,
        json_extract(snapshot_json, '$.error.message') AS error FROM harness_tool_invocations ORDER BY rowid`)
        .all()
      expect(models.map((m) => [m.input, m.output])).toEqual([
        [30, 10],
        [30, 10],
        [30, 10],
      ])
      expect(models.map((m) => m.model_request_id)).toEqual(
        model.requests.map((r) => r.call.modelRequestId),
      )
      expect(calls).toEqual([`${secrets.argument}-1`, `${secrets.argument}-2`])
      expect(tools.map((t) => [t.status, t.error])).toEqual([
        ['succeeded', null],
        ['failed', secrets.error],
      ])
      transcript = normalizeTranscript({
        turn,
        history,
        events,
        models,
        tools,
        calls,
      })
      gate.resolve()
      const stopped = await boot.shutdown(deadline())
      expect(stopped).toMatchObject({
        status: 'stopped',
        diagnostics: { status: 'drained' },
      })
      if (mode === 'healthy') {
        expect(boot.readStats().droppedRecords).toBe(0)
        verifyExport(outputs, target, fixture.own, events, models, tools)
      } else {
        expect(outputs).toHaveLength(mode === 'full' ? 1 : 0)
        // 3 个 Turn 事实、6 个模型状态、6 个用量样本和 4 个工具状态。
        expect(boot.readStats().droppedRecords).toBe(19 - outputs.length)
      }
    } finally {
      gate.resolve()
      await boot.shutdown(deadline())
      db.close()
    }
    expect(closes).toBe(mode === 'disabled' ? 0 : 1)
  })
  return transcript
}

describe.each(['static', 'cordis'] as const)(
  '%s 装配诊断隔离',
  (composition) => {
    test('关闭 exporter、sink 抛错及缓冲满与健康基线的业务事实一致', async () => {
      const baseline = await run(composition, 'healthy')
      for (const mode of ['disabled', 'throws', 'full'] as const)
        expect(await run(composition, mode)).toEqual(baseline)
    })

    test('取消诊断引用真实已提交的 cancelling 与终态，模型只派发一次', async () => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>(),
          release = Promise.withResolvers<void>()
        const model = modelFixture({
          onExecute: () => entered.resolve(),
          beforeStep: () => release.promise,
        })
        const f = loopFixture(
          path,
          model,
          false,
          undefined,
          host,
          composition === 'static' ? 'static' : 'plugin',
        )
        const records: DiagnosticRecord[] = []
        const boot = await compose(composition, f, {
          sink: {
            write(r) {
              if ('operation' in r) records.push(r)
            },
          },
        })
        const db = new Database(path, { readonly: true })
        try {
          await boot.start()
          const {
            thread: { threadId },
          } = requireSuccess(await boot.facade.createThread(who, {}))
          const { turnId } = requireSuccess(
            await boot.facade.startTurn(who, {
              threadId,
              clientRequestId: 'cancel',
              input: [{ type: 'text', text: '等待' }],
            }),
          )
          await entered.promise
          requireSuccess(
            await boot.facade.interruptTurn(who, { threadId, turnId }),
          )
          release.resolve()
          await waitForTurn(boot, { threadId, turnId }, 'cancelled')
          await boot.shutdown(deadline())
          for (const [op, status] of [
            ['turn/cancel', 'cancelling'],
            ['turn/commit', 'cancelled'],
          ] as const) {
            const group = records.filter((r) => r.operation === op)
            expect(group).toHaveLength(1)
            const ref = group[0]?.event
            if (!ref) throw new Error('缺少事实引用')
            const row = db
              .query<{ event_json: string }, [string, number]>(
                'SELECT event_json FROM harness_events WHERE event_id = ? AND seq = ?',
              )
              .get(ref.eventId, ref.seq)
            expect(JSON.parse(row?.event_json ?? 'null')).toMatchObject({
              turnId,
              threadId,
              payload: { turn: { status } },
            })
          }
          expect(model.requests).toHaveLength(1)
          expect(f.values).toEqual([])
        } finally {
          release.resolve()
          await boot.shutdown(deadline())
          db.close()
        }
      })
    })

    test('诊断关闭逾期后业务已停，迟到拒绝与重复关闭都只结算原任务', async () => {
      await withSqliteFile(async (path) => {
        const f = loopFixture(
          path,
          modelFixture(),
          false,
          undefined,
          host,
          composition === 'static' ? 'static' : 'plugin',
        )
        const gate = Promise.withResolvers<void>()
        let closes = 0
        const boot = await compose(composition, f, {
          sink: {
            write() {},
            shutdown() {
              closes++
              return gate.promise
            },
          },
        })
        try {
          await boot.start()
          const {
            thread: { threadId },
          } = requireSuccess(await boot.facade.createThread(who, {}))
          const { turnId } = requireSuccess(
            await boot.facade.startTurn(who, {
              threadId,
              clientRequestId: 'late-close',
              input: [{ type: 'text', text: '结束' }],
            }),
          )
          await waitForTurn(boot, { threadId, turnId }, 'completed')
          expect(
            await boot.shutdown({
              ...deadline(),
              deadlineAt: Date.now() + 100,
            }),
          ).toMatchObject({
            status: 'stopped',
            diagnostics: { status: 'incomplete', reason: 'deadline' },
          })
          gate.reject(new Error('迟到的 exporter 关闭失败'))
          expect(await boot.shutdown(deadline())).toMatchObject({
            status: 'stopped',
            diagnostics: { status: 'incomplete', reason: 'sink-unavailable' },
          })
          expect(closes).toBe(1)
        } finally {
          gate.resolve()
          await boot.shutdown(deadline())
        }
      })
    })

    test('EventStore 拒绝插入导致接纳回滚并向调用方传播，模型和工具零派发', async () => {
      await withSqliteFile(async (path) => {
        const model = modelFixture()
        const f = loopFixture(
          path,
          model,
          false,
          undefined,
          host,
          composition === 'static' ? 'static' : 'plugin',
        )
        const records: unknown[] = []
        const boot = await compose(composition, f, {
          sink: {
            write(row) {
              records.push(row)
            },
          },
        })
        const db = new Database(path)
        try {
          await boot.start()
          const {
            thread: { threadId },
          } = requireSuccess(await boot.facade.createThread(who, {}))
          db.run(`CREATE TRIGGER reject_admission BEFORE INSERT ON harness_events WHEN json_extract(NEW.event_json, '$.type') = 'item/created'
          BEGIN SELECT RAISE(ABORT, 'injected EventStore failure'); END`)
          await expect(
            boot.facade.startTurn(who, {
              threadId,
              clientRequestId: 'fail',
              input: [{ type: 'text', text: '事务回滚' }],
            }),
          ).rejects.toThrow('injected EventStore failure')
          expect(db.query('SELECT seq FROM harness_events').all()).toEqual([
            { seq: 1 },
          ])
          expect(db.query('SELECT turn_id FROM harness_turns').all()).toEqual(
            [],
          )
          expect(
            db.query('SELECT client_request_id FROM harness_admissions').all(),
          ).toEqual([])
          expect(model.requests).toHaveLength(0)
          expect(f.values).toEqual([])
          expect(records).toHaveLength(0)
          expect(boot.readStats().droppedRecords).toBe(0)
        } finally {
          db.close()
          await boot.shutdown(deadline())
        }
      })
    })
  },
)
