/** 从 Core 门面驱动真实 SQLite，验证两种终态及正常重开。 */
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
