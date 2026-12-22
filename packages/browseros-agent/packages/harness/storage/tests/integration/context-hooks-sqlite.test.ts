/** 同一套 Native Loop 用例验证静态注册和 Cordis Fiber 注册。 */
import { describe, expect, test } from 'bun:test'
import type { ModelService } from '@browseros/harness-core-api/ports/model'
import type { Turn } from '@browseros/harness-protocol/app/turn'
import { contextDigest } from '../../../context/src/data'
import type {
  HookContextContribution,
  HookMap,
} from '../../../core/src/hooks/hook-types'
import { requireSuccess, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { modelFixture } from '../fixtures/native-loop'
import {
  type Composition,
  host,
  noDispatch,
  openStepHooks,
  query,
  type Registration,
  shutdown,
  start,
  terminal,
  until,
  userText,
  who,
} from '../fixtures/step-hooks'

type Handler = HookMap['context/assemble']

function open(
  path: string,
  composition: Composition,
  model: ModelService,
  registrations: readonly Registration<'context/assemble'>[],
) {
  return openStepHooks(
    path,
    composition,
    model,
    'context/assemble',
    registrations,
  )
}

function fact(text: string): HookContextContribution {
  const content = [{ type: 'text', text }] as const
  return { content, revision: 'test-fact-v1', digest: contextDigest(content) }
}

for (const composition of ['static', 'cordis'] as const) {
  describe(composition, () => {
    test('按冻结顺序入模，实际执行前已提交同一快照，历史读取不重复调用', async () => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const trace: string[] = []
        const model = modelFixture({
          onExecute(snapshot) {
            // 通过独立连接检查 SQLite 已可见的原请求，覆盖真正的派发边界。
            const row = query(path, (db) =>
              db
                .query<
                  { request_json: string; context_evidence_json: string },
                  [string]
                >(
                  'SELECT request_json,context_evidence_json FROM harness_model_attempts WHERE model_request_id = ?',
                )
                .get(snapshot.call.modelRequestId),
            )
            expect(row?.request_json).toBe(JSON.stringify(snapshot))
            const facts = JSON.parse(row?.context_evidence_json ?? 'null')
            expect(facts.version).toBe(1)
            expect(facts.sources).toContainEqual(
              expect.objectContaining({ type: 'runtime-fact' }),
            )
            expect(row?.context_evidence_json).not.toMatch(
              /动态数据|test-fact-v1|contributorId|request_json/,
            )
            entered.resolve()
          },
          beforeStep: (step) => (step === 1 ? release.promise : undefined),
        })
        const handler =
          (name: string): Handler =>
          ({ step, signal }) => {
            expect(signal.aborted).toBe(false)
            trace.push(`${step}:${name}`)
            return [fact(`动态数据 ${name}`)]
          }
        const f = await open(path, composition, model, [
          { handlerId: 'b', run: handler('b') },
          { handlerId: 'a', run: handler('a') },
          {
            handlerId: 'outside-profile',
            profileId: 'other-profile',
            run: handler('outside-profile'),
          },
        ])
        const outside = f.hooks.register(
          { ...f.base, scopeId: 'other-agent' },
          handler('outside-agent'),
        )
        const first = f.hooks.register(
          { ...f.base, handlerId: 'first', priority: -1 },
          handler('first'),
        )
        let late: ReturnType<typeof f.hooks.register> | undefined
        try {
          const target = await start(f.boot)
          await entered.promise
          const retired = first.dispose()
          late = f.hooks.register(
            { ...f.base, handlerId: 'late', priority: -1 },
            handler('late'),
          )
          release.resolve()
          expect((await terminal(f.boot, target)).status).toBe('completed')
          await retired
          const callCount = trace.length
          const history = requireSuccess(
            await f.boot.facade.readHistory(who, {
              threadId: target.threadId,
              limit: 16,
            }),
          )
          expect(
            history.items
              .filter((item) => item.payload.type === 'user_message')
              .map((item) => item.payload),
          ).toEqual([
            {
              type: 'user_message',
              content: [{ type: 'text', text: userText }],
            },
          ])
          expect(
            requireSuccess(await f.boot.facade.readTurn(who, target)).turn
              .status,
          ).toBe('completed')
          expect(trace).toHaveLength(callCount)
          const next = await start(f.boot)
          expect((await terminal(f.boot, next)).status).toBe('completed')
          expect(trace).toEqual(
            ['first', 'late'].flatMap((head) =>
              [1, 2, 3].flatMap((step) =>
                [head, 'a', 'b'].map((id) => `${step}:${id}`),
              ),
            ),
          )
          expect(model.requests).toHaveLength(6)
          for (const [index, snapshot] of model.requests.entries()) {
            expect(snapshot.input.instructions).toEqual([])
            expect(snapshot.input.messages.slice(0, 3)).toEqual(
              [index < 3 ? 'first' : 'late', 'a', 'b'].map((id) => ({
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: `[上下文数据来源] ${JSON.stringify({
                      type: 'runtime-fact',
                      contributorId: id,
                      revision: 'test-fact-v1',
                    })}`,
                  },
                  { type: 'text', text: `动态数据 ${id}` },
                ],
              })),
            )
          }
          expect(f.diagnostics).toEqual([])
        } finally {
          release.resolve()
          await f.close()
          await Promise.all([
            first.dispose(),
            outside.dispose(),
            late?.dispose(),
          ])
        }
        expect(f.released()).toBe(composition === 'cordis')
      })
    }, 10_000)

    test.each([
      [
        'failed',
        (): never => {
          throw new Error('FAKE-HOOK-SECRET')
        },
        0,
      ],
      [
        'invalid-output',
        () => [{ ...fact('伪造来源'), contributorId: 'other' }],
        0,
      ],
      ['capacity', () => [fact('超'.repeat(9000))], 0],
      [
        'invalid-digest',
        () => [{ ...fact('摘要错误'), digest: '0'.repeat(64) }],
        1,
      ],
    ] as const)(
      '上下文变换失败以脱敏终态收尾，零派发 %s',
      async (code, run, expectedPrepares) => {
        await withSqliteFile(async (path) => {
          const model = modelFixture()
          let prepares = 0
          let laterCalls = 0
          const f = await open(
            path,
            composition,
            {
              prepare(request) {
                prepares++
                return model.prepare(request)
              },
            },
            [
              { handlerId: 'reject', run },
              {
                handlerId: 'later',
                priority: 1,
                run() {
                  laterCalls++
                  return []
                },
              },
            ],
          )
          try {
            const turn = await terminal(f.boot, await start(f.boot))
            expect(turn.status).toBe('failed')
            const structuralFailure = code !== 'invalid-digest'
            expect(turn.error?.code).toBe(
              structuralFailure
                ? 'native-loop-context-hook-failed'
                : 'CONTEXT_UNSUPPORTED',
            )
            expect(JSON.stringify(turn.error)).not.toContain('FAKE-HOOK-SECRET')
            expect(f.diagnostics.map((event) => event.code)).toEqual(
              structuralFailure ? [code] : [],
            )
            expect(laterCalls).toBe(structuralFailure ? 0 : 1)
            expect(JSON.stringify(f.diagnostics)).not.toContain(
              'FAKE-HOOK-SECRET',
            )
            expect(prepares).toBe(expectedPrepares)
            expect(model.requests).toEqual([])
            expect(f.values).toEqual([])
            noDispatch(path)
          } finally {
            await f.close()
          }
        })
      },
    )

    test.each(['timeout', 'cancelled'] as const)(
      '处理器 %s 后保留原任务与 SQLite 至实际退出',
      async (reason) => {
        await withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<AbortSignal>()
          const release = Promise.withResolvers<void>()
          const model = modelFixture()
          let prepares = 0
          const f = await open(
            path,
            composition,
            {
              prepare(request) {
                prepares++
                return model.prepare(request)
              },
            },
            [
              {
                handlerId: 'slow',
                timeoutMs: reason === 'timeout' ? 25 : 3000,
                async run({ signal }) {
                  entered.resolve(signal)
                  await release.promise
                  return [fact('迟到数据')]
                },
              },
            ],
          )
          let target: Awaited<ReturnType<typeof start>> | undefined
          try {
            target = await start(f.boot)
            const signal = await entered.promise
            if (reason === 'timeout') {
              await until(() => f.diagnostics[0])
              expect(
                requireSuccess(await f.boot.facade.readTurn(who, target)).turn
                  .status,
              ).toBe('running')
            } else {
              expect(
                requireSuccess(await f.boot.facade.interruptTurn(who, target))
                  .status,
              ).toBe('cancelling')
              await until(() => f.diagnostics[0])
            }
            expect(signal.aborted).toBe(true)
            expect(f.diagnostics.map((event) => event.code)).toEqual([reason])
            const retired = f.hooks.retireOwner(f.base.ownerId)
            let retiredEarly = false
            void retired.then(() => {
              retiredEarly = true
            })
            if (reason === 'cancelled')
              expect(await f.boot.shutdown(shutdown(30))).toMatchObject({
                status: 'incomplete',
              })
            else await Bun.sleep(0)
            expect(retiredEarly).toBe(false)
            expect(f.released()).toBe(false)
            expect(
              query(path, (db) =>
                db.query('SELECT host_epoch FROM harness_host_ownership').get(),
              ),
            ).toEqual({ host_epoch: host })
            noDispatch(path)
            release.resolve()
            if (reason === 'timeout')
              expect((await terminal(f.boot, target)).status).toBe('failed')
            const resume = await retired
            resume()
          } finally {
            release.resolve()
            await f.close()
          }
          expect(f.released()).toBe(composition === 'cordis')
          expect(prepares).toBe(0)
          expect(model.requests).toEqual([])
          noDispatch(path)
          const row = query(path, (db) =>
            db
              .query<{ status: Turn['status'] }, []>(
                'SELECT status FROM harness_turns',
              )
              .get(),
          )
          expect(row?.status).toBe(
            reason === 'timeout' ? 'failed' : 'cancelled',
          )
        })
      },
      10_000,
    )
  })
}
