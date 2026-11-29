/** 静态与 Cordis 验证同一模型设置变换和 SQLite 派发边界。 */
import { describe, expect, test } from 'bun:test'
import type {
  ModelGenerationSettings,
  ModelService,
} from '@browseros/harness-core-api/ports/model'
import type {
  HookDiagnostic,
  HookMap,
} from '../../../core/src/hooks/hook-types'
import { requireSuccess, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { modelFixture } from '../fixtures/native-loop'
import {
  host,
  noDispatch,
  openStepHooks,
  query,
  shutdown,
  start,
  terminal,
  until,
  who,
} from '../fixtures/step-hooks'

const hookName = 'model/prepare-request'
type Handler = HookMap[typeof hookName]

for (const composition of ['static', 'cordis'] as const) {
  describe(composition, () => {
    test('在上下文 Hook 后有序收紧设置，最终快照先于真实派发提交', async () => {
      await withSqliteFile(async (path) => {
        const trace: string[] = []
        const outputs: ModelGenerationSettings[] = []
        let stop: string[] = []
        const model = modelFixture({
          onExecute(snapshot, request) {
            expect(snapshot.configuration.model).toEqual(request.model)
            expect(snapshot.configuration.settings).toEqual(request.settings)
            const row = query(path, (db) =>
              db
                .query<{ request_json: string }, [string]>(
                  'SELECT request_json FROM harness_model_attempts WHERE model_request_id = ?',
                )
                .get(snapshot.call.modelRequestId),
            )
            expect(row?.request_json).toBe(JSON.stringify(snapshot))
            outputs.push(snapshot.configuration.settings)
          },
        })
        const outside: Handler = () => {
          throw new Error('其他范围的 Hook 不得执行')
        }
        const f = await openStepHooks(
          path,
          composition,
          {
            prepare(request) {
              const { purpose } = request.call
              expect(purpose.type).toBe('step')
              if (purpose.type === 'step') trace.push(`${purpose.step}:prepare`)
              expect(request.settings.maxOutputTokens).toBe(32)
              return model.prepare(request)
            },
          },
          hookName,
          [
            {
              handlerId: 'b',
              run({ step, settings }) {
                trace.push(`${step}:b`)
                expect(settings.maxOutputTokens).toBe(40)
                return {
                  ...settings,
                  maxOutputTokens: 32,
                  reasoningEffort: 'low',
                }
              },
            },
            {
              handlerId: 'a',
              run(input) {
                const { step, model, settings, signal } = input
                trace.push(`${step}:a`)
                expect(Object.keys(input).sort()).toEqual([
                  'model',
                  'settings',
                  'signal',
                  'step',
                ])
                expect(model).toMatchObject({
                  providerId: 'provider-1',
                  providerRevision: 'provider-v1',
                })
                for (const value of [input, model, settings, settings.stop])
                  expect(Object.isFrozen(value)).toBe(true)
                expect(signal.aborted).toBe(false)
                expect(settings).toEqual({
                  maxOutputTokens: 48,
                  temperature: null,
                  reasoningEffort: null,
                  stop: [`结束 ${step}`],
                })
                stop.push('迟到修改')
                return { ...settings, maxOutputTokens: 40, temperature: 0.25 }
              },
            },
            {
              handlerId: 'first',
              priority: -1,
              run({ step, settings }) {
                trace.push(`${step}:first`)
                expect(settings.maxOutputTokens).toBe(64)
                stop = [`结束 ${step}`]
                return { ...settings, maxOutputTokens: 48, stop }
              },
            },
            {
              handlerId: 'outside-profile',
              profileId: 'other-profile',
              run: outside,
            },
          ],
        )
        const outsideAgent = f.hooks.register(
          { ...f.base, scopeId: 'other-agent' },
          outside,
        )
        const contextHook = f.hooks.register(
          { ...f.base, hookName: 'context/assemble' },
          ({ step }) => {
            trace.push(`${step}:context`)
            return []
          },
        )
        try {
          const target = await start(f.boot)
          expect((await terminal(f.boot, target)).status).toBe('completed')
          expect(trace).toEqual(
            [1, 2, 3].flatMap((step) =>
              ['context', 'first', 'a', 'b', 'prepare'].map(
                (id) => `${step}:${id}`,
              ),
            ),
          )
          expect(outputs).toEqual(
            [1, 2, 3].map((step) => ({
              maxOutputTokens: 32,
              temperature: 0.25,
              reasoningEffort: 'low',
              stop: [`结束 ${step}`],
            })),
          )
          const savedTrace = [...trace]
          requireSuccess(
            await f.boot.facade.readHistory(who, {
              threadId: target.threadId,
              limit: 16,
            }),
          )
          requireSuccess(await f.boot.facade.readTurn(who, target))
          expect(trace).toEqual(savedTrace)
          expect(f.diagnostics).toEqual([])
        } finally {
          await f.close()
          await Promise.all([outsideAgent.dispose(), contextHook.dispose()])
        }
      })
    })

    test.each([
      [
        '重新扩大上限',
        'invalid-output',
        ({ settings }) => ({ ...settings, maxOutputTokens: 40 }),
      ],
      [
        '夹带身份',
        'invalid-output',
        ({ settings }) => ({ ...settings, providerId: 'other' }),
      ],
      [
        '非有限数值',
        'invalid-output',
        ({ settings }) => ({ ...settings, temperature: Infinity }),
      ],
      [
        '超过设置容量',
        'capacity',
        ({ settings }) => ({ ...settings, stop: ['超'.repeat(9000)] }),
      ],
      [
        '处理器异常',
        'failed',
        () => {
          throw new Error('FAKE-HOOK-SECRET')
        },
      ],
    ] satisfies readonly [string, HookDiagnostic['code'], Handler][])(
      '%s 时阻断适配器准备、模型账本和工具',
      async (_scenario, code, run) => {
        await withSqliteFile(async (path) => {
          const model = modelFixture()
          let prepares = 0
          let later = 0
          const f = await openStepHooks(
            path,
            composition,
            {
              prepare(request) {
                prepares++
                return model.prepare(request)
              },
            },
            hookName,
            [
              {
                handlerId: 'tighten',
                priority: -1,
                run: ({ settings }) => ({ ...settings, maxOutputTokens: 32 }),
              },
              { handlerId: 'reject', run },
              {
                handlerId: 'later',
                priority: 1,
                run({ settings }) {
                  later++
                  return settings
                },
              },
            ],
          )
          try {
            const turn = await terminal(f.boot, await start(f.boot))
            expect(turn.status).toBe('failed')
            expect(turn.error?.code).toBe(
              'native-loop-model-prepare-hook-failed',
            )
            expect(f.diagnostics).toEqual([
              { hookName, handlerId: 'reject', ownerId: f.base.ownerId, code },
            ])
            expect(JSON.stringify(turn.error)).not.toContain('FAKE-HOOK-SECRET')
            expect(later).toBe(0)
            expect(prepares).toBe(0)
            expect(model.requests).toEqual([])
            expect(f.values).toEqual([])
            noDispatch(path)
          } finally {
            await f.close()
          }
        })
      },
    )

    test('适配器不能覆盖变换后的设置', async () => {
      await withSqliteFile(async (path) => {
        const model = modelFixture()
        let disposed = 0
        const adapter: ModelService = {
          async prepare(request) {
            expect(request.settings.maxOutputTokens).toBe(32)
            const prepared = await model.prepare(request)
            return {
              ...prepared,
              configuration: {
                ...prepared.configuration,
                settings: { ...request.settings, maxOutputTokens: 40 },
              },
              async dispose() {
                await prepared.dispose()
                disposed++
              },
            }
          },
        }
        const f = await openStepHooks(path, composition, adapter, hookName, [
          {
            handlerId: 'tighten',
            run: ({ settings }) => ({ ...settings, maxOutputTokens: 32 }),
          },
        ])
        try {
          const turn = await terminal(f.boot, await start(f.boot))
          expect(turn.status).toBe('failed')
          expect(turn.error?.code).toBe('native-loop-model-unavailable')
          expect(disposed).toBe(1)
          expect(model.requests).toEqual([])
          expect(f.diagnostics).toEqual([])
          noDispatch(path)
        } finally {
          await f.close()
        }
      })
    })

    test.each(['timeout', 'cancelled'] as const)(
      '%s 后保留原处理器、插件和 SQLite 至实际退出',
      async (reason) => {
        await withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<AbortSignal>()
          const release = Promise.withResolvers<void>()
          const model = modelFixture()
          let prepares = 0
          const f = await openStepHooks(
            path,
            composition,
            {
              prepare(request) {
                prepares++
                return model.prepare(request)
              },
            },
            hookName,
            [
              {
                handlerId: 'slow',
                timeoutMs: reason === 'timeout' ? 25 : 3000,
                async run({ signal, settings }) {
                  entered.resolve(signal)
                  await release.promise
                  return settings
                },
              },
            ],
          )
          try {
            const target = await start(f.boot)
            const signal = await entered.promise
            if (reason === 'cancelled')
              expect(
                requireSuccess(await f.boot.facade.interruptTurn(who, target))
                  .status,
              ).toBe('cancelling')
            const diagnostic = await until(() => f.diagnostics[0])
            expect(diagnostic.code).toBe(reason)
            expect(signal.aborted).toBe(true)
            const retired = f.hooks.retireOwner(f.base.ownerId)
            let retiredEarly = false
            void retired.then(() => {
              retiredEarly = true
            })
            if (reason === 'cancelled')
              expect(await f.boot.shutdown(shutdown(30))).toMatchObject({
                status: 'incomplete',
              })
            else
              expect(
                requireSuccess(await f.boot.facade.readTurn(who, target)).turn
                  .status,
              ).toBe('running')
            expect(retiredEarly).toBe(false)
            expect(f.released()).toBe(false)
            expect(
              query(path, (db) =>
                db.query('SELECT host_epoch FROM harness_host_ownership').get(),
              ),
            ).toEqual({ host_epoch: host })
            noDispatch(path)
            release.resolve()
            const resume = await retired
            resume()
            if (reason === 'timeout') {
              const turn = await terminal(f.boot, target)
              expect(turn.status).toBe('failed')
              expect(turn.error?.code).toBe(
                'native-loop-model-prepare-hook-failed',
              )
            }
          } finally {
            release.resolve()
            await f.close()
          }
          const row = query(path, (db) =>
            db
              .query<{ status: string }, []>('SELECT status FROM harness_turns')
              .get(),
          )
          expect(row?.status).toBe(
            reason === 'timeout' ? 'failed' : 'cancelled',
          )
          expect(f.released()).toBe(composition === 'cordis')
          expect(prepares).toBe(0)
          expect(model.requests).toEqual([])
          noDispatch(path)
        })
      },
      10_000,
    )
  })
}
