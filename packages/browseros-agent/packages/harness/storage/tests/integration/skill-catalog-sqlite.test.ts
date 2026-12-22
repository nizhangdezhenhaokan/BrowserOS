/** 通过正式 Client 驱动原 Native Loop、真实文件句柄和 SQLite 工具账本。 */
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TurnSkillBinding } from '@browseros/harness-core-api/configuration'
import { createSkillCatalog } from '@browseros/harness-skill/registry'
import {
  LOAD_SKILL,
  SKILL_RESOURCE_NAMESPACE,
  skillResource,
} from '@browseros/harness-skill/tools/load-skill'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import { bindSkillCatalog } from '../../../boot/src/factories/skill-catalog'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

type Composition = 'static' | 'cordis'
type Mode =
  | 'refresh'
  | 'changed'
  | 'revoke'
  | 'cancel'
  | 'denied'
  | 'oversize'
  | 'hidden'
type Wire = ReturnType<typeof connectWire>
const hostEpoch = 'skill-catalog-integration'
const oldBody = '原技能私有正文'
const nextBody = '更新后的私有正文'
const doc = (body: string) =>
  `---\nname: Demo title\ndescription: Public summary\n---\n${body}\n`
const probeSignal = () => AbortSignal.timeout(4000)

function admitted(path: string, turnId: string): TurnSkillBinding {
  using db = new Database(path, { readonly: true })
  const result = db
    .query<{ binding: string }, [string]>(`
    SELECT json_extract(admission_json, '$.configuration.driver.skills') AS binding
    FROM harness_admissions WHERE json_extract(admission_json,'$.receipt.turnId') = ?
  `)
    .get(turnId)
  if (!result) throw new Error('独立连接未读到已提交技能绑定')
  return JSON.parse(result.binding)
}

function toolRows(path: string, turnId?: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<
      { snapshot_json: string; dispatch_claimed: number },
      [string | null, string | null]
    >(`
    SELECT snapshot_json, dispatch_claimed FROM harness_tool_invocations
    WHERE (? IS NULL OR turn_id = ?)
  `)
    .all(turnId ?? null, turnId ?? null)
    .map(({ snapshot_json, dispatch_claimed }) => ({
      snapshot: JSON.parse(snapshot_json),
      dispatch: dispatch_claimed,
    }))
}

async function withSkillHost(
  path: string,
  composition: Composition,
  mode: Mode,
  run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
) {
  const f = await fixture(path, composition, mode)
  try {
    await run(f)
  } finally {
    await f.close()
  }
}

async function fixture(path: string, composition: Composition, mode: Mode) {
  const root = join(dirname(path), 'skill-root')
  const folder = join(root, 'demo')
  const file = join(folder, 'SKILL.md')
  await mkdir(folder, { recursive: true })
  await writeFile(
    file,
    doc(mode === 'oversize' ? oldBody.repeat(100) : oldBody),
  )
  const scopes = createScopeRegistry(hostEpoch)
  const owner = scope(hostEpoch, 'write')
  const firstRequest = Promise.withResolvers<void>()
  const releaseModel = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const releaseRead = Promise.withResolvers<void>()
  let allowed = true
  let requests = 0
  let track = false
  let opens = 0
  let closes = 0
  const catalog = createSkillCatalog({
    hostEpoch,
    profiles: [
      {
        profileId: owner.principal.profileId,
        roots: [{ source: 'user', path: root }],
      },
    ],
    isAllowed: ({ principal }) =>
      mode !== 'hidden' &&
      allowed &&
      principal.subjectId === owner.principal.subjectId,
    async openFile(filename, flags) {
      const handle = await open(filename, flags)
      if (!track) return handle
      opens++
      return {
        stat: handle.stat.bind(handle),
        async read(...args) {
          const result = await handle.read(...args)
          if (mode === 'cancel' || mode === 'revoke') {
            reading.resolve()
            await releaseRead.promise
          }
          return result
        },
        async close() {
          await handle.close()
          closes++
        },
      }
    },
  })
  await catalog.refresh(owner.principal.profileId, probeSignal())
  const skills = bindSkillCatalog(catalog, scopes, Date.now)
  const model = modelFixture({
    toolName: LOAD_SKILL,
    argumentsText: () => JSON.stringify({ id: 'demo' }),
    finalStep: mode === 'hidden' ? 1 : 2,
    beforeStep(step) {
      if (step === 1 && ++requests === 1) {
        firstRequest.resolve()
        return releaseModel.promise
      }
    },
  })
  const f = loopFixture(
    path,
    model,
    true,
    undefined,
    hostEpoch,
    composition === 'static' ? 'static' : 'plugin',
    skills.tool,
    undefined,
    scopes,
    skills.bindTurnSetup,
  )
  const tools = f.options.tools
  if (!tools) throw new Error('缺少真实执行器')
  const bootstrap = {
    ...f.options,
    skills,
    tools: {
      ...tools,
      executor: {
        ...tools.executor,
        resolveAction: ((descriptor, args, context) => {
          const registered = f.tool.registry.find(
            f.tool.definition.scopeId,
            LOAD_SKILL,
          )
          return registered?.reference.registrationId ===
            descriptor.reference.registrationId
            ? skills.tool.resolveAction(args, context)
            : undefined
        }) satisfies typeof tools.executor.resolveAction,
      },
      readCurrent: createReadCurrentToolPolicy({
        hostEpoch,
        scopes,
        now: Date.now,
        async readOwnerPolicy(_live, { binding, intent }) {
          return {
            binding,
            policyRevision: intent.context.authorization.policyRevision,
            active: true,
            expiresAt: null,
            limits: { readOnly: true, effects: ['read'], capabilities: [] },
            approval: null,
            resourceGrants:
              mode === 'denied'
                ? []
                : intent.context.resources.references
                    .filter(
                      ({ namespace }) => namespace === SKILL_RESOURCE_NAMESPACE,
                    )
                    .map((resource) => ({
                      resource,
                      resourceScopeId: binding.resourceScopeId,
                      active: true,
                      expiresAt: null,
                    })),
          }
        },
      }),
    },
  }
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'skill-test', version: '1' },
    allowedOrigins: [origin],
    authenticate: (req) =>
      req.headers.get('authorization') === 'Bearer skill'
        ? owner.principal
        : null,
    maxConnections: 1,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  const lifecycle = await createHostLifecycle({
    bootstrap,
    controlPlane: transport,
    startupRollbackTimeoutMs: 5000,
    ...(composition === 'static'
      ? { composition }
      : { composition, plugins: toolPlugin(f) }),
  })
  let wire: Wire | undefined
  async function close() {
    releaseModel.resolve()
    releaseRead.resolve()
    await wire?.close()
    expect(
      await lifecycle.shutdown({
        signal: probeSignal(),
        deadlineAt: Date.now() + 4000,
      }),
    ).toMatchObject({ status: 'stopped' })
    if (composition === 'cordis')
      expect(
        f.tool.registry.find(f.tool.definition.scopeId, LOAD_SKILL),
      ).toBeUndefined()
  }
  try {
    await lifecycle.start()
    const url = transport.url()
    if (!url) throw new Error('缺少技能联调 WS')
    wire = connectWire(url, 'Bearer skill')
    await wire.initialize()
  } catch (error) {
    await close()
    throw error
  }
  return {
    wire,
    model,
    root,
    firstRequest: firstRequest.promise,
    reading: reading.promise,
    close,
    beginTool() {
      track = true
      releaseModel.resolve()
    },
    resumeRead: releaseRead.resolve,
    revoke() {
      allowed = false
    },
    async replace(refresh: boolean) {
      track = false
      try {
        await writeFile(file, doc(nextBody))
        if (refresh)
          await catalog.refresh(owner.principal.profileId, probeSignal())
      } finally {
        track = true
      }
    },
    counts: () => ({ opens, closes }),
  }
}

async function start(wire: Wire) {
  const {
    thread: { threadId },
  } = await wire.result('thread/create', {})
  const { turnId } = await wire.result('turn/start', {
    threadId,
    clientRequestId: 'skill-turn',
    input: [{ type: 'text', text: '请使用技能' }],
    budget: {
      maxSteps: 4,
      maxModelAttempts: 4,
      maxToolCalls: 2,
      timeoutMs: 4000,
    },
  })
  return { threadId, turnId }
}

async function terminal(wire: Wire, target: Awaited<ReturnType<typeof start>>) {
  const signal = probeSignal()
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
  test(`${composition} 已接纳技能不会随目录替换，同一 Client 新 Turn 使用新版本`, async () => {
    await withSqliteFile((path) =>
      withSkillHost(path, composition, 'refresh', async (f) => {
        const old = await start(f.wire)
        await f.firstRequest
        const binding = admitted(path, old.turnId)
        expect(binding.catalogRevision).toBe(1)
        expect(binding.entries.map((ref) => ref.skillId)).toEqual(['demo'])
        const summary = JSON.stringify(f.model.requests[0])
        expect(summary).toContain('Public summary')
        expect(summary).not.toContain(oldBody)
        expect(summary).not.toContain(f.root.replaceAll('\\', '\\\\'))
        await f.replace(true)
        // 设置页看到的当前版本不能替换模型 Turn 固定的技能授权。
        expect(admitted(path, old.turnId)).toEqual(binding)
        f.beginTool()
        expect(await terminal(f.wire, old)).toBe('completed')
        expect(toolRows(path, old.turnId)).toMatchObject([
          {
            dispatch: 1,
            snapshot: {
              status: 'failed',
              error: { code: 'skill-unavailable' },
              output: null,
            },
          },
        ])
        expect(f.counts()).toEqual({ opens: 0, closes: 0 })
        const next = await start(f.wire)
        expect(await terminal(f.wire, next)).toBe('completed')
        const fresh = admitted(path, next.turnId)
        expect(fresh.catalogRevision).toBe(2)
        expect(admitted(path, old.turnId)).toEqual(binding)
        const entry = fresh.entries[0]
        if (!entry) throw new Error('缺少新版引用')
        expect(entry.revision).not.toBe(binding.entries[0]?.revision)
        expect(toolRows(path, next.turnId)).toMatchObject([
          {
            dispatch: 1,
            snapshot: {
              status: 'succeeded',
              intent: { resources: [skillResource(entry)] },
              output: {
                value: entry,
                modelContent: [{ type: 'text', text: `${nextBody}\n` }],
              },
            },
          },
        ])
        expect(f.counts()).toEqual({ opens: 1, closes: 1 })
        expect(f.model.requests[3]?.input.messages).toContainEqual(
          expect.objectContaining({
            role: 'tool',
            content: [{ type: 'text', text: `${nextBody}\n` }],
          }),
        )
        const events = await f.wire.result('events/read', {
          threadId: next.threadId,
          afterSeq: 0,
          limit: 32,
        })
        for (const privateValue of [
          nextBody,
          oldBody,
          f.root.replaceAll('\\', '\\\\'),
        ])
          expect(JSON.stringify(events)).not.toContain(privateValue)
      }),
    )
  })

  test(`${composition} 无目录读取权时接纳空集合且模型看不到工具`, async () => {
    await withSqliteFile((path) =>
      withSkillHost(path, composition, 'hidden', async (f) => {
        const target = await start(f.wire)
        await f.firstRequest
        expect(admitted(path, target.turnId)).toEqual({
          catalogRevision: 1,
          entries: [],
        })
        f.beginTool()
        expect(await terminal(f.wire, target)).toBe('completed')
        expect(f.model.requests[0]?.input.tools).toEqual([])
        expect(JSON.stringify(f.model.requests)).not.toContain('Public summary')
        expect(toolRows(path, target.turnId)).toEqual([])
        expect(f.counts()).toEqual({ opens: 0, closes: 0 })
      }),
    )
  })

  test.each(['changed', 'denied', 'oversize'] as const)(
    `${composition} %s 的加载结算不交付正文`,
    async (mode) => {
      await withSqliteFile((path) =>
        withSkillHost(path, composition, mode, async (f) => {
          const target = await start(f.wire)
          await f.firstRequest
          if (mode === 'changed') await f.replace(false)
          f.beginTool()
          expect(await terminal(f.wire, target)).toBe('completed')
          const outcome = toolRows(path, target.turnId)
          expect(outcome).toMatchObject([
            {
              dispatch: mode === 'denied' ? 0 : 1,
              snapshot: { status: 'failed', output: null },
            },
          ])
          if (mode !== 'denied')
            expect(outcome[0]?.snapshot.error.code).toBe(
              `skill-${mode === 'changed' ? 'changed' : 'too-large'}`,
            )
          expect(f.counts()).toEqual(
            mode === 'oversize'
              ? { opens: 1, closes: 1 }
              : { opens: 0, closes: 0 },
          )
          expect(JSON.stringify(f.model.requests)).not.toContain(oldBody)
        }),
      )
    },
  )

  test.each(['cancel', 'revoke'] as const)(
    `${composition} %s 等待原句柄关闭并丢弃正文`,
    async (mode) => {
      await withSqliteFile((path) =>
        withSkillHost(path, composition, mode, async (f) => {
          const target = await start(f.wire)
          await f.firstRequest
          f.beginTool()
          await f.reading
          expect(f.counts()).toEqual({ opens: 1, closes: 0 })
          expect(toolRows(path, target.turnId)).toMatchObject([
            { dispatch: 1, snapshot: { status: 'dispatched' } },
          ])
          if (mode === 'cancel') await f.wire.result('turn/interrupt', target)
          else f.revoke()
          expect(f.counts()).toEqual({ opens: 1, closes: 0 })
          f.resumeRead()
          expect(await terminal(f.wire, target)).toBe(
            mode === 'cancel' ? 'cancelled' : 'completed',
          )
          expect(f.counts()).toEqual({ opens: 1, closes: 1 })
          expect(toolRows(path, target.turnId)).toMatchObject([
            {
              dispatch: 1,
              snapshot: {
                status: mode === 'cancel' ? 'cancelled' : 'failed',
                output: null,
              },
            },
          ])
          expect(JSON.stringify(f.model.requests)).not.toContain(oldBody)
        }),
      )
    },
  )
}
