import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { BrowserTurnInterruptParams } from '@browseros/harness-protocol/app/browser-turn'
import {
  NATIVE_BROWSER_ENTERED,
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NATIVE_BROWSER_REVOKE,
  NATIVE_BROWSER_SNAPSHOT,
  NativeBrowserSnapshotSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  browserPresetTurnInput,
  startBrowserPresetProvider,
} from '../fixtures/deepseek-sse'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { changePlugin, seedNativePlugins } from '../fixtures/native-plugins'
import { waitForValue } from '../fixtures/tool-task'

type Host = ReturnType<typeof startProduct>
type Panel = Awaited<ReturnType<Host['connect']>>
type Target = BrowserTurnInterruptParams
const list = (wire: Panel) =>
  wire.result('plugins/settings/read', { browserTools: true })
const result = 'browser/turn/outline/read'
const delegation = 'browser/turn/delegation/read'
const outline = {
  enabled: true,
  discover: true,
  execute: true,
  manage: true,
  readResult: true,
}

async function fixture(
  path: string,
  composition: 'static' | 'cordis',
  permissions = outline,
) {
  const policy = await seedNativePlugins(path, profileBinding, {
    outline: permissions,
  })
  const provider = await startBrowserPresetProvider(path)
  async function open() {
    const config = prepare(
      path,
      undefined,
      undefined,
      undefined,
      provider.config,
      profileBinding,
      { plugins: await policy.options() },
    )
    const host = startProduct(composition, config)
    try {
      await host.request(HOST_IPC_HANDSHAKE_METHOD, {
        ...host.handshake,
        browserGateway: NATIVE_BROWSER_GATEWAY,
      })
      const a = await host.connect(),
        b = await host.connect()
      return {
        host,
        a,
        b,
        async [Symbol.asyncDispose]() {
          await host.close()
          expect(owner(path)).toBeNull()
        },
      }
    } catch (error) {
      await host.close()
      throw error
    }
  }
  return { policy, provider, open }
}

async function submit(host: Host, a: Panel, b: Panel, ttl = 30_000) {
  const { extraction } = await list(a)
  assert(extraction)
  expect(
    (await b.result('plugins/settings/read', {})).extraction,
  ).toBeUndefined()
  const { thread } = await a.result('browser/turn/thread/create', undefined)
  const grantId = crypto.randomUUID()
  const grant = await host.request(
    NATIVE_BROWSER_GRANT,
    { ...profileBinding, grantId, expiresAt: Date.now() + ttl },
    `browser:grant:${grantId}`,
  )
  assert(grant.result)
  const binding = {
    threadId: thread.threadId,
    clientRequestId: crypto.randomUUID(),
    input: browserPresetTurnInput.input,
  }
  const request = { ...binding, grantId, extraction }
  const query = {
    ...binding,
    browserGrantFingerprint: createHash('sha256')
      .update('browseros-browser-grant:v1\n')
      .update(grantId)
      .digest('hex'),
  }
  const admission = 'browser/turn/admission'
  const start = 'browser/turn/start'
  expect(await b.result(admission, { ...query, extraction })).toEqual({
    receipt: null,
  })
  await a.call(start, {
    ...request,
    extraction: { ...extraction, generation: crypto.randomUUID() },
  })
  const receipt = await a.result(start, request)
  expect(await b.result(admission, { ...query, extraction })).toEqual({
    receipt,
  })
  expect(await b.result(start, request)).toEqual(receipt)
  await b.call(admission, query)
  await b.call(start, { ...binding, grantId })
  const { threadId, turnId, acceptedSeq } = receipt
  const original = { threadId, turnId }
  const target = { ...original, acceptedSeq }
  const approval = await waitForValue(
    async () =>
      (await b.result('browser/turn/approval/read', original))
        .pendingApproval ?? undefined,
  )
  expect(approval.reason).toContain('提取页面提纲')
  const { invocationId, approvalId } = approval
  expect(await a.result(delegation, target)).toMatchObject({
    purpose: 'page_outline',
    delegation: { approval: 'pending', child: null },
  })
  return {
    grantId,
    request,
    target,
    original,
    answer: { ...original, invocationId, approvalId },
  }
}

async function enter(host: Host, grant: string) {
  const timeout = Promise.withResolvers<never>()
  const timer = setTimeout(
    () => timeout.reject(new Error('未收到原生 AX 请求')),
    4000,
  )
  const line = await Promise.race([host.nextFrame(), timeout.promise]).finally(
    () => clearTimeout(timer),
  )
  assert(!line.done)
  const frame = JSON.parse(line.value)
  expect(frame.method).toBe(NATIVE_BROWSER_SNAPSHOT)
  const { grantId, invocationId } = NativeBrowserSnapshotSchema.parse(
    frame.params,
  )
  expect(grantId).toBe(grant)
  const send = (v: object) =>
    host.input.write(`${JSON.stringify({ jsonrpc: '2.0', ...v })}\n`)
  send({ method: NATIVE_BROWSER_ENTERED, params: { grantId, invocationId } })
  return () =>
    send({
      id: frame.id,
      result: {
        grantId,
        invocationId,
        status: 'exited',
        outcome: 'ok',
        text: 'rootWebArea 原标题\nheading 候选\nparagraph 私有段落\n',
      },
    })
}

function calls(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query(`SELECT json_extract(snapshot_json,'$.tool.toolName') tool,
json_extract(snapshot_json,'$.status') status,dispatch_claimed claimed FROM harness_tool_invocations ORDER BY tool`)
    .all()
}
async function complete(path: string, id: string) {
  using db = new Database(path, { readonly: true })
  await waitForValue(
    () =>
      db
        .query(
          "SELECT turn_id FROM harness_turns WHERE turn_id=? AND status='completed'",
        )
        .get(id) ?? undefined,
  )
}
async function watch(a: Panel, target: Target) {
  const observed = await a.result('browser/turn/delegation/watch', {
    ...target,
    releasable: true,
    observeResult: true,
  })
  expect(observed.status).toBe('watching')
  assert(observed.watchId)
  const { watchId } = observed
  return async () => {
    await a.waitFor(() =>
      a.frames.find(
        (v) =>
          'method' in v &&
          v.method === 'browser/turn/delegation/changed' &&
          JSON.stringify(v).includes(watchId) &&
          JSON.stringify(v).includes('ended'),
      ),
    )
  }
}
async function toggle(a: Panel, b: Panel) {
  const before = await list(a)
  await a.result('plugins/enabled/set', changePlugin(before))
  const next = await list(b)
  expect(next.entries[0]?.enabled).toBe(!before.entries[0]?.enabled)
  return next
}

for (const kind of ['static', 'cordis'] as const) {
  test(
    `${kind} 原提纲仅一次派发，绑定原授予和用途，禁用、换实例、重启后仍可核对，撤权通知双面板`,
    () =>
      withSqliteFile(async (path) => {
        const { policy, provider, open } = await fixture(path, kind)
        using _server = provider.server
        const apply = async () => {
          await using session = await open()
          const { host, a, b } = session
          const { target, original, answer, grantId, request } = await submit(
            host,
            a,
            b,
          )
          await b.result('approval/respond', {
            ...answer,
            decision: 'approve_once',
          })
          const finish = await enter(host, grantId)
          expect(await b.result(result, target)).toEqual({ outline: null })
          finish()
          await complete(path, target.turnId)
          expect(provider.received.map((e) => e.tools)).toEqual([
            ['delegate_agent'],
            ['page_outline'],
            ['page_outline'],
            ['delegate_agent'],
          ])
          expect(calls(path)).toEqual([
            { tool: 'delegate_agent', status: 'succeeded', claimed: 1 },
            { tool: 'page_outline', status: 'succeeded', claimed: 1 },
          ])
          const proof = await b.result(delegation, target)
          expect(proof).toMatchObject({
            purpose: 'page_outline',
            delegation: {
              approval: 'approve_once',
              status: 'succeeded',
              child: {
                settled: true,
                status: 'completed',
                axStatus: 'succeeded',
              },
            },
          })
          expect(await a.result('browser/turn/result/read', original)).toEqual({
            summary: null,
          })
          await a.call(result, {
            ...target,
            acceptedSeq: target.acceptedSeq + 1,
          })
          const saved = await a.result(result, target)
          expect(saved.outline).toMatchObject({
            ...target,
            purpose: 'page_outline',
            schemaVersion: 1,
            text: '标题候选 · 原标题\n提纲候选 · 候选',
            throughSeq: proof.throughSeq,
            childThroughSeq: proof.delegation?.child?.throughSeq,
            truncated: false,
          })
          expect(JSON.stringify([a.frames, b.frames])).not.toContain('私有段落')
          expect((await toggle(a, b)).extraction).toBeUndefined()
          expect(await b.result(result, target)).toEqual(saved)
          expect((await toggle(b, a)).extraction?.generation).not.toBe(
            request.extraction.generation,
          )
          await a.call('browser/turn/start', {
            ...request,
            clientRequestId: crypto.randomUUID(),
          })
          expect(await a.result(result, target)).toEqual(saved)
          await host.request('health/ping', {})
          return { saved, target }
        }
        const { saved, target } = await apply()
        await using next = await open()
        const { a, b } = next
        const end1 = await watch(a, target),
          end2 = await watch(b, target)
        for (const panel of [a, b])
          expect(await panel.result(result, target)).toEqual(saved)
        await policy.revoke()
        await Promise.all([end1(), end2()])
        for (const panel of [a, b]) await panel.call(result, target)
        expect(calls(path)).toHaveLength(2)
        expect(provider.received).toHaveLength(4)
      }),
    20000,
  )
}

for (const kind of ['static', 'cordis'] as const) {
  for (const scenario of [
    'deny',
    'stop',
    'disable',
    'navigate',
    'replace',
    'expire',
    'drain',
    'revoke',
  ] as const) {
    test(
      `${kind} 原提纲 ${scenario} 保留实际派发证据且禁止额外 AX`,
      () =>
        withSqliteFile(async (path) => {
          const { policy, provider, open } = await fixture(path, kind)
          using _server = provider.server
          await using session = await open()
          const { a, b, host } = session
          const { target, answer, original, grantId, request } = await submit(
            host,
            a,
            b,
            scenario === 'expire' ? 2500 : undefined,
          )
          const approve = { ...answer, decision: 'approve_once' as const }
          if (scenario === 'drain') {
            await b.result('approval/respond', approve)
            const finish = await enter(host, grantId)
            await waitForValue(async () =>
              (await a.result(delegation, target)).delegation?.child
                ?.axStatus === 'dispatched'
                ? true
                : undefined,
            )
            const draining = await toggle(a, b)
            expect(draining.entries[0]?.phase).toBe('draining')
            expect(draining.extraction).toBeUndefined()
            await b.call('browser/turn/start', {
              ...request,
              clientRequestId: crypto.randomUUID(),
            })
            finish()
            await waitForValue(async () =>
              (await list(a)).entries[0]?.phase === 'disabled'
                ? true
                : undefined,
            )
            await complete(path, target.turnId)
            const evidence = await a.result(delegation, target)
            expect(evidence.delegation?.child?.axStatus).toBe('succeeded')
            expect(calls(path)).toHaveLength(2)
          } else if (scenario === 'deny') {
            await b.result('approval/respond', {
              ...answer,
              decision: 'reject',
            })
            await complete(path, target.turnId)
            expect(
              (await a.result(delegation, target)).delegation?.approval,
            ).toBe('reject')
            expect(await a.result(result, target)).toEqual({ outline: null })
          } else {
            if (scenario === 'navigate') {
              host.input.write(
                `${JSON.stringify({ jsonrpc: '2.0', method: NATIVE_BROWSER_REVOKE, params: { grantId } })}\n`,
              )
              await host.request('health/ping', {})
            } else if (scenario === 'replace') {
              const replacement = crypto.randomUUID()
              const receipt = await host.request(
                NATIVE_BROWSER_GRANT,
                {
                  ...profileBinding,
                  grantId: replacement,
                  expiresAt: Date.now() + 30_000,
                },
                `browser:grant:${replacement}`,
              )
              assert(receipt.result)
            } else if (scenario === 'expire') {
              await Bun.sleep(2501)
            } else if (scenario === 'disable') {
              await toggle(a, b)
              await toggle(a, b)
            } else if (scenario === 'revoke') await policy.revoke()
            if (scenario !== 'stop') {
              await waitForValue(async () =>
                (await a.result('browser/turn/approval/read', original))
                  .pendingApproval
                  ? undefined
                  : true,
              )
              await b.call('approval/respond', approve)
            }
            const status = await b.result('browser/turn/interrupt', target)
            expect(['cancelling', 'cancelled']).toContain(status.status)
            await waitForValue(async () =>
              (await a.result('browser/turn/approval/read', original)).snapshot
                .turn.status === 'cancelled'
                ? true
                : undefined,
            )
          }
          if (scenario !== 'drain') {
            expect(calls(path)).toMatchObject([
              { tool: 'delegate_agent', claimed: 0 },
            ])
            expect(
              provider.received.every(
                (e) => e.tools.length === 1 && e.tools[0] === 'delegate_agent',
              ),
            ).toBe(true)
          }
          await host.request('health/ping', {})
        }),
      15000,
    )
  }
}

for (const kind of ['static', 'cordis'] as const) {
  test(
    `${kind} 执行和结果读取分别授权，换代后可只读原结果，旧引用不能派发`,
    () =>
      withSqliteFile(async (path) => {
        const { provider, open } = await fixture(path, kind, {
          ...outline,
          readResult: false,
        })
        using _server = provider.server
        const run = async () => {
          await using session = await open()
          const { host, a, b } = session
          const { target, answer, grantId, request } = await submit(host, a, b)
          await a.result('approval/respond', {
            ...answer,
            decision: 'approve_once',
          })
          const finish = await enter(host, grantId)
          finish()
          await complete(path, target.turnId)
          await b.call(result, target)
          await b.call('browser/turn/delegation/watch', {
            ...target,
            releasable: true,
            observeResult: true,
          })
          expect(JSON.stringify([a.frames, b.frames])).not.toContain('原标题')
          return { target, request }
        }
        const { target, request } = await run()
        await seedNativePlugins(path, profileBinding, {
          outline: { enabled: true, discover: true, readResult: true },
        })
        await using session = await open()
        const { a, b, host } = session
        expect((await list(a)).extraction).toBeUndefined()
        const original = await b.result(result, target)
        expect(original.outline?.text).toContain('标题候选 · 原标题')
        const grantId = crypto.randomUUID()
        const grant = await host.request(
          NATIVE_BROWSER_GRANT,
          { ...profileBinding, grantId, expiresAt: Date.now() + 30_000 },
          `browser:grant:${grantId}`,
        )
        assert(grant.result)
        await a.call('browser/turn/start', {
          ...request,
          grantId,
          clientRequestId: crypto.randomUUID(),
        })
        expect(await a.result(result, target)).toEqual(original)
        expect(provider.received).toHaveLength(4)
        expect(calls(path)).toHaveLength(2)
      }),
    20000,
  )
}

for (const kind of ['static', 'cordis'] as const) {
  test(
    `${kind} 提纲进入 AX 后丢失物理退出回执，保留原派发未知证据，重启不补做`,
    () =>
      withSqliteFile(async (path) => {
        const { open, provider } = await fixture(path, kind)
        using _server = provider.server
        const interrupt = async () => {
          await using session = await open()
          const { a, b, host } = session
          const { target, answer, grantId } = await submit(host, a, b)
          await a.result('approval/respond', {
            ...answer,
            decision: 'approve_once',
          })
          await enter(host, grantId)
          await waitForValue(async () =>
            (await b.result(delegation, target)).delegation?.child?.axStatus ===
            'dispatched'
              ? true
              : undefined,
          )
          host.input.end()
          await host.running
        }
        await interrupt()
        const expected = {
          tool: 'page_outline',
          status: 'indeterminate',
          claimed: 1,
        }
        expect(calls(path)).toMatchObject([
          { tool: 'delegate_agent' },
          expected,
        ])
        const sent = provider.received.length
        await using session = await open()
        await list(session.a)
        expect(calls(path)).toMatchObject([
          { tool: 'delegate_agent' },
          expected,
        ])
        expect(provider.received).toHaveLength(sent)
        using db = new Database(path, { readonly: true })
        expect(
          db
            .query(
              "SELECT json_extract(snapshot_json,'$.dispatch') AS dispatch FROM harness_tool_invocations WHERE json_extract(snapshot_json,'$.tool.toolName')='page_outline'",
            )
            .get(),
        ).toEqual({ dispatch: 'dispatched' })
      }),
    20000,
  )
}
