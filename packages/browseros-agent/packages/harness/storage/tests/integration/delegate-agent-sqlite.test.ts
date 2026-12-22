/** 正式 Client 经真实双装配和 SQLite 执行产品委派工具。 */
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { DELEGATE_AGENT } from '../../../core/src/tools/delegate-agent'
import { ledger } from '../acceptance/sidebar-thread-history'
import {
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { openDelegateFixture } from '../fixtures/delegate-agent'
import { openDelegationFixture, shutdown } from '../fixtures/local-delegation'
import { owner, prepare, startProduct } from '../fixtures/native-expert-host'
import { readPresetTurn } from '../fixtures/preset'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import type { connectWire } from '../fixtures/wire-client'

type Wire = ReturnType<typeof connectWire>
const crashScript = fileURLToPath(
  new URL('../fixtures/sqlite-delegate-agent-crash-child.ts', import.meta.url),
)
/** 先完成实际 SQLite COMMIT，再丢弃首次委派结算确认。 */
function loseSettlementAcknowledgement() {
  const query = Database.prototype.query
  let lost = false
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql !== 'COMMIT' ||
      lost ||
      !this.inTransaction ||
      !query
        .call(
          this,
          "SELECT 1 FROM harness_events WHERE json_extract(event_json, '$.type') = 'delegation/settled' LIMIT 1",
        )
        .get()
    )
      return statement
    const original = statement.run
    statement.run = (...args) => {
      statement.run = original
      const result = original.apply(statement, args)
      lost = true
      throw new Error(`模拟 SQLite 已提交但委派结算确认丢失 ${result.changes}`)
    }
    return statement
  } as typeof query
  return {
    lost: () => lost,
    dispose() {
      Database.prototype.query = query
    },
  }
}

function evidence(path: string) {
  using db = new Database(path, { readonly: true })
  return {
    children: db
      .query<{ threadId: string; turnId: string; invocationId: string }, []>(`
      SELECT child_thread_id AS threadId, child_turn_id AS turnId, parent_invocation_id AS invocationId
      FROM harness_delegations
    `)
      .all(),
    parentTool: db
      .query<{ status: string; output: string | null; claimed: number }, []>(`
      SELECT json_extract(snapshot_json, '$.status') AS status,
        json_extract(snapshot_json, '$.output') AS output, dispatch_claimed AS claimed
      FROM harness_tool_invocations
    `)
      .get(),
  }
}

async function waitTurn(
  wire: Wire,
  target: { threadId: string; turnId: string },
) {
  const signal = AbortSignal.timeout(7000)
  for (;;) {
    signal.throwIfAborted()
    const { turn } = await wire.result('turn/read', target)
    if (isTerminalTurnStatus(turn.status)) return turn
    await Bun.sleep(5)
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 原工具等待子终态，丢失结算确认后只读核对并继续父模型`, async () => {
    await withSqliteFile(async (path) => {
      const fixture = await openDelegateFixture(path, composition, 'completed')
      const fault = loseSettlementAcknowledgement()
      try {
        const parent = await fixture.start()
        expect(await waitTurn(fixture.wire, parent)).toMatchObject({
          status: 'completed',
        })
        expect(fault.lost()).toBe(true)
        const { children, parentTool } = evidence(path)
        expect(children).toHaveLength(1)
        const child = children[0]
        if (!child) throw new Error('未接纳 Browser')
        const { events } = await fixture.wire.result('events/read', {
          threadId: parent.threadId,
          afterSeq: 0,
        })
        const settled = events.filter(
          (event) => event.type === 'delegation/settled',
        )
        expect(settled).toHaveLength(1)
        expect(settled[0]?.payload).toMatchObject({
          invocationId: child.invocationId,
          delegation: { childTurnId: child.turnId },
          status: 'completed',
          summary: '第 1 步',
        })
        expect(parentTool).toMatchObject({ status: 'succeeded', claimed: 1 })
        const childRead = readPresetTurn(path, child.turnId)
        expect(childRead.admission.configuration.agent.agentDefinitionId).toBe(
          'browser',
        )
        expect(childRead.admission.context.budget.limits.maxToolCalls).toBe(0)
        expect(childRead.requests[0]?.input.tools).toEqual([])
        expect(JSON.stringify(childRead.requests[0]?.input.messages)).toContain(
          'https://example.test/',
        )
        const root = readPresetTurn(path, parent.turnId)
        expect(root.requests).toHaveLength(2)
        expect(root.requests[0]?.input.tools.map(({ name }) => name)).toEqual([
          DELEGATE_AGENT,
        ])
        expect(
          root.requests[1]?.input.messages.find(({ role }) => role === 'tool'),
        ).toMatchObject({
          role: 'tool',
          content: [
            {
              type: 'text',
              text: expect.stringContaining('"summary":"第 1 步"'),
            },
          ],
        })
        expect(fixture.model.requests).toHaveLength(3)
      } finally {
        fault.dispose()
        await fixture.close()
      }
      const child = evidence(path).children[0]
      if (!child) throw new Error('缺少真实子委派')
      const before = ledger(path)
      const product = startProduct(composition, prepare(path, undefined))
      try {
        await product.request(HOST_IPC_HANDSHAKE_METHOD, product.handshake)
        const wire = await product.connect()
        const { context, receipt } = readPresetTurn(
          path,
          child.turnId,
        ).admission
        const { threadId, turnId, acceptedSeq } = receipt
        expect(context.lineage.type).not.toBe('root')
        expect(
          (
            await wire.call('agent/execution/read', {
              threadId,
              turnId,
              acceptedSeq,
              throughSeq: acceptedSeq,
            })
          ).error.data,
        ).toMatchObject({ code: 'STALE_RESOURCE' })
        const roots = await wire.result('thread/list', {})
        expect(roots.items).toHaveLength(1)
        const [root] = roots.items
        if (!root) throw new Error('缺少原根')
        const { throughSeq } = await wire.result('thread/read', {
          threadId: root.threadId,
        })
        const { reference } = await wire.result('thread/turn/locate', {
          threadId: root.threadId,
          throughSeq,
        })
        if (!reference) throw new Error('缺少父接纳')
        const config = await wire.result('agent/execution/read', {
          ...reference,
          throughSeq,
        })
        expect(config.execution).toMatchObject({
          agentDefinitionId: 'orchestrator',
          driver: 'native-loop',
        })
        expect(JSON.stringify(config)).not.toContain(child.invocationId)
        expect(JSON.stringify(config)).not.toContain(child.threadId)
      } finally {
        await product.close()
      }
      expect(owner(path)).toBeNull()
      expect(ledger(path)).toEqual(before)
    })
  }, 20_000)

  test.each(['cancelled', 'deadline'] as const)(
    `${composition} %s 传递至原子执行并监督退出`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const fixture = await openDelegateFixture(path, composition, mode)
        try {
          const parent = await fixture.start()
          await fixture.entered.promise
          if (mode === 'cancelled')
            await fixture.wire.result('turn/interrupt', parent)
          await fixture.cancelled.promise
          const child = evidence(path).children[0]
          if (!child) throw new Error('缺少取消目标')
          expect(
            isTerminalTurnStatus(
              (await fixture.wire.result('turn/read', parent)).turn.status,
            ),
          ).toBe(false)
          fixture.release.resolve()
          expect(
            await waitTurn(fixture.wire, {
              threadId: child.threadId,
              turnId: child.turnId,
            }),
          ).toMatchObject({
            status: expect.stringMatching(/^(cancelled|failed)$/),
          })
          const parentTurn = await waitTurn(fixture.wire, parent)
          if (mode === 'cancelled') expect(parentTurn.status).toBe('cancelled')
          const { events } = await fixture.wire.result('events/read', {
            threadId: parent.threadId,
            afterSeq: 0,
          })
          expect(
            events.filter((event) => event.type === 'delegation/settled'),
          ).toHaveLength(1)
        } finally {
          await fixture.close()
        }
      })
    },
    20_000,
  )

  test.each(['budget', 'denied'] as const)(
    `${composition} %s 拒绝时无子接纳`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const fixture = await openDelegateFixture(path, composition, mode)
        try {
          const parent = await fixture.start()
          expect(await waitTurn(fixture.wire, parent)).toMatchObject({
            status: 'completed',
          })
          expect(evidence(path).children).toEqual([])
          expect(evidence(path).parentTool).toMatchObject({
            status: 'failed',
            claimed: mode === 'budget' ? 1 : 0,
          })
        } finally {
          await fixture.close()
        }
      })
    },
    20_000,
  )

  test(`${composition} 原工具审批提交前没有子接纳`, async () => {
    await withSqliteFile(async (path) => {
      const fixture = await openDelegateFixture(path, composition, 'approval')
      try {
        const parent = await fixture.start()
        const wait = AbortSignal.timeout(4000)
        for (;;) {
          wait.throwIfAborted()
          const { events } = await fixture.wire.result('events/read', {
            threadId: parent.threadId,
            afterSeq: 0,
          })
          const event = events.find(
            (fact) => fact.type === 'approval/requested',
          )
          if (event) {
            expect(evidence(path).children).toEqual([])
            const { approvalId, invocationId } = event.payload.approval
            await fixture.wire.result('approval/respond', {
              ...parent,
              approvalId,
              invocationId,
              decision: 'approve_once',
            })
            break
          }
          await Bun.sleep(5)
        }
        expect(await waitTurn(fixture.wire, parent)).toMatchObject({
          status: 'completed',
        })
        expect(evidence(path).children).toHaveLength(1)
      } finally {
        await fixture.close()
      }
    })
  }, 20_000)

  test.each(['failed', 'bounded'] as const)(
    `${composition} %s 子结果保留状态和原子身份`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const fixture = await openDelegateFixture(path, composition, mode)
        try {
          const parent = await fixture.start()
          expect(await waitTurn(fixture.wire, parent)).toMatchObject({
            status: 'completed',
          })
          const { children, parentTool } = evidence(path)
          expect(children).toHaveLength(1)
          const raw = parentTool?.output
          if (!raw) throw new Error('缺少原工具输出')
          const output = JSON.parse(raw)
          const status = mode === 'failed' ? 'failed' : 'completed'
          expect(output.value).toMatchObject({
            childTurnId: children[0]?.turnId,
            status,
          })
          expect(readPresetTurn(path, parent.turnId).requests).toHaveLength(2)
          if (mode === 'bounded') {
            expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(900)
            expect(output.value.unresolved).toContain(
              '工具结果摘要已按字节上限裁剪',
            )
            expect(output.value.summary).not.toContain('\uFFFD')
          } else {
            expect(parentTool?.status).toBe('failed')
            expect(output.value.error).toMatchObject({
              code: 'native-loop-model-unavailable',
            })
          }
        } finally {
          await fixture.close()
        }
      })
    },
    20_000,
  )

  test(`${composition} 独立 Host 硬退出后按原子终态幂等补记委派结果`, async () => {
    await withSqliteFile(async (path) => {
      await killSqliteHostAt(
        crashScript,
        'delegate-agent-running',
        path,
        composition,
      )
      const original = evidence(path)
      expect(original.children).toHaveLength(1)
      const currentHost = 'delegate-product-recovery'
      const recovery = createBootStartupRecovery({
        clock: { now: Date.now },
        maxTargets: 3,
        maxRecoveryFacts: 10,
        async resolveScope() {
          return scope(currentHost, 'write')
        },
        async verifyRecovery({ admission }) {
          expect(admission.hostEpoch).toBe('delegate-product-old')
          return { ok: true, value: null }
        },
      })
      const fixture = await openDelegationFixture(
        path,
        composition,
        currentHost,
        {
          async tool() {
            throw new Error('恢复不得再次派发')
          },
          startup: recovery.checkStartup,
          async verifyPreviousHost(previous) {
            return previous.hostEpoch === 'delegate-product-old'
          },
        },
      )
      try {
        using db = new Database(path, { readonly: true })
        const result = db
          .query<{ event_json: string }, []>(`
          SELECT event_json FROM harness_events WHERE json_extract(event_json, '$.type') = 'delegation/settled'
        `)
          .all()
        expect(result).toHaveLength(1)
        const fact = JSON.parse(result[0]?.event_json ?? 'null')
        const child = original.children[0]
        if (!child) throw new Error('缺少原子执行')
        expect(fact).toMatchObject({
          payload: {
            status: 'interrupted',
            invocationId: child.invocationId,
            delegation: { childTurnId: child.turnId },
            summary: '',
          },
        })
        const parent = { threadId: fact.threadId, turnId: fact.turnId }
        const same = await fixture.boot.reconcileLocalDelegation(fixture.who, {
          ...parent,
          invocationId: child.invocationId,
        })
        expect(same).toMatchObject({
          status: 'confirmed',
          child: { turn: { turn: { status: 'interrupted' } } },
        })
        expect(
          requireSuccess(
            await fixture.boot.facade.readTurn(fixture.who, parent),
          ).turn.status,
        ).toBe('interrupted')
        expect(evidence(path).children).toEqual(original.children)
        expect(fixture.model.requests).toEqual([])
      } finally {
        expect((await fixture.boot.shutdown(shutdown())).status).toBe('stopped')
      }
    })
  }, 25_000)
}
