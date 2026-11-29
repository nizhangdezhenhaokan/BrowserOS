import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { dirname } from 'node:path'
import type { SandboxLease } from '@browseros/harness-sandbox/api'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import type { SubprocessResult } from '@browseros/harness-subprocess/api'
import { startLocalSubprocess } from '@browseros/harness-subprocess/backends/local'
import { createSubprocessService } from '@browseros/harness-subprocess/service'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import {
  caller,
  coreOptions,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'

type Composition = 'static' | 'cordis'
type Case =
  | 'success'
  | 'read-only'
  | 'revoked'
  | 'isolation'
  | 'shutdown'
  | 'interrupt'

const host = 'managed-process'
// Windows 冷启动 Bun 子进程偶尔超过 12 秒。真实进程用例为两次启动预留预算。
const invocationTimeoutMs = 30_000
const turnTimeoutMs = 2 * invocationTimeoutMs + 5000

function closing(ms = 5000) {
  return { signal: new AbortController().signal, deadlineAt: Date.now() + ms }
}

function sqliteState(path: string) {
  using db = new Database(path, { readonly: true })
  return {
    owner: db.query('SELECT host_epoch FROM harness_host_ownership').get(),
    dispatches: db
      .query(
        'SELECT COUNT(*) AS count FROM harness_tool_invocations WHERE dispatch_claimed = 1',
      )
      .get(),
  }
}

/** 同一工具实现通过真实静态注册或 Cordis Fiber，调用同一个受管进程服务。 */
async function open(path: string, composition: Composition, mode: Case) {
  const scopes = createScopeRegistry(host)
  const sandbox = createSandboxService({ hostEpoch: host, scopes })
  const core = coreOptions(host)
  const owner = scope(host, 'write')
  const invoked = Promise.withResolvers<void>()
  const allowTool = Promise.withResolvers<void>()
  const spawned = Promise.withResolvers<number | null>()
  const childClosed =
    Promise.withResolvers<
      Awaited<ReturnType<typeof startLocalSubprocess>['finished']>
    >()
  const allowDrain = Promise.withResolvers<void>()
  const sandboxDraining = Promise.withResolvers<void>()
  let retainedLease: SandboxLease | undefined
  const results: SubprocessResult[] = []
  let launches = 0
  const service = createSubprocessService({
    hostEpoch: host,
    maxActive: 1,
    now: core.clock.now,
    scheduleDeadline: core.scheduleDeadline,
    sandbox,
    async run(command, signal) {
      launches++
      expect(sqliteState(path).owner).toEqual({ host_epoch: host })
      expect(sqliteState(path).dispatches).toEqual({ count: launches })
      const child = startLocalSubprocess(command, signal)
      void child.started.then(spawned.resolve)
      const result = await child.finished
      childClosed.resolve(result)
      if (mode === 'shutdown') await allowDrain.promise
      return result
    },
  })
  const grant = service.grant({
    commandId: 'fixed-probe',
    principal: owner.principal,
    authorization: owner.authorization,
    timeoutMs: invocationTimeoutMs,
    command: {
      executable: process.execPath,
      args: [
        '--no-env-file',
        '-e',
        mode === 'shutdown' || mode === 'interrupt'
          ? 'setInterval(() => {}, 1000)'
          : "process.stdout.write('fixed stdout'); process.stderr.write('fixed stderr')",
      ],
      cwd: dirname(path),
      env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
      maxOutputBytes: 64,
    },
  })
  const fixture = loopFixture(
    path,
    modelFixture(),
    false,
    undefined,
    host,
    composition === 'cordis' ? 'plugin' : 'static',
    {
      inputSchema: { type: 'integer' },
      effects: ['process'],
      timeoutMs: invocationTimeoutMs,
      async execute(intent, signal) {
        invoked.resolve()
        if (mode === 'revoked') await allowTool.promise
        if (mode === 'shutdown' && !retainedLease) {
          // 模拟还在收尾的 Host 资源，独立验证 Core 完成后 Boot 仍排空租约。
          const witness = sandbox.acquire(
            intent,
            'trusted-local',
            signal,
            new AbortController().signal,
          )
          if (witness.status !== 'acquired') throw new Error('无法取得验收租约')
          retainedLease = witness.lease
        }
        const result = await service.execute(
          intent,
          'fixed-probe',
          mode === 'isolation' ? 'required' : 'trusted-local',
          signal,
        )
        results.push(result)
        if (result.status !== 'exited' || result.exit.exitCode !== 0)
          throw new Error('固定进程未正常退出')
        return {
          value: result.exit.exitCode,
          modelContent: [{ type: 'text', text: result.exit.stdout.text }],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'unknown', resources: [] },
        }
      },
    },
    undefined,
    scopes,
  )
  const options = {
    ...fixture.options,
    subprocess: service,
    sandbox: {
      stop: sandbox.stop,
      drain() {
        sandboxDraining.resolve()
        return sandbox.drain()
      },
    },
    core: {
      ...fixture.options.core,
      async resolveAdmissionPlan(
        ...args: Parameters<typeof core.resolveAdmissionPlan>
      ) {
        const plan = await core.resolveAdmissionPlan(...args)
        if (!plan.ok) return plan
        return {
          ok: true as const,
          value: {
            ...plan.value,
            authorization: {
              ...plan.value.authorization,
              readOnly: mode === 'read-only',
            },
          },
        }
      },
    },
  }
  const boot = await (composition === 'static'
    ? createCoreBootstrap(options)
    : createPluginBootstrap(options, toolPlugin(fixture)))
  await boot.start()
  return {
    boot,
    invoked: invoked.promise,
    allowTool: () => allowTool.resolve(),
    childClosed: childClosed.promise,
    allowDrain: () => allowDrain.resolve(),
    sandboxDraining: sandboxDraining.promise,
    releaseLease: () => retainedLease?.[Symbol.dispose](),
    spawned: spawned.promise,
    revoke: grant.revoke,
    results,
    launches: () => launches,
    registered: () =>
      fixture.tool.registry.find(
        fixture.tool.definition.scopeId,
        fixture.tool.definition.toolName,
      ),
  }
}

async function start(boot: Awaited<ReturnType<typeof open>>['boot']) {
  const who = caller(host)
  const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
  const { turnId } = requireSuccess(
    await boot.facade.startTurn(who, {
      threadId: thread.threadId,
      clientRequestId: 'fixed-process',
      input: [{ type: 'text', text: '运行已授权的固定命令' }],
      budget: { timeoutMs: turnTimeoutMs },
    }),
  )
  return { threadId: thread.threadId, turnId }
}

async function terminal(
  boot: Awaited<ReturnType<typeof open>>['boot'],
  target: Awaited<ReturnType<typeof start>>,
) {
  const deadline = AbortSignal.timeout(turnTimeoutMs)
  for (;;) {
    deadline.throwIfAborted()
    const { turn } = requireSuccess(
      await boot.facade.readTurn(caller(host), target),
    )
    if (
      ['completed', 'failed', 'cancelled', 'interrupted'].includes(turn.status)
    )
      return turn
    await Bun.sleep(5)
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} Executor 先核销，再派发固定本地进程`,
    async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, 'success')
        try {
          expect(
            (await terminal(fixture.boot, await start(fixture.boot))).status,
          ).toBe('completed')
          expect(fixture.launches()).toBe(2)
          expect(fixture.results).toEqual(
            Array(2).fill({
              status: 'exited',
              exit: {
                exitCode: 0,
                signal: null,
                stdout: { text: 'fixed stdout', omittedBytes: 0 },
                stderr: { text: 'fixed stderr', omittedBytes: 0 },
              },
            }),
          )
        } finally {
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
      })
    },
    turnTimeoutMs + 5000,
  )

  for (const mode of ['read-only', 'revoked', 'isolation'] as const) {
    test(`${composition} ${mode} 时零实际启动`, async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, mode)
        try {
          const target = await start(fixture.boot)
          if (mode === 'revoked') {
            await fixture.invoked
            fixture.revoke()
            fixture.allowTool()
          }
          await terminal(fixture.boot, target)
          expect(fixture.launches()).toBe(0)
          if (mode === 'read-only') {
            expect(fixture.results).toEqual([])
            expect(sqliteState(path).dispatches).toEqual({ count: 0 })
          } else {
            expect(fixture.results[0]).toEqual({
              status: 'denied',
              reason: mode === 'revoked' ? 'authorization' : 'isolation',
            })
          }
        } finally {
          fixture.allowTool()
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
      })
    })
  }

  test(
    `${composition} Turn 取消后观察到原进程实际退出`,
    async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, 'interrupt')
        try {
          const target = await start(fixture.boot)
          const pid = await fixture.spawned
          if (!pid) throw new Error('未观察到子进程实际启动')
          expect(process.kill(pid, 0)).toBe(true)
          requireSuccess(
            await fixture.boot.facade.interruptTurn(caller(host), target),
          )
          expect((await terminal(fixture.boot, target)).status).toBe(
            'cancelled',
          )
          expect(fixture.results).toMatchObject([
            { status: 'cancelled', exit: { signal: expect.any(String) } },
          ])
          expect(() => process.kill(pid, 0)).toThrow()
          expect(fixture.launches()).toBe(1)
        } finally {
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
      })
    },
    invocationTimeoutMs + 5000,
  )

  test(
    `${composition} 限时 shutdown 后保留插件和 SQLite，重试等待原进程任务`,
    async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, 'shutdown')
        try {
          await start(fixture.boot)
          const pid = await fixture.spawned
          if (!pid) throw new Error('未观察到子进程实际启动')
          expect((await fixture.boot.shutdown(closing(20))).status).toBe(
            'incomplete',
          )
          expect(await fixture.childClosed).toMatchObject({
            status: 'exited',
            exit: { signal: expect.any(String) },
          })
          expect(() => process.kill(pid, 0)).toThrow()
          expect(fixture.registered()).toBeDefined()
          expect(sqliteState(path).owner).toEqual({ host_epoch: host })
          fixture.allowDrain()
          const final = fixture.boot.shutdown(closing())
          expect(
            await Promise.race([
              fixture.sandboxDraining.then(() => 'draining'),
              final.then((result) => result.status),
            ]),
          ).toBe('draining')
          expect((await fixture.boot.shutdown(closing(20))).status).toBe(
            'incomplete',
          )
          expect(fixture.registered()).toBeDefined()
          expect(sqliteState(path).owner).toEqual({ host_epoch: host })
          fixture.releaseLease()
          expect((await final).status).toBe('stopped')
          if (composition === 'cordis')
            expect(fixture.registered()).toBeUndefined()
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
          expect(fixture.launches()).toBe(1)
        } finally {
          fixture.releaseLease()
          fixture.allowDrain()
          await fixture.boot.shutdown(closing())
        }
      })
    },
    invocationTimeoutMs + 5000,
  )
}
