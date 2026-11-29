import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { externalFixture } from '../fixtures/external-mcp'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const stop = () => ({
  deadlineAt: Date.now() + 3000,
  signal: new AbortController().signal,
})
const child = join(
  import.meta.dir,
  '../fixtures/sqlite-external-mcp-crash-child.ts',
)
describe.each(['static', 'cordis'] as const)(
  '%s 无 Thread 工具审计',
  (composition) => {
    test('独立结算、旧身份重查、授权隔离及同账户排他预算', async () => {
      await withSqliteFile(async (path) => {
        const host = 'external-host'
        const f = await externalFixture(path, composition, host)
        const signal = new AbortController().signal
        try {
          expect(() => f.invoke()).toThrow()
          await f.boot.start()
          f.limit(1)
          const first = f.invoke()
          const concurrent = f.invoke()
          await Promise.all([first.run.finished, concurrent.run.finished])
          expect(f.count).toBe(1)
          const reports = await Promise.all(
            [first, concurrent].map((x) =>
              f.mcp.read(f.caller, x.auditId, signal),
            ),
          )
          expect(reports.map((r) => r?.snapshot.status).sort()).toEqual([
            'authorized',
            'succeeded',
          ])
          const index = reports.findIndex(
            (r) => r?.snapshot.status === 'succeeded',
          )
          const call = index === 0 ? first : concurrent
          const { auditId, invocationId } = call
          const proof = reports[index]
          if (!proof) throw new Error('缺少成功审计')
          expect(proof).toMatchObject({
            snapshot: {
              invocationId,
              origin: { source: 'external-mcp', clientId: 'client-a', auditId },
            },
            evidence: { claimed: true },
          })
          expect(reports[1 - index]?.evidence?.claimed).toBe(false)
          // 即使另取 invocationId，同一 Profile 的原审计引用也只能指向原调用。
          const duplicateId = crypto.randomUUID()
          const { context } = f.original(auditId, duplicateId)
          const collision = await f.persistence.write(
            {
              access: 'write',
              hostEpoch: host,
              principal: context.principal,
              authorization: {
                scopeId: context.authorization.scopeId,
                policyRevision: context.authorization.policyRevision,
              },
            },
            async ({ toolInvocations }) => ({
              action: 'commit',
              value: await toolInvocations.admit({
                invocationId: duplicateId,
                origin: proof.snapshot.origin,
                tool: f.input.tool,
                status: 'prepared',
                revision: 'duplicate',
                requestedAt: 1,
                updatedAt: 1,
                intent: null,
                authorization: null,
              }),
            }),
          )
          expect(collision.status).toBe('failed')
          // 同一客户端断线后可重新认证。伪造相同字段的连接没有登记。
          await expect(
            f.mcp.read({ ...f.caller }, auditId, signal),
          ).rejects.toThrow()
          const original = f.executor.execute(f.original(auditId, invocationId))
          await expect(async () => {
            for await (const _event of original.events) {
            }
          }).toThrow()
          await original.finished
          expect(f.count).toBe(1)
          expect(
            await f.mcp.read(f.connection('client-a'), auditId, signal),
          ).toEqual(proof)
          for (const caller of [
            f.connection('client-b'),
            f.connection('client-a', {
              profileId: 'other',
              subjectId: f.caller.session.subjectId,
            }),
            f.connection('client-a', {
              profileId: f.caller.session.profileId,
              subjectId: 'other',
            }),
          ]) {
            expect(await f.mcp.read(caller, auditId, signal)).toBeNull()
          }
          expect(
            await f.persistence.read(scope(host, 'read'), async (v) => [
              await v.toolInvocations.read(invocationId),
              await v.toolInvocations.readAudit?.({
                auditId,
                clientId: 'client-a',
              }),
              await v.toolInvocations.evidence(invocationId, 'revision'),
            ]),
          ).toEqual([null, null, null])
          f.denyRead()
          await expect(f.mcp.read(f.caller, auditId, signal)).rejects.toThrow()
          const db = new Database(path, { readonly: true })
          try {
            for (const table of [
              'harness_threads',
              'harness_turns',
              'harness_items',
              'harness_events',
              'harness_tool_approvals',
            ])
              expect(
                db.query(`SELECT COUNT(*) FROM ${table}`).values(),
              ).toEqual([[0]])
            expect(
              db
                .query(
                  'SELECT COUNT(*) FROM harness_tool_invocations WHERE thread_id IS NOT NULL OR turn_id IS NOT NULL',
                )
                .values(),
            ).toEqual([[0]])
          } finally {
            db.close()
          }
        } finally {
          await f.boot.shutdown(stop())
        }
        expect(() => f.invoke()).toThrow()
      })
    })
    test('要求审批及派发点撤权均保留失败结算，工具零执行', async () => {
      await withSqliteFile(async (path) => {
        const f = await externalFixture(path, composition, 'reject-host')
        try {
          await f.boot.start()
          f.revokeAtDispatch()
          const revoked = f.invoke()
          await revoked.run.finished
          expect(
            await f.mcp.read(f.caller, revoked.auditId, stop().signal),
          ).toMatchObject({
            snapshot: { status: 'failed', dispatch: 'not-dispatched' },
          })
          f.requireApproval()
          const approval = f.invoke()
          await approval.run.finished
          expect(
            await f.mcp.read(f.caller, approval.auditId, stop().signal),
          ).toMatchObject({
            snapshot: { status: 'failed', dispatch: 'not-dispatched' },
            evidence: { claimed: false },
          })
          expect(f.count).toBe(0)
        } finally {
          await f.boot.shutdown(stop())
        }
      })
    })
    test('关闭停止接纳并等待旧工具真正退出，再释放 SQLite 资格', async () => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>(),
          release = Promise.withResolvers<void>()
        const f = await externalFixture(path, composition, 'closing', {
          async onTool() {
            entered.resolve()
            await release.promise
          },
        })
        try {
          await f.boot.start()
          const call = f.invoke()
          await entered.promise
          expect(
            await f.boot.shutdown({ ...stop(), deadlineAt: Date.now() + 50 }),
          ).toMatchObject({ status: 'incomplete', reason: 'deadline' })
          expect(() => f.invoke()).toThrow()
          await expect(
            externalFixture(path, composition, 'next'),
          ).rejects.toThrow('已有 Host')
          release.resolve()
          await call.run.finished
          expect(await f.boot.shutdown(stop())).toMatchObject({
            status: 'stopped',
          })
        } finally {
          release.resolve()
          await f.boot.shutdown(stop())
        }
      })
    })
    test('接管后按原版本回读已经持久化的效果证据', async () => {
      await withSqliteFile(async (path) => {
        const first = await externalFixture(
          path,
          composition,
          'original-host',
          {
            invalidOutput: true,
          },
        )
        const signal = stop().signal
        const original = await (async () => {
          try {
            await first.boot.start()
            const { auditId, run } = first.invoke()
            await run.finished
            const record = await first.mcp.read(first.caller, auditId, signal)
            if (!record) throw new Error('缺少原派发记录')
            expect(record).toMatchObject({
              snapshot: { status: 'dispatched' },
              evidence: {
                claimed: true,
                observation: {
                  dispatch: 'dispatched',
                  observedStatus: 'succeeded',
                  effects: { coverage: 'complete', resources: [] },
                },
              },
            })
            expect(first.count).toBe(1)
            return { auditId, record }
          } finally {
            await first.boot.shutdown(stop())
          }
        })()
        const next = await externalFixture(path, composition, 'next-host')
        try {
          await next.boot.start()
          const lookup = (revision?: string) =>
            next.mcp.read(next.caller, original.auditId, signal, revision)
          const recovered = await lookup()
          if (!recovered) throw new Error('缺少恢复后的审计')
          expect(recovered).toMatchObject({
            hostEpoch: 'original-host',
            snapshot: { status: 'indeterminate', dispatch: 'dispatched' },
            evidenceRevision: original.record.snapshot.revision,
            evidence: original.record.evidence,
          })
          expect(recovered.snapshot.revision).not.toBe(
            recovered.evidenceRevision,
          )
          expect(await lookup(recovered.evidenceRevision)).toEqual(recovered)
          expect(
            (await lookup(recovered.snapshot.revision))?.evidence?.observation,
          ).toBeNull()
          expect(next.count).toBe(0)
        } finally {
          await next.boot.shutdown(stop())
        }
      })
    })
    for (const boundary of ['after-claim', 'before-result'] as const)
      test(`${boundary} 硬退出，按原引用回读未知结局且零重派`, async () => {
        await withSqliteFile(async (path) => {
          await killSqliteHostAt(child, boundary, path, composition)
          const { auditId, invocationId } = JSON.parse(
            readFileSync(`${path}.reference`, 'utf8'),
          )
          await expect(
            externalFixture(path, composition, 'next-host'),
          ).rejects.toThrow('已有 Host')
          const f = await externalFixture(path, composition, 'next-host', {
            verifyPreviousHost: async () => true,
          })
          try {
            await f.boot.start()
            const audit = await f.mcp.read(f.caller, auditId, stop().signal)
            expect(audit).toMatchObject({
              hostEpoch: 'old-external-host',
              snapshot: {
                status: 'indeterminate',
                invocationId,
                dispatch: boundary === 'after-claim' ? 'unknown' : 'dispatched',
                intent: { context: { hostEpoch: 'old-external-host' } },
              },
              evidence: { claimed: true },
            })
            const duplicate = f.executor.execute(
              f.original(auditId, invocationId),
            )
            await expect(async () => {
              for await (const _event of duplicate.events) {
              }
            }).toThrow()
            await duplicate.finished
            expect(await f.mcp.read(f.caller, auditId, stop().signal)).toEqual(
              audit,
            )
            expect(f.count).toBe(0)
            expect(
              existsSync(`${path}.calls`)
                ? readFileSync(`${path}.calls`, 'utf8')
                : '',
            ).toBe(boundary === 'after-claim' ? '' : '1')
          } finally {
            await f.boot.shutdown(stop())
          }
        })
      }, 20000)
  },
)
