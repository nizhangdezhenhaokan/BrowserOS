import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { ledger } from '../acceptance/sidebar-thread-history'
import {
  openFixture,
  seedAgentExecutions,
  terminal,
  until,
} from '../fixtures/agent-execution'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import {
  ACP_FIXTURE_SESSION,
  ACP_FIXTURE_STDERR,
} from '../fixtures/stdio-acp-agent'

const projection = {
  agentDefinitionId: 'stdio-acp',
  agentRevision: '1',
  preset: { presetId: 'stdio-acp', revision: 'preset-acp-1' },
  driver: 'acp',
  acpRevision: 'acp-1',
  capabilities: {
    interrupt: true,
    resume: false,
    steer: false,
    approvalBridge: false,
    contextInspection: 'opaque',
  },
} as const
const method = 'agent/execution/read'
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 真实 ACP 两次单轮交接，精确定位已离槽的原配置，当前目录无 ACP 驱动仍可只读核对`,
    () =>
      withSqliteFile(async (path) => {
        const fixture = await seedAgentExecutions(path, composition)
        const { threadId, original, next } = fixture
        fixture.check()
        expect(owner(path)).toBeNull()
        const before = ledger(path)
        expect(before).toMatchObject({
          threads: 1,
          turns: 2,
          models: 0,
          tools: 0,
        })
        const host = startProduct(composition, prepare(path, undefined))
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect()
          const b = await host.connect()
          const { throughSeq } = await a.result('thread/read', { threadId })
          const active = await a.result('thread/turn/locate', {
            threadId,
            throughSeq,
          })
          expect(active.reference?.turnId).toBe(next.turnId)
          const previous = await b.result('thread/turn/locate', {
            threadId,
            throughSeq: next.acceptedSeq - 1,
          })
          expect(previous.reference?.turnId).toBe(original.turnId)
          const read = async (wire: typeof a, target: typeof original) => {
            const { turnId, acceptedSeq } = target
            const params = {
              threadId,
              turnId,
              acceptedSeq,
              throughSeq: acceptedSeq,
            }
            expect(
              await wire.result('thread/turn/read', {
                threadId,
                turnId,
                throughSeq,
              }),
            ).toMatchObject({ status: 'completed', acceptedSeq, throughSeq })
            const value = await wire.result(method, params)
            expect(value).toEqual({
              ...params,
              throughSeq,
              execution: projection,
            })
            for (const secret of [
              ACP_FIXTURE_SESSION,
              ACP_FIXTURE_STDERR,
              'fixture-acp-command',
              'stdio-agent',
              'HARNESS_FIXTURE_ACP_MODE',
              'ACP 第一段',
              path,
            ]) {
              expect(JSON.stringify(value)).not.toContain(secret)
            }
            for (const change of [
              { threadId: 'other' },
              { throughSeq: throughSeq + 1 },
              { acceptedSeq: acceptedSeq + 1, throughSeq },
              {
                turnId:
                  turnId === original.turnId ? next.turnId : original.turnId,
                throughSeq,
              },
            ]) {
              expect(
                (await wire.call(method, { ...params, ...change })).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
            }
            const denied = await wire.call('turn/interrupt', {
              threadId,
              turnId,
            })
            expect(denied.error.data).toMatchObject({
              code: 'PERMISSION_DENIED',
            })
          }
          await Promise.all([read(a, original), read(b, next)])
          expect(ledger(path)).toEqual(before)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        for (const binding of [
          { ...profileBinding, profileId: 'other-profile' },
          { ...profileBinding, subjectId: 'other-subject' },
        ]) {
          const denied = startProduct(
            composition,
            prepare(path, undefined, undefined, undefined, undefined, binding),
          )
          try {
            await denied.request(HOST_IPC_HANDSHAKE_METHOD, denied.handshake)
            const wire = await denied.connect()
            const { turnId, acceptedSeq } = original
            expect(
              (
                await wire.call(method, {
                  threadId,
                  turnId,
                  acceptedSeq,
                  throughSeq: acceptedSeq,
                })
              ).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          } finally {
            await denied.close()
          }
          expect(owner(path)).toBeNull()
        }
        expect(ledger(path)).toEqual(before)
        fixture.check()
      }),
    45_000,
  )

  for (const mode of ['crash', 'prompt-hang'] as const)
    test(
      `${composition} ACP ${mode} 只读回查不重启进程、不重复提示或取消`,
      () =>
        withSqliteFile(async (path) => {
          const fixture = await openFixture(path, composition, mode)
          const cancelled = mode === 'prompt-hang'
          const state = await (async () => {
            try {
              const target = await fixture.start()
              if (cancelled) {
                await until(() =>
                  fixture.trace().find((t) => t.event === 'permission'),
                )
                await fixture.owner.result('turn/interrupt', {
                  threadId: target.threadId,
                  turnId: target.turnId,
                })
                await until(() =>
                  fixture.trace().find((t) => t.event === 'stdin-eof'),
                )
                fixture.release()
              }
              return await terminal(fixture, target)
            } finally {
              await fixture.close()
            }
          })()
          expect(state.status).toBe(cancelled ? 'cancelled' : 'interrupted')
          const trace = fixture.trace()
          const pid = trace.find((t) => t.event === 'spawn')?.data
          assert(typeof pid === 'number')
          assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
          const before = ledger(path)
          const host = startProduct(composition, prepare(path, undefined))
          try {
            await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
            const wire = await host.connect()
            const { threadId, turnId, acceptedSeq } = state
            const target = { threadId, turnId, throughSeq: acceptedSeq }
            expect(
              (await wire.result(method, { ...target, acceptedSeq })).execution,
            ).toEqual(projection)
            expect((await wire.result('thread/turn/read', target)).status).toBe(
              state.status,
            )
          } finally {
            await host.close()
          }
          expect(owner(path)).toBeNull()
          expect(fixture.trace()).toEqual(trace)
          expect(ledger(path)).toEqual(before)
        }),
      30_000,
    )
}
