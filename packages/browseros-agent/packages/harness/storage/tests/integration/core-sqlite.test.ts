/** 从 Core 门面驱动真实 SQLite，验证两种终态及正常重开。 */
import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import type {
  DriverEvent,
  ExecutionDriver,
} from '@browseros/harness-core-api/execution-driver'
import type { TurnStatus } from '@browseros/harness-protocol/app/turn'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  bootCore,
  caller,
  requireSuccess,
  scope,
  shutdownCore,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'

/** 等实际端口读到终态；后台结算独立于 startTurn 返回。 */
async function waitForTurn(
  facade: ReturnType<typeof bootCore>['facade'],
  who: ReturnType<typeof caller>,
  target: { threadId: string; turnId: string },
  expected: TurnStatus,
) {
  const deadline = performance.now() + 3_000
  do {
    const seen = requireSuccess(await facade.readTurn(who, target))
    if (seen.turn.status === expected) return seen
    await Bun.sleep(5)
  } while (performance.now() < deadline)
  throw new Error(`Turn ${target.turnId} 未进入 ${expected}`)
}

test('Core 接纳、完成与取消落盘，换 Host 重开保持历史和原接纳凭据', async () => {
  await withSqliteFile(async (path) => {
    const host = 'normal-host'
    const who = caller(host)
    const cancelProgress = Promise.withResolvers<void>()
    const finishStream = Promise.withResolvers<void>()
    const drainedStream = Promise.withResolvers<void>()
    const finishCancelledRun = Promise.withResolvers<void>()
    const dispatch = mock<ExecutionDriver<'native-loop'>['execute']>(
      ({ context }) => {
        const cancel = context.execution.turnId === `${host}-turn-2`
        const itemId = `assistant-${context.execution.turnId}`
        const text = cancel ? '保留部分输出 😀' : '完整输出 😀'
        return {
          events: (async function* (): AsyncGenerator<DriverEvent> {
            yield { type: 'assistant/started', itemId }
            yield { type: 'assistant/text-delta', itemId, delta: text }
            if (cancel) {
              // Supervisor 等上一项完成持久化后才继续拉取。
              cancelProgress.resolve()
              await finishStream.promise
            } else {
              yield {
                type: 'assistant/settled',
                itemId,
                message: {
                  type: 'assistant_message',
                  status: 'completed',
                  text,
                },
              }
            }
            yield {
              type: 'settled',
              result: {
                status: cancel ? 'cancelled' : 'completed',
                error: null,
                indeterminateInvocationIds: [],
              },
            }
            if (cancel) drainedStream.resolve()
          })(),
          finished: cancel ? finishCancelledRun.promise : Promise.resolve(),
        }
      },
    )
    const interrupt = mock<ExecutionDriver<'native-loop'>['interrupt']>(
      async () => 'requested',
    )
    const storage = await createSqliteStorage(sqliteOptions(path, host))
    const core = bootCore(host, storage.persistence, {
      execute: dispatch,
      interrupt,
    })
    const { facade } = core
    const durable = await (async () => {
      try {
        await core.start()
        const created = requireSuccess(
          await facade.createThread(who, { title: 'SQLite 集成' }),
        )
        const { threadId } = created.thread
        const target = { threadId }
        const firstRequest = {
          threadId,
          clientRequestId: 'complete-request',
          input: [{ type: 'text', text: '完成输入' }],
        } as const
        const firstReceipt = requireSuccess(
          await facade.startTurn(who, firstRequest),
        )
        const first = { ...target, turnId: firstReceipt.turnId }
        expect(firstReceipt).toMatchObject({
          status: 'created',
          acceptedSeq: 2,
        })
        await waitForTurn(facade, who, first, 'completed')
        expect(
          requireSuccess(await facade.startTurn(who, firstRequest)),
        ).toEqual(firstReceipt)
        expect(dispatch).toHaveBeenCalledTimes(1)

        const secondRequest = {
          threadId,
          clientRequestId: 'cancel-request',
          input: [{ type: 'text', text: '取消输入' }],
        } as const
        const secondReceipt = requireSuccess(
          await facade.startTurn(who, secondRequest),
        )
        const second = { ...target, turnId: secondReceipt.turnId }
        expect(secondReceipt.turnId).toBe(`${host}-turn-2`)
        // 等到部分输出持久化再取消，保留退出前的历史读边界。
        await cancelProgress.promise
        const beforeCancel = requireSuccess(
          await facade.readHistory(who, target),
        )
        requireSuccess(await facade.interruptTurn(who, second))
        expect(
          requireSuccess(await facade.readTurn(who, second)).turn.status,
        ).toBe('cancelling')
        expect(
          requireSuccess(await facade.readThread(who, target)).activeTurnId,
        ).toBe(second.turnId)
        finishStream.resolve()
        // 结果已交付，仍须等待 DriverRun.finished 才能写入终态并释放槽位。
        await drainedStream.promise
        expect(
          requireSuccess(await facade.readTurn(who, second)).turn.status,
        ).toBe('cancelling')
        expect(
          requireSuccess(await facade.readThread(who, target)).activeTurnId,
        ).toBe(second.turnId)
        finishCancelledRun.resolve()
        await waitForTurn(facade, who, second, 'cancelled')

        expect(dispatch).toHaveBeenCalledTimes(2)
        expect(interrupt).toHaveBeenCalledTimes(1)
        expect(interrupt).toHaveBeenCalledWith({
          hostEpoch: host,
          principal: scope(host, 'write').principal,
          execution: dispatch.mock.calls[1]?.[0].context.execution,
        })
        const snapshot = requireSuccess(await facade.readThread(who, target))
        expect(snapshot.activeTurnId).toBeNull()
        const history = requireSuccess(await facade.readHistory(who, target))
        expect(history.throughSeq).toBe(snapshot.throughSeq)
        expect(history.items.map(({ payload }) => payload)).toMatchObject([
          { type: 'user_message' },
          {
            type: 'assistant_message',
            text: '完整输出 😀',
            status: 'completed',
          },
          { type: 'user_message' },
          {
            type: 'assistant_message',
            text: '保留部分输出 😀',
            status: 'interrupted',
          },
        ])
        expect(
          requireSuccess(
            await facade.readHistory(who, {
              ...target,
              throughSeq: beforeCancel.throughSeq,
            }),
          ),
        ).toEqual(beforeCancel)
        const events = await storage.persistence.read(
          scope(host, 'read'),
          (view) =>
            view.events.read({
              threadId,
              afterSeq: 0,
              throughSeq: snapshot.throughSeq,
            }),
        )
        expect(events.events.map(({ seq }) => seq)).toEqual(
          Array.from({ length: snapshot.throughSeq }, (_, index) => index + 1),
        )
        expect(
          events.events
            .filter((event) => event.type === 'turn/settled')
            .map(({ payload }) => payload.turn.status),
        ).toEqual(['completed', 'cancelled'])
        return {
          target,
          first,
          second,
          firstRequest,
          secondRequest,
          firstReceipt,
          secondReceipt,
          snapshot,
          history,
        }
      } finally {
        finishStream.resolve()
        finishCancelledRun.resolve()
        await shutdownCore(core, storage.owner)
      }
    })()

    const reopenedHost = 'normal-reopened'
    const newCaller = caller(reopenedHost)
    const reopened = await createSqliteStorage(
      sqliteOptions(path, reopenedHost),
    )
    const reopenedExecute = mock(() => {
      throw new Error('重放不能派发旧执行')
    })
    const fresh = bootCore(reopenedHost, reopened.persistence, {
      execute: reopenedExecute,
      interrupt,
    })
    try {
      await fresh.start()
      expect(
        requireSuccess(
          await fresh.facade.readThread(newCaller, durable.target),
        ),
      ).toEqual(durable.snapshot)
      expect(
        requireSuccess(
          await fresh.facade.readHistory(newCaller, durable.target),
        ),
      ).toEqual(durable.history)
      expect(
        requireSuccess(await fresh.facade.readTurn(newCaller, durable.first))
          .turn.status,
      ).toBe('completed')
      expect(
        requireSuccess(await fresh.facade.readTurn(newCaller, durable.second))
          .turn.status,
      ).toBe('cancelled')
      expect(
        requireSuccess(
          await fresh.facade.startTurn(newCaller, durable.firstRequest),
        ),
      ).toEqual(durable.firstReceipt)
      expect(
        requireSuccess(
          await fresh.facade.startTurn(newCaller, durable.secondRequest),
        ),
      ).toEqual(durable.secondReceipt)
      expect(reopenedExecute).not.toHaveBeenCalled()
      expect(
        requireSuccess(
          await fresh.facade.readThread(newCaller, durable.target),
        ),
      ).toEqual(durable.snapshot)
    } finally {
      await shutdownCore(fresh, reopened.owner)
    }
  })
}, 15_000)

test('16 轮短回复按间隔保存完整快照，轮转后能重开并读取旧水位', async () => {
  await withSqliteFile(async (path) => {
    const host = 'interval'
    const who = caller(host)
    const options = sqliteOptions(path, host)
    const fullReplayEvents = new Set<number>()
    const storage = await createSqliteStorage({
      ...options,
      projector: {
        ...options.projector,
        projectEvent(previous, event) {
          if ((previous?.turns.length ?? 0) > 1) fullReplayEvents.add(event.seq)
          return options.projector.projectEvent(previous, event)
        },
      },
    })
    const core = bootCore(host, storage.persistence, {
      execute: ({ context }) => ({
        finished: Promise.resolve(),
        events: (async function* (): AsyncGenerator<DriverEvent> {
          const itemId = `reply-${context.execution.turnId}`
          yield { type: 'assistant/started', itemId }
          yield { type: 'assistant/text-delta', itemId, delta: '好' }
          yield {
            type: 'assistant/settled',
            itemId,
            message: {
              type: 'assistant_message',
              status: 'completed',
              text: '好',
            },
          }
          yield {
            type: 'settled',
            result: {
              status: 'completed',
              error: null,
              indeterminateInvocationIds: [],
            },
          }
        })(),
      }),
      interrupt: async () => 'requested',
    })
    const probe = new Database(path)
    let threadId: string
    let firstHead = 0
    let finalHead = 0
    try {
      await core.start()
      // 同时记录已淘汰快照的写入，避免只检查最终行数而掩盖写放大。
      probe.exec(`CREATE TABLE counted_snapshots (bytes INTEGER);
        CREATE TRIGGER count_snapshots AFTER INSERT ON harness_checkpoints BEGIN
          INSERT INTO counted_snapshots VALUES (length(CAST(new.checkpoint_json AS BLOB)));
        END;`)
      threadId = requireSuccess(await core.facade.createThread(who, {})).thread
        .threadId
      const stats = () => {
        const row = probe
          .query<
            {
              writes: number
              writtenBytes: number
              retained: number
              eventBytes: number
              checkpointBytes: number
              latest: number
              oldest: number
            },
            []
          >(`SELECT (SELECT COUNT(*) FROM counted_snapshots) AS writes, (SELECT SUM(bytes) FROM counted_snapshots) AS writtenBytes, COUNT(*) AS retained,
        (SELECT SUM(length(CAST(event_json AS BLOB))) FROM harness_events) AS eventBytes,
        SUM(length(CAST(checkpoint_json AS BLOB))) AS checkpointBytes,
        MAX(through_seq) AS latest, MIN(through_seq) AS oldest FROM harness_checkpoints`)
          .get()
        if (!row) throw new Error('缺少检查点统计')
        return row
      }
      for (let turn = 1; turn <= 16; turn++) {
        const { turnId } = requireSuccess(
          await core.facade.startTurn(who, {
            threadId,
            clientRequestId: `short-${turn}`,
            input: [{ type: 'text', text: '问' }],
          }),
        )
        finalHead = (
          await waitForTurn(core.facade, who, { threadId, turnId }, 'completed')
        ).throughSeq
        if (turn === 1) firstHead = finalHead
        const size = stats()
        expect(finalHead - size.latest).toBeLessThan(32)
        if (turn === 8 || turn === 16) {
          expect(size.retained).toBeLessThanOrEqual(3)
          expect(size.writes).toBeLessThanOrEqual(
            1 + Math.floor((finalHead - 1) / 32),
          )
          expect(size.checkpointBytes).toBeLessThanOrEqual(size.writtenBytes)
          expect(size.writtenBytes).toBeLessThan(size.eventBytes)
        }
      }
      expect(stats().oldest).toBeGreaterThan(firstHead)
      // 此 Driver 的写批次最多两条。只有跨越检查点边界的批次会装载更早的 Turn。
      for (const seq of fullReplayEvents) {
        const offset = (seq - 1) % 32
        expect([0, 1, 31]).toContain(offset)
      }
      expect(stats().latest).toBe(97)
    } finally {
      probe.close()
      await shutdownCore(core, storage.owner)
    }

    const nextHost = 'interval-reopen'
    const reopened = await createSqliteStorage(sqliteOptions(path, nextHost))
    try {
      await reopened.persistence.read(scope(nextHost, 'read'), async (view) => {
        const historyAt = (throughSeq: number) =>
          view.items.history({ threadId, throughSeq, limit: 32 })
        expect(
          (await historyAt(firstHead)).items.map((item) => item.payload.type),
        ).toEqual(['user_message', 'assistant_message'])
        const current = await historyAt(finalHead)
        expect(current.items).toHaveLength(32)
        expect(current.items.at(-1)?.payload).toEqual({
          type: 'assistant_message',
          status: 'completed',
          text: '好',
        })
      })
    } finally {
      await reopened.owner.close()
    }
  })
})
