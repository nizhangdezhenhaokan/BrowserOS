/** 从存活进程终止旧 Host，通过真实 SQLite 和 Core 启动恢复核对持久事实。 */
import { expect, mock, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import type { VerifyPreviousSqliteHost } from '@browseros/harness-storage/api'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  createStartupRecovery,
  type StartupRecoveryVerifier,
} from '../../../core/src/recovery/startup-recovery'
import {
  bootCore,
  caller,
  requireSuccess,
  scope,
  shutdownCore,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const childScript = fileURLToPath(
  new URL('../fixtures/sqlite-crash-child.ts', import.meta.url),
)
const oldHost = 'crash-old'
const newHost = 'crash-new'
const threadId = `${oldHost}-thread-1`
const clientRequestId = 'crash-request'
const boundaries = ['before-commit', 'after-commit'] as const

for (const boundary of boundaries) {
  test(`独立进程在 ${boundary} 被终止后恢复原 Turn、不重复接纳或派发`, async () => {
    await withSqliteFile(async (path) => {
      await killSqliteHostAt(childScript, boundary, path)
      const config = sqliteOptions(path, newHost)
      // 进程已退出，但必须核验持久授予方可接管。
      await expect(createSqliteStorage(config)).rejects.toThrow('已有 Host')
      const verifyPreviousHost = mock<VerifyPreviousSqliteHost>(
        async ({ hostEpoch, generation }) =>
          hostEpoch === oldHost && generation === 1n,
      )
      const storage = await createSqliteStorage({
        ...config,
        verifyPreviousHost,
      })
      try {
        expect(verifyPreviousHost).toHaveBeenCalledTimes(1)
        expect(verifyPreviousHost).toHaveBeenCalledWith({
          hostEpoch: oldHost,
          generation: 1n,
        })
        const readScope = scope(newHost, 'read')
        const writeScope = scope(newHost, 'write')
        const beforeCommit = boundary === 'before-commit'
        const before = await storage.persistence.read(
          readScope,
          async (view) => {
            // 未提交的整个 Thread 创建消失，原 Thread、事件和接纳凭据仍然可读。
            expect(await view.threads.read(`${oldHost}-thread-2`)).toBeNull()
            const listing = await view.threads.list({})
            expect(listing.items.map((thread) => thread.threadId)).toEqual([
              threadId,
            ])
            const admission = await view.admissions.find(
              threadId,
              clientRequestId,
            )
            if (!admission) throw new Error('旧 Host 的原始接纳丢失')
            expect(admission.context.hostEpoch).toBe(oldHost)
            expect(admission.request).toEqual({
              threadId,
              clientRequestId,
              input: [{ type: 'text', text: '应保留的原始输入' }],
            })
            expect(admission.receipt).toMatchObject({
              status: 'created',
              acceptedSeq: 2,
            })
            const turn = await view.turns.read(
              threadId,
              admission.receipt.turnId,
            )
            const events = await view.events.read({ threadId, afterSeq: 0 })
            return { admission, turn, events }
          },
        )
        expect(before.turn?.turn.status).toBe(
          beforeCommit ? 'running' : 'created',
        )
        expect(before.events.events.map(({ type }) => type)).toEqual([
          'thread/created',
          'turn/created',
          'item/created',
          ...(beforeCommit
            ? (['turn/started', 'item/created', 'item/text_delta'] as const)
            : []),
        ])
        const { admission } = before
        const target = { threadId, turnId: admission.receipt.turnId }
        // 测试启动工作集由已知请求定位，恢复入口仍重新核对原接纳和事实。
        const original = {
          hostEpoch: oldHost,
          principal: admission.context.principal,
          request: admission.request,
          proposedExecution: admission.context.execution,
        }
        const verifyRecovery = mock<StartupRecoveryVerifier>(
          async (check, signal) => {
            signal.throwIfAborted()
            expect(check.admission).toEqual(original)
            expect(check.evidence.receipt).toEqual(admission.receipt)
            return { ok: true, value: null }
          },
        )
        const recovery = createStartupRecovery({
          hostEpoch: newHost,
          persistence: storage.persistence,
          clock: { now: Date.now },
          verifyRecovery,
          maxOwnedRecoveries: 1,
          maxRecoveryFacts: 4,
        })
        const execute = mock(() => {
          throw new Error('恢复不能再次执行 Driver')
        })
        const core = bootCore(
          newHost,
          storage.persistence,
          {
            execute,
            interrupt: async () => {
              throw new Error('旧进程退出后无 Driver 可取消')
            },
          },
          async ({ signal }) => {
            const result = await recovery.recoverTurn(writeScope, original, {
              signal,
            })
            expect(result).toMatchObject({
              status: 'recovered',
              snapshot: { turn: { status: 'interrupted' } },
            })
          },
        )
        try {
          const who = caller(newHost)
          expect(await core.facade.readTurn(who, target)).toMatchObject({
            ok: false,
            error: { data: { code: 'HOST_UNAVAILABLE' } },
          })
          await core.start()
          expect(verifyRecovery).toHaveBeenCalledTimes(1)
          expect(
            requireSuccess(await core.facade.readTurn(who, target)).turn.status,
          ).toBe('interrupted')
          const snapshot = requireSuccess(
            await core.facade.readThread(who, { threadId }),
          )
          expect(snapshot.activeTurnId).toBeNull()
          const history = requireSuccess(
            await core.facade.readHistory(who, { threadId }),
          )
          expect(history.throughSeq).toBe(snapshot.throughSeq)
          expect(history.items.map(({ payload }) => payload)).toMatchObject([
            { type: 'user_message' },
            ...(beforeCommit
              ? [
                  {
                    type: 'assistant_message',
                    status: 'interrupted',
                    text: '已提交的部分输出 😀',
                  },
                ]
              : []),
          ])
          // 提交确认丢失后，原请求重试得到同一个凭据。已存在的恢复也可以再次核对。
          expect(
            requireSuccess(await core.facade.startTurn(who, admission.request)),
          ).toEqual(admission.receipt)
          expect(
            await recovery.recoverTurn(writeScope, original, {
              signal: new AbortController().signal,
            }),
          ).toMatchObject({
            status: 'unchanged',
            snapshot: { turn: { status: 'interrupted' } },
          })
          const after = await storage.persistence.read(readScope, (view) =>
            view.events.read({ threadId, afterSeq: 0 }),
          )
          expect(after.events.slice(0, before.events.events.length)).toEqual([
            ...before.events.events,
          ])
          expect(
            after.events
              .slice(before.events.events.length)
              .map(({ type }) => type),
          ).toEqual(
            beforeCommit
              ? ['item/completed', 'turn/settled']
              : ['turn/settled'],
          )
          expect(after.throughSeq).toBe(snapshot.throughSeq)
          expect(execute).not.toHaveBeenCalled()
        } finally {
          await shutdownCore(core, storage.owner)
        }
      } finally {
        await storage.owner.close()
      }
    })
  }, 25_000)
}

test.each(['static', 'cordis'] as const)(
  '%s 新进程仅凭数据库和 Host 身份分页恢复多个遗留执行',
  async (composition) => {
    await withSqliteFile(async (path) => {
      await killSqliteHostAt(childScript, 'multiple-targets', path)
      const recoveryScript = fileURLToPath(
        new URL('../fixtures/sqlite-recovery-child.ts', import.meta.url),
      )
      const fresh = Bun.spawn(
        [process.execPath, recoveryScript, path, newHost, composition],
        {
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const deadline = setTimeout(() => fresh.kill('SIGKILL'), 12_000)
      try {
        const [status, stdout, stderr] = await Promise.all([
          fresh.exited,
          new Response(fresh.stdout).text(),
          new Response(fresh.stderr).text(),
        ])
        if (status !== 0) throw new Error(`新 Host 恢复进程失败：${stderr}`)
        expect(JSON.parse(stdout)).toEqual([
          { before: 'running', after: 'interrupted', activeTurnId: null },
          { before: 'running', after: 'interrupted', activeTurnId: null },
          { before: 'created', after: 'interrupted', activeTurnId: null },
        ])
      } finally {
        clearTimeout(deadline)
      }
    })
  },
  30_000,
)
