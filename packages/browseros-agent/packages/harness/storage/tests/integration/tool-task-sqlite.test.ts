import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import type { TurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import {
  caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import {
  createToolThread,
  toolTaskFixture,
  toolTasks,
  waitForValue,
} from '../fixtures/tool-task'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-tool-task-crash-child.ts',
)
const compositions = {
  static: createCoreBootstrap,
  cordis: createPluginBootstrap,
}

function readDatabase<T>(path: string, read: (db: Database) => T) {
  const db = new Database(path, { readonly: true })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function shutdown(boot: CoreBootstrap) {
  return boot.shutdown({
    signal: AbortSignal.timeout(5_000),
    deadlineAt: Date.now() + 5_000,
  })
}

function readTurn(
  boot: CoreBootstrap,
  host: string,
  { threadId, turnId }: { threadId: string; turnId: string },
) {
  return boot.facade
    .readTurn(caller(host), { threadId, turnId })
    .then(requireSuccess)
}

function waitForTurn(
  boot: CoreBootstrap,
  host: string,
  target: Parameters<typeof readTurn>[2],
  status: TurnStatus,
) {
  return waitForValue(async () => {
    const { turn } = await readTurn(boot, host, target)
    return turn.status === status ? turn : undefined
  })
}

const invocations = (path: string) =>
  readDatabase(path, (db) =>
    db
      .query<
        {
          source: string
          dispatch_claimed: number
          snapshot_json: string
        },
        []
      >(
        'SELECT source, dispatch_claimed, snapshot_json FROM harness_tool_invocations',
      )
      .all(),
  )

describe.each(['static', 'cordis'] as const)(
  '%s 单工具 ToolTask',
  (composition) => {
    const bootstrap = compositions[composition]
    const host = 'tool-task-owner'

    test('单次派发、零模型请求、重复提交返回原凭据', () =>
      withSqliteFile(async (path) => {
        const fixture = toolTaskFixture(path, host)
        const boot = await bootstrap(fixture.options)
        try {
          await boot.start()
          const threadId = await createToolThread(boot, host)
          const budget = { maxToolCalls: 1, maxSteps: 0, maxModelAttempts: 0 }
          const request = {
            principal: caller(host).principal,
            threadId,
            clientRequestId: 'counter',
            tool: fixture.toolReference,
            arguments: 42,
            budget,
          }
          const publicRequest = {
            threadId,
            clientRequestId: request.clientRequestId,
            input: [
              {
                type: 'text' as const,
                text: `工具任务：${request.tool.toolName}`,
              },
            ],
            budget,
          }
          expect(
            await boot.facade.startTurn(caller(host), publicRequest),
          ).toMatchObject({
            ok: false,
            error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
          })
          const [first, second] = await Promise.all([
            toolTasks(boot).start(request),
            toolTasks(boot).start(request),
          ])
          const target = requireSuccess(first)
          expect(requireSuccess(second)).toEqual(target)
          await waitForTurn(boot, host, target, 'completed')
          expect(requireSuccess(await toolTasks(boot).start(request))).toEqual(
            target,
          )
          expect(
            await boot.facade.startTurn(caller(host), publicRequest),
          ).toMatchObject({
            ok: false,
            error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
          })
          for (const mismatch of [
            { arguments: 43 },
            { tool: { ...request.tool, revision: 'other' } },
            { budget: { ...budget, maxToolCalls: 0 } },
          ]) {
            expect(
              await toolTasks(boot).start({ ...request, ...mismatch }),
            ).toMatchObject({
              ok: false,
              error: { data: { code: 'REQUEST_ID_CONFLICT' } },
            })
          }
          expect(fixture.values).toEqual([42])
          expect(fixture.model.requests).toEqual([])
          const rows = invocations(path)
          expect(rows).toHaveLength(1)
          expect(rows[0]).toMatchObject({
            source: 'tool-task',
            dispatch_claimed: 1,
          })
          expect(JSON.parse(rows[0]?.snapshot_json ?? 'null')).toMatchObject({
            status: 'succeeded',
            origin: {
              source: 'tool-task',
              turn: { threadId, turnId: target.turnId },
            },
            tool: request.tool,
            output: { value: 42 },
          })
          const facts = readDatabase(path, (db) =>
            db
              .query<{ event_json: string }, []>(
                'SELECT event_json FROM harness_events ORDER BY seq',
              )
              .all()
              .map((row) => JSON.parse(row.event_json)),
          )
          const items = facts.filter((event) => event.type === 'item/created')
          expect(items.map((event) => event.payload.item.payload.type)).toEqual(
            ['user_message', 'tool_call'],
          )
          expect(items[0]?.payload.item.payload.content).toEqual(
            publicRequest.input,
          )
          expect(
            facts.filter((event) => event.type === 'turn/settled'),
          ).toHaveLength(1)
          expect(
            readDatabase(path, (db) =>
              db.query('SELECT 1 FROM harness_model_attempts').get(),
            ),
          ).toBeNull()
        } finally {
          expect(await shutdown(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['reject', 'approve_once'] as const)(
      '审批 %s 由原账本决定派发',
      (decision) =>
        withSqliteFile(async (path) => {
          const fixture = toolTaskFixture(path, host)
          const pending = Promise.withResolvers<Readonly<PendingApproval>>()
          const boot = await bootstrap({
            ...fixture.options,
            tools: {
              ...fixture.options.tools,
              notifyApproval(approval) {
                pending.resolve(approval)
                return undefined
              },
            },
          })
          try {
            await boot.start()
            const threadId = await createToolThread(boot, host)
            const receipt = requireSuccess(
              await toolTasks(boot).start({
                principal: caller(host).principal,
                threadId,
                clientRequestId: 'approval',
                tool: fixture.toolReference,
                arguments: 1,
              }),
            )
            const { approvalId, invocationId } = await pending.promise
            expect(fixture.values).toEqual([])
            const respond = boot.respondApproval
            if (!respond) throw new Error('审批 owner 未装配')
            requireSuccess(
              await respond(caller(host), {
                approvalId,
                invocationId,
                threadId,
                turnId: receipt.turnId,
                decision,
              }),
            )
            const accepted = decision === 'approve_once'
            const turn = await waitForTurn(
              boot,
              host,
              receipt,
              accepted ? 'completed' : 'failed',
            )
            if (!accepted) expect(turn.error?.code).toBe('approval-rejected')
            expect(fixture.values).toEqual(accepted ? [1] : [])
            expect(invocations(path)[0]?.dispatch_claimed).toBe(
              accepted ? 1 : 0,
            )
          } finally {
            expect(await shutdown(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
    )

    test('派发占用提交后撤权，不进入工具实现', () =>
      withSqliteFile(async (path) => {
        const fixture = toolTaskFixture(path, host)
        const tools = fixture.options.tools
        const boot = await bootstrap({
          ...fixture.options,
          tools: {
            ...tools,
            readCurrent: (request) =>
              invocations(path).some((row) => row.dispatch_claimed === 1)
                ? Promise.resolve(null)
                : tools.readCurrent(request),
          },
        })
        try {
          await boot.start()
          const receipt = requireSuccess(
            await toolTasks(boot).start({
              principal: caller(host).principal,
              threadId: await createToolThread(boot, host),
              clientRequestId: 'revocation',
              tool: fixture.toolReference,
              arguments: 2,
            }),
          )
          await waitForTurn(boot, host, receipt, 'failed')
          expect(fixture.values).toEqual([])
          const [row] = invocations(path)
          expect(row?.dispatch_claimed).toBe(1)
          expect(JSON.parse(row?.snapshot_json ?? 'null')).toMatchObject({
            status: 'failed',
            dispatch: 'not-dispatched',
          })
        } finally {
          expect(await shutdown(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test('取消等待工具退出并保留派发未知结果', () =>
      withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<AbortSignal>()
        const release = Promise.withResolvers<void>()
        const fixture = toolTaskFixture(path, host, {
          inputSchema: { type: 'integer' },
          async execute(_intent, signal) {
            entered.resolve(signal)
            await release.promise
            throw new Error('工具未能确认已派发操作的结果')
          },
        })
        const boot = await bootstrap(fixture.options)
        try {
          await boot.start()
          const receipt = requireSuccess(
            await toolTasks(boot).start({
              principal: caller(host).principal,
              threadId: await createToolThread(boot, host),
              clientRequestId: 'cancel',
              tool: fixture.toolReference,
              arguments: 2,
            }),
          )
          const signal = await entered.promise
          const { threadId, turnId } = receipt
          requireSuccess(
            await boot.facade.interruptTurn(caller(host), { threadId, turnId }),
          )
          await waitForValue(() => (signal.aborted ? true : undefined))
          expect((await readTurn(boot, host, receipt)).turn.status).toBe(
            'cancelling',
          )
          release.resolve()
          await waitForTurn(boot, host, receipt, 'cancelled')
          const rows = invocations(path)
          expect(rows).toHaveLength(1)
          expect(JSON.parse(rows[0]?.snapshot_json ?? 'null')).toMatchObject({
            status: 'indeterminate',
            dispatch: 'unknown',
          })
        } finally {
          release.resolve()
          expect(await shutdown(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test(
      '硬退出后以原接纳恢复 Turn，重试不重派占用调用',
      () =>
        withSqliteFile(async (path) => {
          const previous = composition === 'static' ? 'cordis' : 'static'
          await killSqliteHostAt(child, 'tool-task-dispatched', path, previous)
          const original = invocations(path)
          expect(original).toHaveLength(1)
          const row = original[0]
          if (!row) throw new Error('缺少原调用证据')
          const snapshot = JSON.parse(row.snapshot_json)
          const { threadId, turnId } = snapshot.origin.turn
          const fixture = toolTaskFixture(path, host)
          const recovery = createBootStartupRecovery({
            clock: fixture.options.core.clock,
            maxRecoveryFacts: 4,
            maxTargets: 1,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery({ admission }) {
              expect(admission.hostEpoch).toBe('tool-task-old')
              expect(admission.proposedExecution).toMatchObject({
                threadId,
                turnId,
              })
              expect(admission.toolTaskFingerprint).toMatch(/^[a-f0-9]{64}$/)
              expect(invocations(path)).toEqual(original)
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...fixture.options,
            storage: {
              ...fixture.options.storage,
              async verifyPreviousHost(old) {
                return (
                  old.hostEpoch === 'tool-task-old' && old.generation === 1n
                )
              },
            },
            core: {
              ...fixture.options.core,
              checkStartup: recovery.checkStartup,
            },
          })
          try {
            await boot.start()
            expect(
              (await readTurn(boot, host, { threadId, turnId })).turn.status,
            ).toBe('interrupted')
            expect(
              requireSuccess(
                await toolTasks(boot).start({
                  principal: caller(host).principal,
                  threadId,
                  clientRequestId: 'original-tool-task',
                  tool: snapshot.tool,
                  arguments: 2,
                }),
              ).turnId,
            ).toBe(turnId)
            expect(invocations(path)).toEqual(original)
            expect(
              readDatabase(path, (db) =>
                db.query('SELECT 1 FROM harness_tool_observations').get(),
              ),
            ).toBeNull()
            expect(fixture.values).toEqual([])
            expect(fixture.model.requests).toEqual([])
          } finally {
            expect(await shutdown(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
      30_000,
    )
  },
)
