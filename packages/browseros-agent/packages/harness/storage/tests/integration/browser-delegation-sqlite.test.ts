import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import type { BrowserTabBackend } from '@browseros/harness-browser/api'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { openDelegateFixture } from '../fixtures/delegate-agent'
import { readPresetTurn } from '../fixtures/preset'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

type Fixture = Awaited<ReturnType<typeof openDelegateFixture>>
type Target = { threadId: string; turnId: string }
const crashScript = fileURLToPath(
  new URL('../fixtures/sqlite-delegate-agent-crash-child.ts', import.meta.url),
)

async function until<T>(read: () => Promise<T | undefined>) {
  const signal = AbortSignal.timeout(6500)
  for (;;) {
    signal.throwIfAborted()
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(5)
  }
}

async function terminal({ wire }: Fixture, target: Target) {
  return until(async () => {
    const { turn } = await wire.result('turn/read', target)
    return isTerminalTurnStatus(turn.status) ? turn : undefined
  })
}

function grantedTab(fixture: Fixture) {
  assert(fixture.tab, '缺少 Browser Tab 授予')
  return fixture.tab
}

/** 第二条连接只读取真正已提交的父子和工具账本。 */
function facts(path: string) {
  using db = new Database(path, { readonly: true })
  return {
    children: db
      .query<Target, []>(`
      SELECT child_thread_id AS threadId, child_turn_id AS turnId
      FROM harness_delegations
    `)
      .all(),
    calls: db
      .query<
        {
          tool: string
          resources: string | null
          resourceScopeId: string | null
          status: string
          claimed: number
        },
        []
      >(`
      SELECT json_extract(snapshot_json, '$.tool.toolName') AS tool,
        json_extract(snapshot_json, '$.intent.resources') AS resources,
        json_extract(snapshot_json, '$.intent.context.resources.scopeId') AS resourceScopeId,
        json_extract(snapshot_json, '$.status') AS status,
        dispatch_claimed AS claimed FROM harness_tool_invocations
    `)
      .all(),
  }
}

function observedBackend(
  onSnapshot?: (signal: AbortSignal) => Promise<void>,
  onClose?: () => Promise<void>,
) {
  const actions: string[] = []
  const backend: BrowserTabBackend = {
    async openTab(target) {
      actions.push(`open:${target}`)
      return {
        async snapshot(_maxBytes, signal) {
          actions.push('snapshot')
          await onSnapshot?.(signal)
          actions.push('snapshot-exit')
          return 'heading Authorized browser evidence'
        },
        async close() {
          actions.push('close')
          await onClose?.()
          actions.push('released')
        },
      }
    },
  }
  return { actions, backend }
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 原审批后取得单 Tab，真实子工具退出释放后才结算`, async () => {
    await withSqliteFile(async (path) => {
      const { backend, actions } = observedBackend()
      const fixture = await openDelegateFixture(
        path,
        composition,
        'approval',
        undefined,
        { backend },
      )
      try {
        expect(actions).toEqual([])
        const parent = await fixture.start()
        const approval = await until(async () => {
          const { events } = await fixture.wire.result('events/read', {
            threadId: parent.threadId,
            afterSeq: 0,
          })
          return events.find((event) => event.type === 'approval/requested')
            ?.payload.approval
        })
        expect(facts(path).children).toEqual([])
        expect(actions).toEqual([])
        await fixture.wire.result('approval/respond', {
          ...parent,
          approvalId: approval.approvalId,
          invocationId: approval.invocationId,
          decision: 'approve_once',
        })
        expect((await terminal(fixture, parent)).status).toBe('completed')
        expect(actions).toEqual([
          'open:authorized-tab',
          'snapshot',
          'snapshot-exit',
          'close',
          'released',
        ])
        const { children, calls } = facts(path)
        expect(children).toHaveLength(1)
        const [childTarget] = children
        assert(childTarget, '缺少 Browser 子接纳')
        expect((await terminal(fixture, childTarget)).status).toBe('completed')
        const root = readPresetTurn(path, parent.turnId)
        const child = readPresetTurn(path, childTarget.turnId)
        expect(root.requests[0]?.input.tools.map(({ name }) => name)).toEqual([
          'delegate_agent',
        ])
        expect(child.requests[0]?.input.tools.map(({ name }) => name)).toEqual([
          'snapshot',
        ])
        expect(JSON.stringify(child.requests[1]?.input.messages)).toContain(
          'Authorized browser evidence',
        )
        expect(JSON.stringify(child.requests[1]?.input.messages)).toContain(
          'UNTRUSTED_PAGE_CONTENT',
        )
        const { reference } = grantedTab(fixture)
        expect(child.admission.context.execution.agentInstanceId).not.toBe(
          root.admission.context.execution.agentInstanceId,
        )
        expect(child.admission.context.authorization.readOnly).toBe(true)
        expect(calls).toHaveLength(2)
        for (const { claimed, status, resources } of calls) {
          expect({ claimed, status, resources }).toEqual({
            status: 'succeeded',
            claimed: 1,
            resources: JSON.stringify([reference]),
          })
        }
        expect(
          calls.find(({ tool }) => tool === 'snapshot')?.resourceScopeId,
        ).toBe(`browser:${child.admission.context.execution.agentInstanceId}`)
        expect(
          new Set(calls.map(({ resourceScopeId }) => resourceScopeId)).size,
        ).toBe(2)
        const { events } = await fixture.wire.result('events/read', {
          threadId: parent.threadId,
          afterSeq: 0,
        })
        expect(
          events.filter(({ type }) => type === 'delegation/settled'),
        ).toHaveLength(1)
      } finally {
        await fixture.close()
      }
    })
  }, 20_000)

  test(`${composition} 已接纳后撤销原授予，子模型和 Tab 后端均未启动`, async () => {
    await withSqliteFile(async (path) => {
      const preparing = Promise.withResolvers<void>()
      const proceed = Promise.withResolvers<void>()
      const { backend, actions } = observedBackend()
      const fixture = await openDelegateFixture(
        path,
        composition,
        'completed',
        undefined,
        {
          backend,
          beforeChildDispatch: () => {
            preparing.resolve()
            return proceed.promise
          },
        },
      )
      try {
        const parent = await fixture.start()
        await preparing.promise
        const [child] = facts(path).children
        assert(child, '缺少 Browser 子接纳')
        grantedTab(fixture).revoke()
        proceed.resolve()
        expect((await terminal(fixture, child)).status).toBe('failed')
        await terminal(fixture, parent)
        expect(readPresetTurn(path, child.turnId).requests).toEqual([])
        expect(actions).toEqual([])
      } finally {
        proceed.resolve()
        await fixture.close()
      }
    })
  }, 20_000)

  test.each(['foreign', 'denied-resource', 'page-argument'] as const)(
    `${composition} 拒绝 %s 且后端不执行快照`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const { backend, actions } = observedBackend()
        const fixture = await openDelegateFixture(
          path,
          composition,
          'completed',
          undefined,
          {
            backend,
            otherProfile: mode === 'foreign',
            denyTabResource: mode === 'denied-resource',
            ...(mode === 'page-argument'
              ? { snapshotArguments: '{"page":42}' }
              : {}),
          },
        )
        try {
          const parent = await fixture.start()
          await terminal(fixture, parent)
          const { calls, children } = facts(path)
          if (mode === 'foreign') {
            expect(
              readPresetTurn(path, parent.turnId).requests[0]?.input.tools,
            ).toEqual([])
            expect(children).toHaveLength(0)
            expect(actions).toEqual([])
          } else if (mode === 'denied-resource') {
            expect(children).toHaveLength(0)
            expect(calls).toHaveLength(1)
            expect(calls[0]).toMatchObject({ status: 'failed', claimed: 0 })
            expect(actions).toEqual([])
          } else {
            expect(children).toHaveLength(1)
            expect(calls.find(({ tool }) => tool === 'snapshot')).toMatchObject(
              { status: 'failed', claimed: 0 },
            )
            expect(actions).toEqual([
              'open:authorized-tab',
              'close',
              'released',
            ])
          }
        } finally {
          await fixture.close()
        }
      })
    },
    20_000,
  )

  test.each(['interrupt', 'revoke'] as const)(
    `${composition} %s 撤销调用并等待实际读退出与释放确认`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const cancelled = Promise.withResolvers<void>()
        const exit = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const closing = Promise.withResolvers<void>()
        const { backend, actions } = observedBackend(
          async (signal) => {
            signal.addEventListener('abort', () => cancelled.resolve(), {
              once: true,
            })
            entered.resolve()
            await exit.promise
          },
          async () => {
            closing.resolve()
            await release.promise
          },
        )
        const fixture = await openDelegateFixture(
          path,
          composition,
          'completed',
          undefined,
          { backend },
        )
        try {
          const parent = await fixture.start()
          await entered.promise
          const [child] = facts(path).children
          assert(child, '缺少 Browser 子接纳')
          if (mode === 'interrupt')
            await fixture.wire.result('turn/interrupt', parent)
          else grantedTab(fixture).revoke()
          await cancelled.promise
          expect(actions).toEqual(['open:authorized-tab', 'snapshot'])
          expect(
            isTerminalTurnStatus(
              (await fixture.wire.result('turn/read', child)).turn.status,
            ),
          ).toBe(false)
          exit.resolve()
          await closing.promise
          for (const target of [parent, child])
            expect(
              isTerminalTurnStatus(
                (await fixture.wire.result('turn/read', target)).turn.status,
              ),
            ).toBe(false)
          release.resolve()
          expect((await terminal(fixture, child)).status).toBe(
            mode === 'interrupt' ? 'cancelled' : 'failed',
          )
          await terminal(fixture, parent)
          expect(actions).toEqual([
            'open:authorized-tab',
            'snapshot',
            'snapshot-exit',
            'close',
            'released',
          ])
          expect(readPresetTurn(path, child.turnId).requests).toHaveLength(1)
        } finally {
          exit.resolve()
          release.resolve()
          await fixture.close()
        }
      })
    },
    20_000,
  )

  test.each([
    'browser-admission-unconfirmed',
    'browser-snapshot-running',
  ] as const)(
    `${composition} %s 只核对原执行，接管后不取得旧租约`,
    async (boundary) => {
      await withSqliteFile(async (path) => {
        await killSqliteHostAt(crashScript, boundary, path, composition)
        const { children, calls } = facts(path)
        expect(children).toHaveLength(1)
        const [child] = children
        assert(child, '缺少 Browser 子接纳')
        const snapshots = calls.filter(({ tool }) => tool === 'snapshot')
        expect(snapshots).toHaveLength(
          boundary === 'browser-snapshot-running' ? 1 : 0,
        )
        if (snapshots.length) expect(snapshots[0]?.claimed).toBe(1)

        const { backend, actions } = observedBackend()
        const fixture = await openDelegateFixture(
          path,
          composition,
          'completed',
          'browser-new',
          {
            backend,
            previousHost: 'browser-old',
          },
        )
        try {
          expect((await terminal(fixture, child)).status).toBe('interrupted')
          expect(facts(path).children).toEqual(children)
          expect(fixture.model.requests).toEqual([])
          expect(actions).toEqual([])
          using db = new Database(path, { readonly: true })
          expect(
            db
              .query(`
            SELECT COUNT(*) AS n FROM harness_events
            WHERE json_extract(event_json, '$.type') = 'delegation/settled'
          `)
              .get(),
          ).toEqual({ n: 1 })
        } finally {
          await fixture.close()
        }
      })
    },
    25_000,
  )
}
