/** 两种装配使用同一 Controller。观察者打开独立只读连接，核对事务可见性。 */
import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import type { DriverEvent } from '@browseros/harness-core-api/execution-driver'
import type { HookMap } from '../../../core/src/hooks/hook-types'
import {
  checkSqliteStartup,
  coreOptions,
  nativeDriver,
  requireSuccess,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import {
  host,
  openAgentHooks,
  query,
  shutdown,
  start,
  terminal,
  until,
  who,
} from '../fixtures/step-hooks'

type Input = Parameters<HookMap['turn/started' | 'turn/settled']>[0]

function checkCommitted(path: string, input: Input) {
  const { event, signal } = input
  expect(signal.aborted).toBe(false)
  expect(
    [input, event, event.payload, event.payload.turn].every(Object.isFrozen),
  ).toBe(true)
  expect(Reflect.set(event.payload.turn, 'status', 'invalid')).toBe(false)
  const row = query(path, (db) =>
    db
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
      .get(event.profileId, event.threadId, event.seq, event.turnId),
  )
  if (!row) throw new Error('独立连接未读到已提交的事实和投影')
  expect(row.event_id).toBe(event.eventId)
  expect(row.seq).toBe(event.seq)
  expect(JSON.parse(row.event_json)).toEqual(event)
  expect(JSON.parse(row.turn_json)).toEqual(event.payload.turn)
}

for (const composition of ['static', 'cordis'] as const) {
  describe(`${composition} Turn 提交后通知`, () => {
    test('开始与终态按接纳范围和顺序各通知一次，等待恢复及历史读取零新增', async () => {
      await withSqliteFile(async (path) => {
        const allowWait = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        const options = {
          hostEpoch: host,
          storage: sqliteOptions(path, host),
          core: {
            ...coreOptions(host),
            checkStartup: checkSqliteStartup,
            verifyWait: async () => ({ ok: true as const, value: null }),
          },
          drivers: [
            nativeDriver({
              execute: () => ({
                events: (async function* (): AsyncGenerator<DriverEvent> {
                  // 独立读连接核对 running 期间，先保持投影，再推进到等待状态。
                  await allowWait.promise
                  yield { type: 'status', status: 'waiting_remote' }
                  await resume.promise
                  yield { type: 'status', status: 'running' }
                  yield {
                    type: 'settled',
                    result: {
                      status: 'completed',
                      error: null,
                      indeterminateInvocationIds: [],
                    },
                  }
                })(),
                finished: resume.promise,
              }),
              interrupt: async () => 'requested',
            }),
          ],
        }
        const trace: string[] = []
        const handler = (id: string) => (input: Input) => {
          checkCommitted(path, input)
          trace.push(`${input.event.type} ${id}`)
        }
        const f = await openAgentHooks(composition, options, (register) => {
          for (const name of ['turn/started', 'turn/settled'] as const) {
            for (const [handlerId, priority] of [
              ['b', 0],
              ['a', 0],
              ['z', -1],
            ] as const)
              register(name, { handlerId, priority, run: handler(handlerId) })
            register(name, {
              handlerId: 'other-profile',
              profileId: 'guest',
              run: handler('other-profile'),
            })
          }
        })
        const scoped = f.hooks.register(
          { ...f.base, hookName: 'turn/settled', scopeId: 'other-agent' },
          handler('other-agent'),
        )
        const first = f.hooks.register(
          {
            ...f.base,
            hookName: 'turn/settled',
            handlerId: 'first',
            priority: -2,
          },
          handler('original'),
        )
        try {
          const target = await start(f.boot)
          await until(() => trace.includes('turn/started b') || undefined)
          allowWait.resolve()
          await until(
            async () =>
              requireSuccess(await f.boot.facade.readTurn(who, target)).turn
                .status === 'waiting_remote' || undefined,
          )
          const retired = first.dispose()
          const late = f.hooks.register(
            {
              ...f.base,
              hookName: 'turn/settled',
              handlerId: 'first',
              priority: -2,
            },
            handler('replacement'),
          )
          try {
            resume.resolve()
            expect((await terminal(f.boot, target)).status).toBe('completed')
            await retired
            const expected = [
              'turn/started z',
              'turn/started a',
              'turn/started b',
              'turn/settled original',
              'turn/settled z',
              'turn/settled a',
              'turn/settled b',
            ]
            await f.hooks.drain()
            expect(trace).toEqual(expected)
            const { events } = requireSuccess(
              await f.boot.facade.readEvents(who, {
                threadId: target.threadId,
                afterSeq: 0,
                limit: 32,
              }),
            )
            expect(
              events
                .filter((e) => e.type === 'turn/status_changed')
                .map((e) => e.payload.turn.status),
            ).toEqual(['waiting_remote', 'running'])
            expect(
              requireSuccess(
                await f.boot.facade.readHistory(who, {
                  threadId: target.threadId,
                }),
              ).items.length,
            ).toBeGreaterThan(0)
            await f.hooks.drain()
            expect(trace).toEqual(expected)
            expect(f.diagnostics).toEqual([])
          } finally {
            await late.dispose()
          }
        } finally {
          allowWait.resolve()
          resume.resolve()
          await f.close()
          await Promise.all([first.dispose(), scoped.dispose()])
        }
      })
    })

    test('SQLite 回滚启动事务，只交付随后提交的中断终态', async () => {
      await withSqliteFile(async (path) => {
        const model = modelFixture()
        const { options } = loopFixture(path, model, false, undefined, host)
        const seen: string[] = []
        const f = await openAgentHooks(composition, options, (register) => {
          for (const name of ['turn/started', 'turn/settled'] as const)
            register(name, {
              handlerId: 'inspect',
              run(input: Input) {
                checkCommitted(path, input)
                seen.push(input.event.type)
              },
            })
        })
        try {
          const db = new Database(path)
          try {
            db.exec(`CREATE TRIGGER reject_start BEFORE UPDATE OF status ON harness_turns
              WHEN NEW.status = 'running' BEGIN SELECT RAISE(ABORT, 'rollback'); END`)
          } finally {
            db.close()
          }
          const target = await start(f.boot)
          expect((await terminal(f.boot, target)).status).toBe('interrupted')
          await f.hooks.drain()
          expect(seen).toEqual(['turn/settled'])
          const { events } = requireSuccess(
            await f.boot.facade.readEvents(who, {
              threadId: target.threadId,
              afterSeq: 0,
            }),
          )
          expect(events.some((e) => e.type === 'turn/started')).toBe(false)
          expect(model.requests).toEqual([])
          expect(f.diagnostics).toEqual([])
        } finally {
          await f.close()
        }
      })
    })

    test('抛错与拒绝只产生脱敏诊断，满槽时工具结果和 Turn 照常提交', async () => {
      await withSqliteFile(async (path) => {
        const model = modelFixture()
        const fixture = loopFixture(path, model, false, undefined, host)
        const release = Promise.withResolvers<void>()
        const seen: string[] = []
        const f = await openAgentHooks(
          composition,
          fixture.options,
          (register) => {
            register('turn/started', {
              handlerId: 'a',
              run() {
                throw new Error('私密同步错误')
              },
            })
            register('turn/started', {
              handlerId: 'b',
              async run() {
                throw new Error('私密异步错误')
              },
            })
            register('turn/started', {
              handlerId: 'slow',
              run() {
                seen.push('slow')
                return release.promise
              },
              timeoutMs: 10_000,
            })
            register('turn/settled', {
              handlerId: 'settled',
              run() {
                seen.push('settled')
              },
            })
          },
          1,
        )
        const tool = f.hooks.register(
          {
            ...f.base,
            scopeId: 'native-tools',
            hookName: 'tool/after-execute',
            handlerId: 'tool',
          },
          () => {
            seen.push('tool')
          },
        )
        try {
          expect((await terminal(f.boot, await start(f.boot))).status).toBe(
            'completed',
          )
          expect(fixture.values).toEqual([1, 2])
          expect(model.requests).toHaveLength(3)
          expect(seen).toEqual(['slow'])
          expect(f.diagnostics).toEqual(
            (
              [
                { hookName: 'turn/started', handlerId: 'a', code: 'failed' },
                { hookName: 'turn/started', handlerId: 'b', code: 'failed' },
                {
                  hookName: 'tool/after-execute',
                  handlerId: 'tool',
                  code: 'capacity',
                },
                {
                  hookName: 'tool/after-execute',
                  handlerId: 'tool',
                  code: 'capacity',
                },
                {
                  hookName: 'turn/settled',
                  handlerId: 'settled',
                  code: 'capacity',
                },
              ] as const
            ).map((diagnostic) => ({ ...diagnostic, ownerId: f.base.ownerId })),
          )
        } finally {
          release.resolve()
          await f.close()
          await tool.dispose()
        }
      })
    })

    test('已取消的 Turn 独立通知，限时关闭后插件和 SQLite 等待原观察者退出', async () => {
      await withSqliteFile(async (path) => {
        const executing = Promise.withResolvers<void>()
        const finishModel = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const entered = Promise.withResolvers<AbortSignal>()
        const model = modelFixture({
          onExecute: () => executing.resolve(),
          beforeStep: () => finishModel.promise,
        })
        const { options } = loopFixture(path, model, false, undefined, host)
        const f = await openAgentHooks(composition, options, (register) => {
          register('turn/settled', {
            handlerId: 'slow',
            timeoutMs: 30,
            run(input) {
              checkCommitted(path, input)
              expect(input.event.payload.turn.status).toBe('cancelled')
              entered.resolve(input.signal)
              return release.promise
            },
          })
        })
        const owner = () =>
          query(path, (db) =>
            db.query('SELECT host_epoch FROM harness_host_ownership').get(),
          )
        try {
          const target = await start(f.boot)
          await executing.promise
          requireSuccess(await f.boot.facade.interruptTurn(who, target))
          finishModel.resolve()
          const signal = await entered.promise
          expect((await terminal(f.boot, target)).status).toBe('cancelled')
          expect(await until(() => f.diagnostics[0])).toEqual({
            hookName: 'turn/settled',
            handlerId: 'slow',
            ownerId: f.base.ownerId,
            code: 'timeout',
          })
          expect(signal.aborted).toBe(true)
          let retired = false
          const retiring = f.hooks
            .retireOwner(f.base.ownerId)
            .then((resume) => {
              retired = true
              resume()
            })
          expect(await f.boot.shutdown(shutdown(30))).toMatchObject({
            status: 'incomplete',
          })
          expect(retired).toBe(false)
          expect(f.released()).toBe(false)
          expect(owner()).toEqual({ host_epoch: host })
          release.resolve()
          await retiring
        } finally {
          finishModel.resolve()
          release.resolve()
          await f.close()
        }
        expect(f.released()).toBe(composition === 'cordis')
        expect(owner()).toEqual({ host_epoch: null })
      })
    })
  })
}
