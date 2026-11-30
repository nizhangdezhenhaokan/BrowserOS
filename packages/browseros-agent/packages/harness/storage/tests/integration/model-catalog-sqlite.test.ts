/** 通过正式 Client、产品 WS 和独立 SQLite 连接观察同一次版本选择。 */
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  deepSeekCredentialRef,
  deepSeekLoopFixture,
  done,
  frame,
  readDeepSeekAttempts,
  sseHeaders,
  toolEnd,
  toolStart,
  usage,
} from '../fixtures/deepseek-provider'
import { connectWire, origin } from '../fixtures/wire-client'

type Composition = 'static' | 'cordis'
type Wire = ReturnType<typeof connectWire>
const key = 'catalog-local-test-key'
const endpoint = {
  modelId: 'catalog-test',
  idleTimeoutMs: 2000,
  credentialSource: async () => ({ key, revision: 'source-1' }),
}

async function withClient(
  composition: Composition,
  f: ReturnType<typeof deepSeekLoopFixture>,
  run: (owner: Wire, guest: Wire) => Promise<void>,
) {
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch: f.configuration.hostEpoch,
    serverInfo: { name: 'catalog-test', version: '1' },
    allowedOrigins: [origin],
    authenticate(request) {
      switch (request.headers.get('authorization')) {
        case 'Bearer owner':
          return f.own
        case 'Bearer guest':
          return f.guest
        default:
          return null
      }
    },
    maxConnections: 2,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  const host = await createHostLifecycle({
    composition,
    bootstrap: f.configuration,
    controlPlane: transport,
    startupRollbackTimeoutMs: 5000,
  })
  try {
    await host.start()
    const url = transport.url()
    if (!url) throw new Error('缺少目录测试 WS 地址')
    const owner = connectWire(url, 'Bearer owner')
    const guest = connectWire(url, 'Bearer guest')
    try {
      await Promise.all([owner.initialize(), guest.initialize()])
      await run(owner, guest)
    } finally {
      await Promise.all([owner.close(), guest.close()])
    }
  } finally {
    expect(
      await host.shutdown({
        signal: AbortSignal.timeout(5000),
        deadlineAt: Date.now() + 5000,
      }),
    ).toMatchObject({ status: 'stopped' })
    f.revokeCredential()
  }
}

// 两个 Turn 共用夹具的预算账户，三笔额度覆盖旧 Turn 两步和新 Turn 一步。
function turnParams(threadId: string) {
  return {
    threadId,
    clientRequestId: 'catalog-turn',
    input: [{ type: 'text' as const, text: '本地目录联调' }],
    budget: {
      maxSteps: 3,
      maxModelAttempts: 3,
      maxToolCalls: 1,
      timeoutMs: 4000,
    },
  }
}
async function start(wire: Wire) {
  const {
    thread: { threadId },
  } = await wire.result('thread/create', {})
  const { turnId } = await wire.result('turn/start', turnParams(threadId))
  return { threadId, turnId }
}
async function terminal(wire: Wire, target: Awaited<ReturnType<typeof start>>) {
  const signal = AbortSignal.timeout(4000)
  for (;;) {
    signal.throwIfAborted()
    const { turn } = await wire.result('turn/read', target)
    if (
      ['completed', 'failed', 'cancelled', 'interrupted'].includes(turn.status)
    )
      return turn.status
    await Bun.sleep(5)
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 目录按认证身份、当次读权和当前 Provider 策略返回公开字段`, async () => {
    await withSqliteFile(async (path) => {
      let allowed = true
      let canList = true
      let credentialReads = 0
      const f = deepSeekLoopFixture(
        path,
        {
          ...endpoint,
          baseURL: 'http://127.0.0.1:4321/private',
          isAllowed: () => allowed,
          credentialSource: async () => {
            credentialReads++
            return null
          },
        },
        true,
      )
      const epoch = f.configuration.hostEpoch
      const seen: string[] = []
      const callerAccess = createCallerAccess(
        epoch,
        async ({ caller, operation, access }, options) => {
          if (
            caller.type !== 'connection' ||
            operation.method !== 'model/list' ||
            access !== 'read'
          )
            return { allowed: false }
          expect(options?.signal).toBeInstanceOf(AbortSignal)
          seen.push(caller.session.subjectId)
          return canList
            ? {
                allowed: true,
                authorization: scope(epoch, 'read').authorization,
              }
            : { allowed: false }
        },
      )
      const fixture = {
        ...f,
        configuration: {
          ...f.configuration,
          core: { ...f.configuration.core, callerAccess },
        },
      }
      const other = { ...f.provider, providerId: 'guest-provider' }
      f.catalog.publish(f.guest.profileId, 7, [other], null)
      await withClient(composition, fixture, async (owner, guest) => {
        const view = await owner.result('model/list', {})
        expect(view).toEqual({
          catalogRevision: 1,
          models: [
            {
              ...f.model,
              displayName: 'DeepSeek',
              capabilities: {
                contextWindowTokens: 4096,
                maxOutputTokens: 128,
                toolCalls: true,
                reasoning: true,
              },
            },
          ],
        })
        expect(await guest.result('model/list', {})).toEqual({
          catalogRevision: 7,
          models: view.models.map((m) => ({
            ...m,
            providerId: 'guest-provider',
          })),
        })
        expect(() =>
          f.catalog.publish(
            f.own.profileId,
            2,
            [other, f.provider, f.provider],
            f.model,
          ),
        ).toThrow()
        expect(await owner.result('model/list', {})).toEqual(view)
        allowed = false
        expect(await owner.result('model/list', {})).toEqual({
          catalogRevision: 1,
          models: [],
        })
        canList = false
        expect((await owner.call('model/list', {})).error.data).toMatchObject({
          code: 'PERMISSION_DENIED',
        })
        expect(seen).toEqual([
          f.own.subjectId,
          f.guest.subjectId,
          f.own.subjectId,
          f.own.subjectId,
          f.own.subjectId,
        ])
        const wire = JSON.stringify(owner.frames)
        for (const privateValue of [
          f.provider.baseURL,
          deepSeekCredentialRef,
          key,
        ])
          expect(wire).not.toContain(privateValue)
        expect(credentialReads).toBe(0)
      })
    })
  })

  test(`${composition} 换版后旧 Turn 的下一步和新 Turn 分别命中各自已提交的精确模型`, async () => {
    await withSqliteFile(async (path) => {
      const first = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const received: {
        url: string
        model: string
        turnId: string
        admitted: unknown
        recorded: unknown
      }[] = []
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const body = await request.json()
          // HTTP 已到达、尚未回 SSE，此时另一只读连接必须能看到接纳和未结算 attempt。
          using db = new Database(path, { readonly: true })
          const rows = db
            .query<
              { turn_id: string; admitted: string; recorded: string },
              []
            >(`
          SELECT m.turn_id, json_extract(a.admission_json,'$.configuration.driver.model') AS admitted,
                 json_extract(m.request_json,'$.configuration.model') AS recorded
          FROM harness_model_attempts m JOIN harness_turns t USING (profile_id, thread_id, turn_id)
          JOIN harness_admissions a USING (profile_id, thread_id, client_request_id)
          WHERE m.settlement_json IS NULL`)
            .all()
          if (rows.length !== 1 || !rows[0])
            throw new Error('未找到本次 HTTP 对应的唯一已提交 attempt')
          const row = rows[0]
          received.push({
            url: new URL(request.url).pathname,
            model: body.model,
            turnId: row.turn_id,
            admitted: JSON.parse(row.admitted),
            recorded: JSON.parse(row.recorded),
          })
          let response = frame({
            choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }],
          })
          if (received.length === 1) {
            first.resolve()
            await release.promise
            response = frame(toolStart) + frame(toolEnd)
          }
          return new Response(response + frame(usage) + done, {
            headers: sseHeaders,
          })
        },
      })
      try {
        const f = deepSeekLoopFixture(
          path,
          { ...endpoint, baseURL: new URL('one', server.url).href },
          true,
        )
        const next = {
          ...f.model,
          providerRevision: 'test-2',
          modelId: 'catalog-next',
        }
        const provider = {
          ...f.provider,
          providerRevision: next.providerRevision,
          baseURL: new URL('two', server.url).href,
          models: f.provider.models.map((m) => ({
            ...m,
            modelId: next.modelId,
          })),
        }
        const grant = f.grant(next)
        try {
          await withClient(composition, f, async (owner) => {
            const oldTurn = await start(owner)
            try {
              await first.promise
              f.catalog.publish(
                f.own.profileId,
                2,
                [f.provider, provider],
                next,
              )
              expect(
                (await owner.result('model/list', {})).models.map(
                  (m) => m.providerRevision,
                ),
              ).toEqual(['test-1', 'test-2'])
            } finally {
              release.resolve()
            }
            expect(await terminal(owner, oldTurn)).toBe('completed')
            const newTurn = await start(owner)
            expect(await terminal(owner, newTurn)).toBe('completed')
            const old = {
              url: '/one/chat/completions',
              model: f.model.modelId,
              turnId: oldTurn.turnId,
              admitted: f.model,
              recorded: f.model,
            }
            expect(received).toEqual([
              old,
              old,
              {
                url: '/two/chat/completions',
                model: next.modelId,
                turnId: newTurn.turnId,
                admitted: next,
                recorded: next,
              },
            ])
          })
        } finally {
          grant.revoke()
        }
      } finally {
        release.resolve()
        await server.stop(true)
      }
    })
  })

  test.each(['withdraw', 'policy'] as const)(
    `${composition} attempt 提交后 %s，已授权的替代模型也零 HTTP`,
    async (change) => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>(),
          release = Promise.withResolvers<void>()
        let allowed = true
        let checks = 0,
          requests = 0
        const server = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch() {
            requests++
            return new Response(null, { status: 500 })
          },
        })
        try {
          const f = deepSeekLoopFixture(
            path,
            {
              ...endpoint,
              baseURL: server.url.href,
              isAllowed: (_principal, ref) =>
                allowed || ref.providerRevision === 'replacement',
              async beforeCredentialCheck() {
                if (++checks === 2) {
                  entered.resolve()
                  await release.promise
                }
              },
            },
            true,
          )
          const next = { ...f.model, providerRevision: 'replacement' }
          const provider = {
            ...f.provider,
            providerRevision: next.providerRevision,
          }
          const grant = f.grant(next)
          try {
            await withClient(composition, f, async (owner) => {
              const target = await start(owner)
              try {
                await entered.promise
                expect(readDeepSeekAttempts(path)).toMatchObject([
                  {
                    request: { configuration: { model: f.model } },
                    settlement: null,
                  },
                ])
                if (change === 'policy') allowed = false
                f.catalog.publish(
                  f.own.profileId,
                  2,
                  change === 'withdraw' ? [provider] : [f.provider, provider],
                  next,
                )
                expect(
                  (await owner.result('model/list', {})).models.map(
                    (m) => m.providerRevision,
                  ),
                ).toEqual([next.providerRevision])
              } finally {
                release.resolve()
              }
              expect(await terminal(owner, target)).toBe('failed')
              expect(readDeepSeekAttempts(path)).toMatchObject([
                {
                  request: { configuration: { model: f.model } },
                  settlement: {
                    result: {
                      status: 'failed',
                      error: { code: 'deepseek-authority' },
                    },
                  },
                },
              ])
              f.catalog.publish(f.own.profileId, 3, [], null)
              // 原幂等接纳仍返回原收据，新请求重新选型。
              expect(
                (await owner.result('turn/start', turnParams(target.threadId)))
                  .turnId,
              ).toBe(target.turnId)
              expect(
                (
                  await owner.call('turn/start', {
                    threadId: target.threadId,
                    clientRequestId: 'after-revoke',
                    input: [{ type: 'text', text: '新接纳' }],
                  })
                ).error.data,
              ).toMatchObject({ code: 'PERMISSION_DENIED' })
              expect(requests).toBe(0)
              expect(f.observed).toEqual([])
            })
          } finally {
            grant.revoke()
          }
        } finally {
          release.resolve()
          await server.stop(true)
        }
      })
    },
  )
}
