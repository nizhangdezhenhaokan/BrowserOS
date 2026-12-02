import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import type { RemoteTaskBinding } from '@browseros/harness-core-api/ports/expert-task'
import type { ToolInvocationSnapshot } from '@browseros/harness-core-api/ports/tool-executor'
import { EXPERT_TASK_TOOLS } from '@browseros/harness-experts/tools/expert-tasks'
import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  attachFixtureExperts,
  createExpertFixtureServer,
  expertId,
  readExpertBinding,
} from '../fixtures/expert-catalog'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const discoveryKey = 'private-discovery-key'
const taskKey = 'private-task-key'
const remoteTaskId = 'remote-task-id'
const remoteContextId = 'remote-context-id'
const signal = () => AbortSignal.timeout(8000)
const first = { expertId, text: '帮我总结报告' }
type Action = keyof typeof EXPERT_TASK_TOOLS
type Composition = 'static' | 'cordis'
type Rpc = {
  id: string
  jsonrpc: '2.0'
  method: 'SendMessage' | 'GetTask' | 'CancelTask'
  params: {
    id?: string
    tenant?: string
    message?: { messageId: string; parts: Array<{ text: string }> }
  }
}

function taskRows(db: Database): RemoteTaskBinding[] {
  return db
    .query<{ binding_json: string }, []>(
      'SELECT binding_json FROM harness_expert_tasks ORDER BY rowid',
    )
    .all()
    .map(({ binding_json }) => JSON.parse(binding_json))
}

function invocation(
  db: Database,
  turnId: string,
): ToolInvocationSnapshot | undefined {
  const row = db
    .query<{ snapshot_json: string }, [string]>(
      'SELECT snapshot_json FROM harness_tool_invocations WHERE turn_id = ?',
    )
    .get(turnId)
  return row ? JSON.parse(row.snapshot_json) : undefined
}

async function startTaskPeer(path: string) {
  let response: 'task' | 'message' | '401' | 'mismatch' = 'task'
  let onHttp: (() => Promise<void>) | undefined
  const observed: Array<{
    rpc: Rpc
    bindings: RemoteTaskBinding[]
    claim: unknown
  }> = []
  const peer = await createExpertFixtureServer(
    discoveryKey,
    async (request) => {
      if (request.headers.get('authorization') !== `Bearer ${taskKey}`)
        return new Response(null, { status: 401 })
      const rpc = (await request.json()) as Rpc
      using db = new Database(path, { readonly: true })
      const bindings = taskRows(db)
      const claim = db
        .query(
          'SELECT invocation_id, claimed_revision, dispatch_claimed FROM harness_tool_invocations WHERE invocation_id = ?',
        )
        .get(
          bindings.find(
            ({ messageId }) => messageId === rpc.params.message?.messageId,
          )?.invocationId ?? '',
        )
      observed.push({ rpc, bindings, claim })
      await onHttp?.()
      if (response === '401')
        return Response.json({ debug: taskKey }, { status: 401 })
      const task = {
        id: response === 'mismatch' ? 'unknown-remote-task' : remoteTaskId,
        contextId: remoteContextId,
        status: {
          state:
            rpc.method === 'SendMessage'
              ? 'TASK_STATE_SUBMITTED'
              : rpc.method === 'GetTask'
                ? 'TASK_STATE_WORKING'
                : 'TASK_STATE_CANCELED',
          message: {
            parts: [
              {
                text: `hello ${taskKey} ${remoteTaskId} ${remoteContextId} fixture-tenant ${rpc.params.message?.messageId ?? ''}`,
              },
            ],
          },
        },
      }
      const result =
        rpc.method === 'SendMessage'
          ? response === 'message'
            ? {
                message: {
                  role: 'ROLE_AGENT',
                  messageId: 'remote-message',
                  parts: [{ text: '即时答复' }],
                },
              }
            : { task }
          : task
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result })
    },
  )
  return {
    peer,
    observed,
    nextResponse: (value: typeof response) => {
      response = value
    },
    gateHttp: (gate: typeof onHttp) => {
      onHttp = gate
    },
  }
}

async function setup(
  path: string,
  composition: Composition,
  {
    needsApproval = false,
    sharedPeer,
    loseCommitAck = false,
  }: {
    needsApproval?: boolean
    sharedPeer?: Awaited<ReturnType<typeof startTaskPeer>>
    loseCommitAck?: boolean
  } = {},
) {
  const hostEpoch = crypto.randomUUID()
  const remote = sharedPeer ?? (await startTaskPeer(path))
  const { peer } = remote
  let action: Action = 'send'
  let argument: Record<string, string> = first
  let requestCount = 0
  let allowed = true
  let onTaskCredential: (() => Promise<void>) | undefined
  let closed = false
  let lostAcks = 0
  const model = modelFixture({
    toolName: () => EXPERT_TASK_TOOLS[action].name,
    finalStep: 2,
    argumentsText: () => JSON.stringify(argument),
  })
  const fixture = loopFixture(
    path,
    model,
    true,
    undefined,
    hostEpoch,
    composition === 'static' ? 'static' : 'plugin',
    undefined,
    undefined,
    undefined,
    (base) => async (request, signal) => {
      const setup = await base(request, signal)
      return {
        ...setup,
        toolLimits: {
          ...setup.toolLimits,
          maxArgumentsBytes: 5000,
          maxResultBytes: 8192,
          maxModelContentBytes: 4096,
        },
        assembly: {
          ...setup.assembly,
          limits: {
            ...setup.assembly.limits,
            maxTools: 4,
            maxMessages: 32,
          },
        },
      }
    },
  )
  const experts = attachFixtureExperts(fixture, fixture.options, peer, {
    async credentialSource(reference) {
      if (reference === 'A2A_FIXTURE_KEY')
        return { key: discoveryKey, revision: '1' }
      await onTaskCredential?.()
      return { key: taskKey, revision: '2' }
    },
    tasks: { key: taskKey, needsApproval, isAllowed: () => allowed },
  })
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'task-test', version: '1' },
    allowedOrigins: [origin],
    authenticate: (request) => {
      const auth = request.headers.get('authorization')
      return auth === 'Bearer ws'
        ? fixture.own
        : auth === 'Bearer guest'
          ? fixture.guest
          : null
    },
    maxConnections: 2,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  let host: Awaited<ReturnType<typeof createHostLifecycle>> | undefined
  let wire: ReturnType<typeof connectWire> | undefined
  async function close() {
    if (closed) return
    closed = true
    try {
      await wire?.close()
      if (host)
        expect(
          await host.shutdown({
            signal: signal(),
            deadlineAt: Date.now() + 8000,
          }),
        ).toMatchObject({ status: 'stopped' })
    } finally {
      if (!sharedPeer) peer.stop()
    }
  }
  try {
    const bootstrap = !loseCommitAck
      ? experts.bootstrap
      : {
          ...experts.bootstrap,
          experts: {
            ...experts.experts,
            bindTasks(
              options: Parameters<typeof experts.experts.bindTasks>[0],
            ) {
              const original = options.persistence
              return experts.experts.bindTasks({
                ...options,
                persistence: {
                  ...original,
                  async write(scope, work, options) {
                    const result = await original.write(scope, work, options)
                    if (result.status !== 'committed') return result
                    lostAcks++
                    return {
                      status: 'indeterminate',
                      cause: new Error('测试丢弃提交确认'),
                    }
                  },
                },
              })
            },
          },
        }
    host = await createHostLifecycle({
      bootstrap,
      controlPlane: transport,
      startupRollbackTimeoutMs: 8000,
      ...(composition === 'static'
        ? { composition }
        : { composition, plugins: toolPlugin(fixture) }),
    })
    await host.start()
    await experts.refresh(signal())
    const url = transport.url()
    if (!url) throw new Error('缺少 Client 地址')
    const client = connectWire(url, 'Bearer ws')
    wire = client
    await client.initialize()

    async function turn(
      threadId: string,
      next: Action,
      args: Record<string, string>,
    ) {
      action = next
      argument = args
      const { turnId } = await client.result('turn/start', {
        threadId,
        clientRequestId: `task-${hostEpoch}-${++requestCount}`,
        input: [{ type: 'text', text: 'A2A 任务' }],
        budget: {
          maxSteps: 2,
          maxModelAttempts: 2,
          maxToolCalls: 1,
          timeoutMs: 7000,
        },
      })
      return { threadId, turnId }
    }
    async function settled(target: { threadId: string; turnId: string }) {
      const deadline = signal()
      for (;;) {
        const { turn } = await client.result('turn/read', target)
        if (
          ['completed', 'failed', 'cancelled', 'interrupted'].includes(
            turn.status,
          )
        )
          return turn
        deadline.throwIfAborted()
        await Bun.sleep(5)
      }
    }
    return {
      ...remote,
      wire: client,
      experts,
      close,
      turn,
      settled,
      deny: () => {
        allowed = false
      },
      gateCredential: (gate: typeof onTaskCredential) => {
        onTaskCredential = gate
      },
      lostAcks: () => lostAcks,
    }
  } catch (error) {
    await close()
    throw error
  }
}

async function newThread(wire: ReturnType<typeof connectWire>) {
  return (await wire.result('thread/create', {})).thread.threadId
}

async function approve(
  db: Database,
  env: Awaited<ReturnType<typeof setup>>,
  target: { threadId: string; turnId: string },
  count: number,
) {
  const pending = await env.wire.waitFor(() => {
    const row = db
      .query<{ request_json: string }, [string]>(
        "SELECT request_json FROM harness_tool_approvals WHERE json_extract(request_json, '$.turnId') = ?",
      )
      .get(target.turnId)
    return row ? (JSON.parse(row.request_json) as PendingApproval) : undefined
  })
  expect(env.observed).toHaveLength(count)
  expect(
    await env.wire.result('approval/respond', {
      ...target,
      approvalId: pending.approvalId,
      invocationId: pending.invocationId,
      decision: 'approve_once',
    }),
  ).toMatchObject({ status: 'recorded' })
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} Client 提交前绑定原 claim，换版后查询并显式取消原 Task`,
    () =>
      withSqliteFile(async (path) => {
        const env = await setup(path, composition, { needsApproval: true })
        try {
          using db = new Database(path, { readonly: true })
          const threadId = await newThread(env.wire)
          const original = await env.turn(threadId, 'send', first)
          await approve(db, env, original, 0)
          expect(await env.settled(original)).toMatchObject({
            status: 'completed',
          })
          const [sent] = env.observed
          const [bound] = taskRows(db)
          if (!sent || !bound)
            throw new Error(JSON.stringify(invocation(db, original.turnId)))
          const savedVersion = readExpertBinding(path, original.turnId)
            ?.entries[0]
          expect(sent.bindings).toMatchObject([
            {
              taskId: bound.taskId,
              invocationId: bound.invocationId,
              turnId: original.turnId,
              messageId: sent.rpc.params.message?.messageId,
              observation: null,
              route: savedVersion,
            },
          ])
          expect(sent.claim).toEqual({
            invocation_id: bound.invocationId,
            claimed_revision: bound.claimRevision,
            dispatch_claimed: 1,
          })
          expect(sent.rpc).toMatchObject({
            method: 'SendMessage',
            jsonrpc: '2.0',
            params: {
              message: {
                role: 'ROLE_USER',
                parts: [{ text: first.text }],
              },
              configuration: { returnImmediately: true },
            },
          })
          expect(sent.rpc.params.message).not.toHaveProperty('contextId')
          expect(sent.rpc.params.message).not.toHaveProperty('taskId')
          expect(bound.observation).toMatchObject({
            remoteTaskId,
            contextId: remoteContextId,
            state: 'submitted',
          })
          expect(invocation(db, original.turnId)).toMatchObject({
            status: 'succeeded',
            dispatch: 'dispatched',
            output: {
              value: {
                taskId: bound.taskId,
                state: 'submitted',
                source: 'external-agent-data',
              },
            },
          })
          const exposed = JSON.stringify(invocation(db, original.turnId))
          for (const hidden of [
            remoteTaskId,
            remoteContextId,
            taskKey,
            'fixture-tenant',
            env.peer.cardUrl,
            bound.messageId,
          ])
            expect(exposed).not.toContain(hidden)

          const foreignThread = await newThread(env.wire)
          const foreign = await env.turn(foreignThread, 'read', {
            taskId: bound.taskId,
          })
          const foreignResult = await env.settled(foreign)
          if (!invocation(db, foreign.turnId))
            throw new Error(JSON.stringify(foreignResult))
          expect(invocation(db, foreign.turnId)).toMatchObject({
            status: 'failed',
            dispatch: 'not-dispatched',
          })
          expect(env.observed).toHaveLength(1)

          env.peer.update('new version')
          await env.experts.refresh(signal())
          const query = await env.turn(threadId, 'read', {
            taskId: bound.taskId,
          })
          await env.settled(query)
          expect(readExpertBinding(path, query.turnId)?.entries[0]).not.toEqual(
            savedVersion,
          )
          expect(env.observed[1]?.rpc).toMatchObject({
            method: 'GetTask',
            params: { id: remoteTaskId, tenant: 'fixture-tenant' },
          })
          expect(taskRows(db)[0]).toMatchObject({
            route: bound.route,
            observation: { state: 'working' },
          })

          env.nextResponse('mismatch')
          const mismatch = await env.turn(threadId, 'read', {
            taskId: bound.taskId,
          })
          await env.settled(mismatch)
          expect(invocation(db, mismatch.turnId)).toMatchObject({
            status: 'failed',
            dispatch: 'dispatched',
          })
          expect(taskRows(db)[0]).toMatchObject({
            observation: { remoteTaskId, state: 'working' },
          })
          env.nextResponse('task')

          const cancel = await env.turn(threadId, 'cancel', {
            taskId: bound.taskId,
          })
          await approve(db, env, cancel, 3)
          await env.settled(cancel)
          expect(env.observed[3]?.rpc).toMatchObject({
            method: 'CancelTask',
            params: { id: remoteTaskId, tenant: 'fixture-tenant' },
          })
          expect(taskRows(db)[0]).toMatchObject({
            route: bound.route,
            observation: { state: 'canceled' },
          })
          expect(invocation(db, cancel.turnId)).toMatchObject({
            status: 'succeeded',
            output: { value: { taskId: bound.taskId, state: 'canceled' } },
          })
        } finally {
          await env.close()
        }
      }),
    20_000,
  )
}

test(
  '准备时撤销提交凭据后零 HTTP，失败记录保有原占用',
  () =>
    withSqliteFile(async (path) => {
      const env = await setup(path, 'static')
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      env.gateCredential(() => {
        entered.resolve()
        return resume.promise
      })
      try {
        const started = await env.turn(await newThread(env.wire), 'send', first)
        await Promise.race([
          entered.promise,
          env.settled(started).then((turn) => {
            throw new Error(`凭据读取前 Turn 已结束 ${turn.status}`)
          }),
        ])
        env.experts.revokeTask('send')
        resume.resolve()
        await env.settled(started)
        using db = new Database(path, { readonly: true })
        expect(env.peer.nonDiscovery()).toBe(0)
        expect(taskRows(db)).toMatchObject([{ observation: null }])
        expect(invocation(db, started.turnId)).toMatchObject({
          status: 'failed',
          dispatch: 'not-dispatched',
        })
      } finally {
        resume.resolve()
        await env.close()
      }
    }),
  14_000,
)

test(
  '收到 401 后不重发，后续即时 Message 无任务句柄',
  () =>
    withSqliteFile(async (path) => {
      const env = await setup(path, 'static')
      try {
        using db = new Database(path, { readonly: true })
        env.nextResponse('401')
        const firstTurn = await env.turn(
          await newThread(env.wire),
          'send',
          first,
        )
        await env.settled(firstTurn)
        expect(env.observed).toHaveLength(1)
        expect(taskRows(db)).toMatchObject([{ observation: null }])
        expect(invocation(db, firstTurn.turnId)).toMatchObject({
          status: 'indeterminate',
          dispatch: 'unknown',
        })
        env.nextResponse('message')
        const second = await env.turn(await newThread(env.wire), 'send', first)
        const secondResult = await env.settled(second)
        if (env.observed.length !== 2)
          throw new Error(
            JSON.stringify([secondResult, invocation(db, second.turnId)]),
          )
        expect(env.observed).toHaveLength(2)
        expect(taskRows(db)[1]?.observation).toEqual({
          type: 'message',
          messageId: 'remote-message',
        })
        expect(invocation(db, second.turnId)).toMatchObject({
          output: {
            value: {
              kind: 'message',
              text: '即时答复',
              source: 'external-agent-data',
            },
          },
        })
      } finally {
        await env.close()
      }
    }),
  14_000,
)

test(
  '本地 interrupt 后没有隐式 CancelTask，未知回执不发布本地任务句柄',
  () =>
    withSqliteFile(async (path) => {
      const env = await setup(path, 'static')
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      env.gateHttp(() => {
        entered.resolve()
        return resume.promise
      })
      try {
        const target = await env.turn(await newThread(env.wire), 'send', first)
        await Promise.race([
          entered.promise,
          env.settled(target).then((turn) => {
            throw new Error(`HTTP 前 Turn 已结束 ${turn.status}`)
          }),
        ])
        await env.wire.result('turn/interrupt', target)
        const result = await env.settled(target)
        expect(result.status).toBe('cancelled')
        expect(env.observed.map(({ rpc }) => rpc.method)).toEqual([
          'SendMessage',
        ])
        using db = new Database(path, { readonly: true })
        expect(taskRows(db)).toMatchObject([{ observation: null }])
      } finally {
        resume.resolve()
        await env.close()
      }
    }),
  14_000,
)

test(
  '原提交和回执丢失确认时只读核对，重启后原租户与任务仍可查询',
  () =>
    withSqliteFile(async (path) => {
      const peer = await startTaskPeer(path)
      let firstHost: Awaited<ReturnType<typeof setup>> | undefined
      let nextHost: Awaited<ReturnType<typeof setup>> | undefined
      try {
        firstHost = await setup(path, 'static', {
          sharedPeer: peer,
          loseCommitAck: true,
        })
        const threadId = await newThread(firstHost.wire)
        const sent = await firstHost.turn(threadId, 'send', first)
        await firstHost.settled(sent)
        using db = new Database(path, { readonly: true })
        const [task] = taskRows(db)
        if (!task) throw new Error('未保留任务绑定')
        expect(firstHost.lostAcks()).toBe(2)
        expect(peer.observed).toHaveLength(1)
        expect(invocation(db, sent.turnId)).toMatchObject({
          status: 'succeeded',
        })
        await firstHost.close()

        const probeEpoch = crypto.randomUUID()
        const probe = await createSqliteStorage({
          ...sqliteOptions(path, probeEpoch),
          // 每个测试主体可查询自己的 Profile，隔离由真实仓库执行。
          resolveAccess: async () => ({ type: 'profile' }),
        })
        try {
          const own = scope(probeEpoch, 'read')
          for (const principal of [
            { ...own.principal, profileId: 'other-profile' },
            { ...own.principal, subjectId: 'other-subject' },
          ]) {
            expect(
              await probe.persistence.read(
                { ...own, principal },
                async ({ expertTasks }) =>
                  expertTasks?.find(threadId, task.taskId),
              ),
            ).toBeNull()
          }
        } finally {
          await probe.owner.close()
        }

        peer.peer.update('reopened version')
        nextHost = await setup(path, 'cordis', { sharedPeer: peer })
        const read = await nextHost.turn(threadId, 'read', {
          taskId: task.taskId,
        })
        await nextHost.settled(read)
        expect(peer.observed[1]?.rpc).toMatchObject({
          method: 'GetTask',
          params: { id: remoteTaskId, tenant: 'fixture-tenant' },
        })
        expect(taskRows(db)[0]).toMatchObject({
          route: task.route,
          observation: { state: 'working' },
        })

        nextHost.deny()
        const denied = await nextHost.turn(threadId, 'cancel', {
          taskId: task.taskId,
        })
        await nextHost.settled(denied)
        expect(peer.observed).toHaveLength(2)
        expect(invocation(db, denied.turnId)).toMatchObject({
          status: 'failed',
          dispatch: 'not-dispatched',
        })
      } finally {
        await nextHost?.close()
        await firstHost?.close()
        peer.peer.stop()
      }
    }),
  20_000,
)
