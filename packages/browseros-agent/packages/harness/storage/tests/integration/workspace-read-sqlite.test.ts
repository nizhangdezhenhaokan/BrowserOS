import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdir, open, rename, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { bindWindowsWorkspaceRoot } from '@browseros/harness-fs/backends/windows-read'
import {
  type BindWorkspaceRoot,
  createWorkspaceReadService,
} from '@browseros/harness-fs/service'
import { createWorkspaceReadTool } from '@browseros/harness-fs/tools/read-text'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import { toolBoundaryRejection } from '../../../core/src/tools/tool-executor'
import {
  caller,
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'

const host = 'workspace-read'
const who = caller(host)
const workspace = { namespace: 'workspace', resourceId: 'explicit-root' }
const inside = '允许交付的文本'
const outside = '根外内容不得交付'
type Mode =
  | 'read'
  | 'no-policy-grant'
  | 'no-workspace-grant'
  | 'junction'
  | 'isolation'
  | 'revoke'
  | 'cancel'

function dispatches(path: string) {
  using db = new Database(path, { readonly: true })
  return (
    db
      .query<{ count: number }, []>(
        'SELECT COUNT(*) AS count FROM harness_tool_invocations WHERE dispatch_claimed = 1',
      )
      .get()?.count ?? 0
  )
}

/** 两种装配调用同一工具与服务，实际 FileHandle 用于检查核销和关闭时序。 */
async function openFixture(
  path: string,
  composition: 'static' | 'cordis',
  mode: Mode,
  native = false,
) {
  const root = join(dirname(path), 'workspace')
  const other = join(dirname(path), 'outside')
  await Promise.all([mkdir(root), mkdir(other)])
  await Promise.all([
    writeFile(join(root, 'file.txt'), inside),
    writeFile(join(other, 'file.txt'), outside),
  ])
  if (mode === 'junction')
    await symlink(
      other,
      join(root, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  const scopes = createScopeRegistry(host)
  const sandbox = createSandboxService({ hostEpoch: host, scopes })
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let opens = 0,
    closes = 0
  async function holdRead() {
    if (mode !== 'revoke' && mode !== 'cancel') return
    entered.resolve()
    await release.promise
  }
  const bindRoot: BindWorkspaceRoot = (directory) => {
    const read = bindWindowsWorkspaceRoot(directory)
    return async (target, limit, assertCurrent) => {
      let observed = false
      try {
        return await read(target, limit, assertCurrent, async () => {
          if (observed) return
          observed = true
          expect(dispatches(path)).toBe(opens + 1)
          opens++
          await holdRead()
        })
      } finally {
        if (observed) closes++
      }
    }
  }
  const service = createWorkspaceReadService({
    hostEpoch: host,
    now: Date.now,
    sandbox,
    ...(native
      ? { bindRoot }
      : {
          async openFile(target, flags) {
            expect(dispatches(path)).toBe(opens + 1)
            const handle = await open(target, flags)
            opens++
            return {
              stat: handle.stat.bind(handle),
              async read(...args) {
                const result = await handle.read(...args)
                await holdRead()
                return result
              },
              async close() {
                await handle.close()
                closes++
              },
            }
          },
        }),
  })
  const owner = scope(host, 'read')
  const register = () =>
    service.grant({
      workspace,
      principal: owner.principal,
      authorization: owner.authorization,
      root,
      maxBytes: 128,
      isolation: mode === 'isolation' ? 'required' : 'trusted-local',
    })
  const grant = mode === 'no-workspace-grant' ? undefined : await register()
  let replacement: Awaited<ReturnType<typeof register>> | undefined
  const tool = createWorkspaceReadTool(service, toolBoundaryRejection)
  const model = modelFixture({
    toolName: tool.toolName,
    onExecute({ call: { purpose } }) {
      // 第一步结果已写回后再撤销替代授予，使下一次打开仍被拒绝。
      if (purpose.type === 'step' && purpose.step === 2) replacement?.revoke()
    },
    argumentsText: () =>
      JSON.stringify({
        path: mode === 'junction' ? 'escape/file.txt' : 'file.txt',
      }),
  })
  const fixture = loopFixture(
    path,
    model,
    false,
    undefined,
    host,
    composition === 'static' ? 'static' : 'plugin',
    tool,
    undefined,
    scopes,
  )
  const options = fixture.options
  const tools = options.tools
  if (!tools) throw new Error('缺少测试工具装配')
  const configured = {
    ...options,
    sandbox,
    core: {
      ...options.core,
      async resolveAdmissionPlan(
        ...input: Parameters<typeof options.core.resolveAdmissionPlan>
      ) {
        const result = await options.core.resolveAdmissionPlan(...input)
        if (!result.ok) return result
        return {
          ok: true as const,
          value: {
            ...result.value,
            resources: { ...result.value.resources, workspace },
          },
        }
      },
    },
    tools: {
      ...tools,
      executor: {
        ...tools.executor,
        resolveAction: ((descriptor, _args, context) =>
          descriptor.reference.toolName === tool.toolName
            ? tool.resolveAction(context)
            : undefined) satisfies typeof tools.executor.resolveAction,
      },
      readCurrent: createReadCurrentToolPolicy({
        hostEpoch: host,
        scopes,
        now: Date.now,
        async readOwnerPolicy(_live, { binding, intent }) {
          return {
            binding,
            policyRevision: intent.context.authorization.policyRevision,
            active: true,
            expiresAt: null,
            limits: { readOnly: true, effects: ['read'], capabilities: [] },
            resourceGrants:
              mode === 'no-policy-grant'
                ? []
                : [
                    {
                      resource: workspace,
                      resourceScopeId: binding.resourceScopeId,
                      active: true,
                      expiresAt: null,
                    },
                  ],
            approval: null,
          }
        },
      }),
    },
  }
  const boot = await (composition === 'static'
    ? createCoreBootstrap(configured)
    : createPluginBootstrap(configured, toolPlugin(fixture)))
  await boot.start()
  return {
    boot,
    model,
    root,
    entered: entered.promise,
    release: release.resolve,
    revoke: () => grant?.revoke(),
    async regrant() {
      replacement = await register()
    },
    opens: () => opens,
    closes: () => closes,
  }
}

async function start(boot: Awaited<ReturnType<typeof openFixture>>['boot']) {
  const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
  const { turnId } = requireSuccess(
    await boot.facade.startTurn(who, {
      threadId: thread.threadId,
      clientRequestId: 'workspace-read',
      input: [{ type: 'text', text: '读取当前工作区文本' }],
    }),
  )
  return { threadId: thread.threadId, turnId }
}

async function terminal(
  boot: Awaited<ReturnType<typeof openFixture>>['boot'],
  target: Awaited<ReturnType<typeof start>>,
) {
  const signal = AbortSignal.timeout(4000)
  for (;;) {
    signal.throwIfAborted()
    const { turn } = requireSuccess(await boot.facade.readTurn(who, target))
    if (
      ['completed', 'failed', 'cancelled', 'interrupted'].includes(turn.status)
    )
      return turn
    await Bun.sleep(5)
  }
}

/** 用独立连接核对原调用结算，保留快照供脱敏断言。 */
function verifyInvocations(path: string, mode: Mode) {
  using db = new Database(path, { readonly: true })
  const invocations = db
    .query<{ snapshot_json: string }, []>(
      'SELECT snapshot_json FROM harness_tool_invocations',
    )
    .all()
    .map(({ snapshot_json }): unknown => JSON.parse(snapshot_json))
  expect(invocations).toHaveLength(mode === 'cancel' ? 1 : 2)
  const errors: Partial<Record<Mode, string>> = {
    'no-policy-grant': 'policy-denied',
    junction: 'workspace-read-outside-workspace',
    isolation: 'workspace-read-isolation',
  }
  const expected =
    mode === 'read'
      ? {
          status: 'succeeded',
          dispatch: 'dispatched',
          output: { value: { text: inside } },
        }
      : {
          status: mode === 'cancel' ? 'cancelled' : 'failed',
          dispatch:
            mode === 'no-policy-grant' ? 'not-dispatched' : 'dispatched',
          output: null,
          error:
            mode === 'cancel'
              ? null
              : { code: errors[mode] ?? 'workspace-read-authorization' },
        }
  for (const invocation of invocations)
    expect(invocation).toMatchObject(expected)
  return invocations
}

for (const [composition, backend] of [
  ['static', 'local'],
  ['cordis', 'local'],
  ['static', 'native'],
  ['cordis', 'native'],
] as const) {
  const native = backend === 'native'
  const run = test.skipIf(
    native && (process.platform !== 'win32' || process.arch !== 'x64'),
  )
  for (const mode of [
    'read',
    'no-policy-grant',
    'no-workspace-grant',
    'junction',
    'isolation',
    'revoke',
    'cancel',
  ] as const) {
    run(
      `${composition} ${backend} 工作区读取 ${mode} 的派发、授权和真实句柄`,
      async () => {
        await withSqliteFile(async (path) => {
          const f = await openFixture(path, composition, mode, native)
          try {
            const target = await start(f.boot)
            const settled = terminal(f.boot, target)
            if (mode === 'revoke' || mode === 'cancel') {
              const reached = await Promise.race([
                f.entered.then(() => true),
                settled.then(() => false),
              ])
              expect(reached).toBe(true)
              expect(f.opens()).toBe(1)
              expect(f.closes()).toBe(0)
              if (mode === 'revoke') {
                f.revoke()
                // 下一模型步骤开始前，新授予保持有效。
                await f.regrant()
                f.revoke()
              } else
                requireSuccess(await f.boot.facade.interruptTurn(who, target))
              f.release()
            }
            const turn = await settled
            const outputs = f.model.requests.flatMap((request) =>
              request.input.messages.flatMap((message) =>
                message.role === 'tool'
                  ? message.content.map((part) => part.text)
                  : [],
              ),
            )
            const events = requireSuccess(
              await f.boot.facade.readEvents(who, {
                threadId: target.threadId,
                afterSeq: 0,
                limit: 32,
              }),
            )
            const invocations = verifyInvocations(path, mode)
            expect(f.closes()).toBe(f.opens())
            if (mode === 'read') {
              expect(turn.status).toBe('completed')
              expect(dispatches(path)).toBe(2)
              expect(f.opens()).toBe(2)
              expect(outputs).toContain(inside)
            } else {
              expect(f.opens()).toBe(
                mode === 'cancel' || mode === 'revoke' ? 1 : 0,
              )
              if (mode === 'no-policy-grant') expect(dispatches(path)).toBe(0)
              if (
                mode === 'no-workspace-grant' ||
                mode === 'junction' ||
                mode === 'isolation'
              )
                expect(dispatches(path)).toBe(2)
              if (mode === 'cancel') expect(turn.status).toBe('cancelled')
              expect(outputs).not.toContain(inside)
              expect(JSON.stringify(events)).not.toContain(inside)
              expect(JSON.stringify(invocations)).not.toContain(inside)
            }
            const transcript = JSON.stringify({ events, outputs, invocations })
            expect(transcript).not.toContain(outside)
            expect(transcript).not.toContain(
              JSON.stringify(f.root).slice(1, -1),
            )
          } finally {
            f.release()
            const result = await f.boot.shutdown({
              signal: AbortSignal.timeout(5000),
              deadlineAt: Date.now() + 5000,
            })
            expect(result.status).toBe('stopped')
          }
        })
      },
    )
  }
}

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)

function workspaceState(path: string) {
  using db = new Database(path, { readonly: true })
  return {
    owner: db
      .query<{ host_epoch: string | null }, []>(
        'SELECT host_epoch FROM harness_host_ownership',
      )
      .get()?.host_epoch,
    calls: db
      .query<{ invocation_id: string; snapshot_json: string }, []>(
        'SELECT invocation_id, snapshot_json FROM harness_tool_invocations WHERE dispatch_claimed = 1',
      )
      .all(),
  }
}

for (const composition of ['static', 'cordis'] as const) {
  windows(
    `${composition} 原生读取关闭原目录句柄后才交接 SQLite writer`,
    async () => {
      await withSqliteFile(async (path) => {
        const f = await openFixture(path, composition, 'cancel', true)
        const moved = join(dirname(path), 'closed-workspace')
        const close = (ms: number) =>
          f.boot.shutdown({
            signal: AbortSignal.timeout(ms),
            deadlineAt: Date.now() + ms,
          })
        try {
          await start(f.boot)
          await f.entered
          const original = workspaceState(path)
          expect(original.owner).toBe(host)
          expect(original.calls).toHaveLength(1)
          // 原 NTFS 目录句柄拒绝重命名，以独立 I/O 观察其真实生命周期。
          await expect(rename(f.root, moved)).rejects.toThrow()
          expect((await close(20)).status).toBe('incomplete')
          expect(workspaceState(path).owner).toBe(host)
          expect(f.closes()).toBe(0)
          f.release()
          expect((await close(5000)).status).toBe('stopped')
          await rename(f.root, moved)
          expect(workspaceState(path).owner).toBeNull()
          expect(f.opens()).toBe(1)
          expect(f.closes()).toBe(1)
          const successor = await createSqliteStorage(
            sqliteOptions(path, 'native-read-successor'),
          )
          try {
            const state = workspaceState(path)
            expect(state.owner).toBe('native-read-successor')
            expect(
              state.calls.map(({ invocation_id }) => invocation_id),
            ).toEqual(original.calls.map(({ invocation_id }) => invocation_id))
            expect(state.calls[0]?.snapshot_json).not.toContain(inside)
          } finally {
            await successor.owner.close()
          }
        } finally {
          f.release()
          expect((await close(5000)).status).toBe('stopped')
        }
      })
    },
    12_000,
  )
}
