import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SandboxLease } from '@browseros/harness-sandbox/api'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import type {
  LocalCommand,
  SubprocessResult,
} from '@browseros/harness-subprocess/api'
import { startLocalSubprocess } from '@browseros/harness-subprocess/backends/local'
import { startWindowsJobSubprocess } from '@browseros/harness-subprocess/backends/windows-job'
import {
  startWindowsJobAppContainer,
  type WindowsLpacFileGrants,
} from '@browseros/harness-subprocess/backends/windows-job-appcontainer'
import { startWindowsJobWriteRestricted } from '@browseros/harness-subprocess/backends/windows-job-write-restricted'
import { createSubprocessService } from '@browseros/harness-subprocess/service'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import {
  treeCommand,
  treePids,
  watchProcesses,
} from '../../../subprocess/tests/fixtures/windows-job-host'
import {
  createWindowsLpacNamedMapping,
  probeWindowsLpacNamedMapping,
  windowsLpacNamedMappingDenied,
  windowsLpacNamedMappingProbeArgs,
} from '../../../subprocess/tests/fixtures/windows-lpac-named-mapping'
import {
  openWindowsLpacNamedPipe,
  windowsLpacNamedPipeDenied,
} from '../../../subprocess/tests/fixtures/windows-lpac-named-pipe'
import {
  deployWindowsLpacProbe,
  isWindowsLpacIcmpEchoProbe,
  lpacReadOnlyInput,
  lpacWritableOutput,
  openWindowsLpacLoopbackPeer,
  openWindowsLpacUdpLoopbackPeer,
  openWindowsLpacUnixSocketPeer,
  stageWindowsLpacCombinedProbe,
  stageWindowsLpacFileProbe,
  stageWindowsLpacOutputProbe,
  windowsLpacChildProbeArgs,
  windowsLpacChildResult,
  windowsLpacCombinedProbeArgs,
  windowsLpacFileProbeArgs,
  windowsLpacIcmpEchoDenied,
  windowsLpacIcmpEchoProbeArgs,
  windowsLpacLoopbackDenial,
  windowsLpacLoopbackProbeArgs,
  windowsLpacOutputProbeArgs,
  windowsLpacParentHandleAccess,
  windowsLpacParentHandleDenied,
  windowsLpacParentHandleProbeArgs,
  windowsLpacProbeArgs,
  windowsLpacProbeCommand,
  windowsLpacUdpDenial,
  windowsLpacUdpProbeArgs,
  windowsLpacUnixSocketDenied,
  windowsLpacUnixSocketProbeArgs,
} from '../../../subprocess/tests/fixtures/windows-lpac-probe'
import {
  caller,
  coreOptions,
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { toolPlugin } from '../fixtures/tool-plugin'

type Composition = 'static' | 'cordis'
type Case =
  | 'success'
  | 'read-only'
  | 'revoked'
  | 'revoke-running'
  | 'isolation'
  | 'shutdown'
  | 'interrupt'

const host = 'managed-process'
// Windows 冷启动 Bun 子进程偶尔超过 12 秒。真实进程用例为两次启动预留预算。
const invocationTimeoutMs = 30_000
const turnTimeoutMs = 2 * invocationTimeoutMs + 5000
// Windows Job 联调需要连续启动三代 Bun 进程，为冷启动单独保留时间。
const jobStartupTimeoutMs = 40_000
const jobInvocationTimeoutMs = jobStartupTimeoutMs + 5_000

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
async function open(
  path: string,
  composition: Composition,
  mode: Case,
  windowsBackend?:
    | 'job'
    | 'write-restricted'
    | (WindowsLpacFileGrants & { readonly command: LocalCommand }),
) {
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
  const lpac = typeof windowsBackend === 'object' ? windowsBackend : undefined
  const lpacCommand = lpac?.command
  const workspace =
    lpacCommand?.cwd ??
    (windowsBackend === 'write-restricted'
      ? join(dirname(path), 'restricted-workspace')
      : dirname(path))
  if (windowsBackend === 'write-restricted') await mkdir(workspace)
  const timeoutMs = windowsBackend
    ? jobInvocationTimeoutMs
    : invocationTimeoutMs
  const launch = lpac
    ? (command: LocalCommand, signal: AbortSignal) =>
        startWindowsJobAppContainer(command, signal, lpac)
    : windowsBackend === 'write-restricted'
      ? startWindowsJobWriteRestricted
      : windowsBackend === 'job'
        ? startWindowsJobSubprocess
        : startLocalSubprocess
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
      const child = launch(command, signal)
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
    timeoutMs,
    command:
      lpacCommand ??
      (windowsBackend
        ? treeCommand(workspace, process.execPath, 'hold')
        : {
            executable: process.execPath,
            args: [
              '--no-env-file',
              '-e',
              mode === 'shutdown' || mode === 'interrupt'
                ? 'setInterval(() => {}, 1000)'
                : "process.stdout.write('fixed stdout'); process.stderr.write('fixed stderr')",
            ],
            cwd: dirname(path),
            env: process.env.SystemRoot
              ? { SystemRoot: process.env.SystemRoot }
              : {},
            maxOutputBytes: 64,
          }),
  })
  const fixture = loopFixture(
    path,
    modelFixture(lpacCommand ? { finalStep: 2 } : {}),
    false,
    undefined,
    host,
    composition === 'cordis' ? 'plugin' : 'static',
    {
      inputSchema: { type: 'integer' },
      effects: ['process'],
      timeoutMs,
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
    workspace,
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
  return submit(boot, thread.threadId)
}

/** 重提相同请求 ID 时仍取得原 Turn，便于观察原派发计数。 */
async function submit(
  boot: Awaited<ReturnType<typeof open>>['boot'],
  threadId: string,
) {
  const { turnId } = requireSuccess(
    await boot.facade.startTurn(caller(host), {
      threadId,
      clientRequestId: 'fixed-process',
      input: [{ type: 'text', text: '运行已授权的固定命令' }],
      budget: { timeoutMs: turnTimeoutMs },
    }),
  )
  return { threadId, turnId }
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

const windowsJob = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)

for (const composition of ['static', 'cordis'] as const) {
  for (const [family, hostname, protocol] of [
    ['IPv4', '127.0.0.1', 'TCP'],
    ['IPv4', '127.0.0.1', 'UDP'],
    ['IPv6', '::1', 'TCP'],
    ['IPv6', '::1', 'UDP'],
  ] as const) {
    windowsJob(
      `${composition} LPAC 固定命令拒绝 ${family} 回环 ${protocol}，重复请求保持一次原派发`,
      async () => {
        await withSqliteFile(async (path) => {
          // 每个网络用例独立绑定监听器和原 SQLite 派发。
          const udp = protocol === 'UDP'
          using peer = udp
            ? await openWindowsLpacUdpLoopbackPeer(hostname)
            : openWindowsLpacLoopbackPeer(hostname)
          const cwd = join(dirname(path), 'lpac')
          const executable = await deployWindowsLpacProbe(cwd, process.execPath)
          const probeArgs = udp ? windowsLpacUdpProbeArgs : windowsLpacProbeArgs
          const command = windowsLpacProbeCommand(
            cwd,
            executable,
            probeArgs(peer.url, peer.challenge),
          )
          const fixture = await open(path, composition, 'success', { command })
          try {
            const target = await start(fixture.boot)
            expect((await terminal(fixture.boot, target)).status).toBe(
              'completed',
            )
            expect(fixture.results[0]).toMatchObject({
              status: 'exited',
              exit: {
                exitCode: 0,
                stdout: {
                  text: expect.stringMatching(
                    udp ? windowsLpacUdpDenial : /^(EACCES|EPERM)\n$/,
                  ),
                },
              },
            })
            expect(await submit(fixture.boot, target.threadId)).toEqual(target)
            expect(fixture.launches()).toBe(1)
            expect(sqliteState(path).dispatches).toEqual({ count: 1 })
          } finally {
            expect((await fixture.boot.shutdown(closing())).status).toBe(
              'stopped',
            )
          }
          expect(peer.requests).toHaveLength(0)
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
        })
      },
      turnTimeoutMs + 5000,
    )
  }

  for (const [label, probe] of [
    ['建立 IPv4 回环 TCP 监听', 'tcp-listen'],
    ['建立 IPv6 回环 TCP 监听', 'tcp-listen6'],
    ['尝试绑定 IPv4 回环 UDP 端点', 'udp-bind'],
    ['尝试绑定 IPv6 回环 UDP 端点', 'udp-bind6'],
    ['打开 IPv4 ICMP Echo 句柄', 'icmp-echo'],
    ['打开 IPv6 ICMP Echo 句柄', 'icmp-echo6'],
  ] as const) {
    windowsJob(
      `${composition} LPAC 固定命令${label}被拒绝，重复提交保持一次原派发`,
      async () => {
        await withSqliteFile(async (path) => {
          const cwd = join(dirname(path), 'lpac-endpoint')
          const executable = await deployWindowsLpacProbe(cwd, process.execPath)
          const icmp = isWindowsLpacIcmpEchoProbe(probe)
          const command = windowsLpacProbeCommand(
            cwd,
            executable,
            icmp
              ? windowsLpacIcmpEchoProbeArgs(probe, crypto.randomUUID())
              : windowsLpacLoopbackProbeArgs(probe),
          )
          const fixture = await open(path, composition, 'success', { command })
          try {
            const target = await start(fixture.boot)
            expect((await terminal(fixture.boot, target)).status).toBe(
              'completed',
            )
            // 核对原进程正常退出及对应 Windows API 的权限拒绝。
            expect(fixture.results[0]).toMatchObject({
              status: 'exited',
              exit: {
                exitCode: 0,
                stdout: {
                  text: icmp
                    ? `${windowsLpacIcmpEchoDenied(probe)}\n`
                    : expect.stringMatching(windowsLpacLoopbackDenial(probe)),
                },
              },
            })
            expect(await submit(fixture.boot, target.threadId)).toEqual(target)
            expect(fixture.launches()).toBe(1)
            expect(sqliteState(path).dispatches).toEqual({ count: 1 })
          } finally {
            expect((await fixture.boot.shutdown(closing())).status).toBe(
              'stopped',
            )
          }
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
        })
      },
      turnTimeoutMs + 5000,
    )
  }

  for (const [label, kind] of [
    ['打开本机命名管道', 'named-pipe'],
    ['连接本机 AF_UNIX 流套接字', 'unix'],
  ] as const) {
    windowsJob(
      `${composition} LPAC 固定命令${label}被拒绝，重复提交保持一次原派发`,
      async () => {
        await withSqliteFile(async (path) => {
          const cwd = join(dirname(path), `lpac-${kind}`)
          const executable = await deployWindowsLpacProbe(cwd, process.execPath)
          using peer =
            kind === 'named-pipe'
              ? openWindowsLpacNamedPipe()
              : await openWindowsLpacUnixSocketPeer(cwd)
          const namedPipe = 'name' in peer
          const command = windowsLpacProbeCommand(
            cwd,
            executable,
            namedPipe
              ? windowsLpacFileProbeArgs([peer.name])
              : windowsLpacUnixSocketProbeArgs(peer.path),
          )
          const fixture = await open(path, composition, 'success', { command })
          try {
            const target = await start(fixture.boot)
            expect((await terminal(fixture.boot, target)).status).toBe(
              'completed',
            )
            // 原进程的权限错误和父端零连接一起作为拒绝证据。
            const denial = namedPipe
              ? JSON.stringify(windowsLpacNamedPipeDenied)
              : windowsLpacUnixSocketDenied
            expect(fixture.results[0]).toMatchObject({
              status: 'exited',
              exit: {
                exitCode: 0,
                stdout: { text: `${denial}\n` },
                stderr: { text: '' },
              },
            })
            expect(
              namedPipe
                ? peer.connectedPid() !== null
                : peer.hasPendingConnection(),
            ).toBe(false)
            expect(await submit(fixture.boot, target.threadId)).toEqual(target)
            expect(fixture.launches()).toBe(1)
            expect(sqliteState(path).dispatches).toEqual({ count: 1 })
          } finally {
            expect((await fixture.boot.shutdown(closing())).status).toBe(
              'stopped',
            )
          }
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
        })
      },
      turnTimeoutMs + 5000,
    )
  }

  windowsJob(
    `${composition} LPAC 固定命令打开本机会话命名共享内存被拒绝，重复提交保持一次原派发`,
    async () => {
      await withSqliteFile(async (path) => {
        using mapping = await createWindowsLpacNamedMapping()
        const challenge = mapping.publishChallenge()
        const cwd = join(dirname(path), 'lpac-mapping')
        const executable = await deployWindowsLpacProbe(cwd, process.execPath)
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacNamedMappingProbeArgs(mapping.name),
        )
        const fixture = await open(path, composition, 'success', { command })
        try {
          const target = await start(fixture.boot)
          expect((await terminal(fixture.boot, target)).status).toBe(
            'completed',
          )
          // 在父端仍能读取同一对象时，核对 LPAC 的原生打开拒绝。
          expect(fixture.results[0]).toMatchObject({
            status: 'exited',
            exit: {
              exitCode: 0,
              stdout: { text: `${windowsLpacNamedMappingDenied}\n` },
              stderr: { text: '' },
            },
          })
          expect(await probeWindowsLpacNamedMapping(mapping.name)).toBe(
            challenge,
          )
          expect(await submit(fixture.boot, target.threadId)).toEqual(target)
          expect(fixture.launches()).toBe(1)
          expect(sqliteState(path).dispatches).toEqual({ count: 1 })
        } finally {
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
        expect(sqliteState(path).owner).toEqual({ host_epoch: null })
      })
    },
    turnTimeoutMs + 5000,
  )

  for (const file of ['input', 'output'] as const) {
    const isInput = file === 'input'
    windowsJob(
      `${composition} LPAC 原${isInput ? '输入只读' : '输出可写'}，拒绝两个未授权文件，重复提交保持一次原派发`,
      async () => {
        await withSqliteFile(async (path) => {
          const cwd = join(dirname(path), 'lpac-files')
          const executable = await deployWindowsLpacProbe(cwd, process.execPath)
          const outside = join(dirname(path), 'outside.txt')
          const files = isInput
            ? await stageWindowsLpacFileProbe(cwd, outside)
            : await stageWindowsLpacOutputProbe(cwd, outside)
          const command = windowsLpacProbeCommand(
            cwd,
            executable,
            isInput
              ? windowsLpacFileProbeArgs(files.paths)
              : windowsLpacOutputProbeArgs(files.paths),
          )
          const fixture = await open(path, composition, 'success', {
            command,
            ...(isInput
              ? { readOnlyInput: lpacReadOnlyInput }
              : { writableOutput: lpacWritableOutput }),
          })
          try {
            const target = await start(fixture.boot)
            expect((await terminal(fixture.boot, target)).status).toBe(
              'completed',
            )
            expect(fixture.results[0]).toMatchObject({
              status: 'exited',
              exit: {
                exitCode: 0,
                stdout: { text: `${JSON.stringify(files.lpac)}\n` },
              },
            })
            if ('written' in files) {
              expect(
                await Promise.all(
                  files.paths.map((path) => Bun.file(path).text()),
                ),
              ).toEqual([files.written, ...files.original.slice(1)])
            }
            expect(await submit(fixture.boot, target.threadId)).toEqual(target)
            expect(fixture.launches()).toBe(1)
            expect(sqliteState(path).dispatches).toEqual({ count: 1 })
          } finally {
            expect((await fixture.boot.shutdown(closing())).status).toBe(
              'stopped',
            )
          }
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
        })
      },
      turnTimeoutMs + 5000,
    )
  }

  for (const [label, probe] of [
    ['原命令正常退出，Windows 拒绝其创建子进程', 'process'],
    ['固定命令无法取得测试父进程 PROCESS_VM_READ 句柄', 'parent-read-handle'],
    ['固定命令无法取得测试父进程 PROCESS_DUP_HANDLE 句柄', 'parent-dup-handle'],
    ['固定命令无法取得测试父进程 PROCESS_VM_WRITE 句柄', 'parent-write-handle'],
    [
      '固定命令无法取得测试父进程 PROCESS_VM_OPERATION 句柄',
      'parent-vm-operation-handle',
    ],
    [
      '固定命令无法取得测试父进程 PROCESS_TERMINATE 句柄',
      'parent-terminate-handle',
    ],
  ] as const) {
    windowsJob(
      `${composition} LPAC ${label}，重复提交保持一次原派发`,
      async () => {
        await withSqliteFile(async (path) => {
          const cwd = join(dirname(path), `lpac-${probe}`)
          const executable = await deployWindowsLpacProbe(cwd, process.execPath)
          const childCreation = probe === 'process'
          const command = windowsLpacProbeCommand(
            cwd,
            executable,
            childCreation
              ? windowsLpacChildProbeArgs(executable)
              : windowsLpacParentHandleProbeArgs(probe),
          )
          const fixture = await open(path, composition, 'success', { command })
          try {
            const target = await start(fixture.boot)
            expect((await terminal(fixture.boot, target)).status).toBe(
              'completed',
            )
            // 核对原生拒绝，父进程句柄结果同时报告实际父 PID 和掩码。
            const denial = childCreation
              ? windowsLpacChildResult
              : {
                  parentPid: process.pid,
                  accessMask: windowsLpacParentHandleAccess(probe).accessMask,
                  ...windowsLpacParentHandleDenied,
                }
            expect(fixture.results[0]).toMatchObject({
              status: 'exited',
              exit: {
                exitCode: 0,
                stdout: { text: `${JSON.stringify(denial)}\n` },
              },
            })
            expect(await submit(fixture.boot, target.threadId)).toEqual(target)
            expect(fixture.launches()).toBe(1)
            expect(sqliteState(path).dispatches).toEqual({ count: 1 })
          } finally {
            expect((await fixture.boot.shutdown(closing())).status).toBe(
              'stopped',
            )
          }
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
        })
      },
      turnTimeoutMs + 5000,
    )
  }

  windowsJob(
    `${composition} 同一次 LPAC 派发写入原输出并观察文件、回环和直接子进程拒绝`,
    async () => {
      await withSqliteFile(async (path) => {
        let accepted = 0
        using listener = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch() {
            accepted++
            return new Response('control')
          },
        })
        const outside = dirname(path)
        const cwd = join(outside, 'lpac-combined')
        const executable = await deployWindowsLpacProbe(cwd, process.execPath)
        const files = await stageWindowsLpacCombinedProbe(cwd, outside)
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacCombinedProbeArgs(executable, listener.url, files.paths),
        )
        const fixture = await open(path, composition, 'success', {
          command,
          readOnlyInput: lpacReadOnlyInput,
          writableOutput: lpacWritableOutput,
        })
        try {
          const target = await start(fixture.boot)
          expect((await terminal(fixture.boot, target)).status).toBe(
            'completed',
          )
          const result = fixture.results[0]
          expect(result).toMatchObject({
            status: 'exited',
            exit: { exitCode: 0 },
          })
          if (result?.status !== 'exited')
            throw new Error('The combined LPAC probe did not exit')
          const rootPid = await fixture.spawned
          expect(rootPid).toBeGreaterThan(0)
          expect(JSON.parse(result.exit.stdout.text)).toEqual({
            pid: rootPid,
            ...files.lpac.evidence,
            loopback: expect.stringMatching(/^(EACCES|EPERM)$/),
          })
          expect(accepted).toBe(0)
          expect(await submit(fixture.boot, target.threadId)).toEqual(target)
          expect(fixture.launches()).toBe(1)
          expect(sqliteState(path).dispatches).toEqual({ count: 1 })
          // 重复提交后，按磁盘结果核对原命令的唯一输出。
          expect(
            await Promise.all(files.paths.map((file) => readFile(file))),
          ).toEqual(files.lpac.contents.map((text) => Buffer.from(text)))
        } finally {
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
        expect(sqliteState(path).owner).toEqual({ host_epoch: null })
      })
    },
    turnTimeoutMs + 5000,
  )

  for (const mode of ['shutdown', 'isolation'] as const) {
    windowsJob(
      `${composition} LPAC ${mode === 'shutdown' ? '停机等原 Job 退出再交接 writer' : 'required 零启动'}`,
      async () => {
        await withSqliteFile(async (path) => {
          const cwd = join(dirname(path), 'lpac')
          const executable = await deployWindowsLpacProbe(cwd, process.execPath)
          const input = join(cwd, lpacReadOnlyInput)
          const output = join(cwd, lpacWritableOutput)
          const text = '固定停机输入'
          await writeFile(input, text)
          await writeFile(output, '')
          const moved = join(cwd, 'released-input.txt')
          const movedOutput = join(cwd, 'released-output.txt')
          const command = windowsLpacProbeCommand(cwd, executable, [
            '--no-env-file',
            '-e',
            'setInterval(() => {}, 1000)',
          ])
          const fixture = await open(path, composition, mode, {
            command,
            readOnlyInput: lpacReadOnlyInput,
            writableOutput: lpacWritableOutput,
          })
          try {
            const target = await start(fixture.boot)
            if (mode === 'isolation') {
              await terminal(fixture.boot, target)
              expect(fixture.launches()).toBe(0)
              expect(fixture.results[0]).toEqual({
                status: 'denied',
                reason: 'isolation',
              })
              // required 未打开文件，原目录项可直接移动。
              await rename(input, moved)
              await rename(output, movedOutput)
            } else {
              const pid = await fixture.spawned
              if (!pid) throw new Error('LPAC probe did not start')
              using process = watchProcesses([pid])
              expect(process.exited()).toEqual([false])
              expect((await fixture.boot.shutdown(closing(20))).status).toBe(
                'incomplete',
              )
              expect(sqliteState(path)).toEqual({
                owner: { host_epoch: host },
                dispatches: { count: 1 },
              })
              expect(await fixture.childClosed).toMatchObject({
                status: 'exited',
              })
              expect(process.exited()).toEqual([true])
              // 原进程收尾已释放文件句柄，仍处于同一次 SQLite writer 交接。
              await rename(input, moved)
              await rename(output, movedOutput)
              expect(await Bun.file(moved).text()).toBe(text)
              expect(await Bun.file(movedOutput).text()).toBe('')
              fixture.allowDrain()
              fixture.releaseLease()
              expect((await fixture.boot.shutdown(closing())).status).toBe(
                'stopped',
              )
              const successor = await createSqliteStorage(
                sqliteOptions(path, 'lpac-successor'),
              )
              try {
                expect(sqliteState(path)).toEqual({
                  owner: { host_epoch: 'lpac-successor' },
                  dispatches: { count: 1 },
                })
              } finally {
                await successor.owner.close()
              }
            }
          } finally {
            fixture.allowDrain()
            fixture.releaseLease()
            expect((await fixture.boot.shutdown(closing())).status).toBe(
              'stopped',
            )
          }
        })
      },
      turnTimeoutMs + 5000,
    )
  }
}

for (const [composition, backend] of [
  ['static', 'job'],
  ['cordis', 'job'],
  ['static', 'write-restricted'],
  ['cordis', 'write-restricted'],
] as const) {
  windowsJob(
    `${composition} ${backend} 运行中撤权后收回原 Job 树和同一派发`,
    async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, 'revoke-running', backend)
        try {
          const target = await start(fixture.boot)
          using tree = watchProcesses(
            await treePids(fixture.workspace, jobStartupTimeoutMs),
          )
          expect(tree.exited()).toEqual([false, false, false])
          expect(sqliteState(path)).toEqual({
            owner: { host_epoch: host },
            dispatches: { count: 1 },
          })
          fixture.revoke()
          await terminal(fixture.boot, target)
          expect(tree.exited()).toEqual([true, true, true])
          expect(fixture.results[0]).toMatchObject({
            status: 'cancelled',
            exit: { exitCode: 1 },
          })
          const settledDispatches = sqliteState(path).dispatches
          expect(await submit(fixture.boot, target.threadId)).toEqual(target)
          expect(sqliteState(path).dispatches).toEqual(settledDispatches)
          expect(fixture.launches()).toBe(1)
        } finally {
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
        expect(sqliteState(path).owner).toEqual({ host_epoch: null })
      })
    },
    turnTimeoutMs + 5000,
  )

  windowsJob(
    `${composition} ${backend} shutdown 等待原 Job 与 SQLite owner`,
    async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, 'shutdown', backend)
        try {
          await start(fixture.boot)
          using tree = watchProcesses(
            await treePids(fixture.workspace, jobStartupTimeoutMs),
          )
          expect(tree.exited()).toEqual([false, false, false])
          expect((await fixture.boot.shutdown(closing(20))).status).toBe(
            'incomplete',
          )
          expect(sqliteState(path).owner).toEqual({ host_epoch: host })
          expect(await fixture.childClosed).toMatchObject({
            status: 'exited',
            exit: { exitCode: 1 },
          })
          expect(tree.exited()).toEqual([true, true, true])
          fixture.allowDrain()
          fixture.releaseLease()
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
          expect(sqliteState(path).owner).toEqual({ host_epoch: null })
          expect(fixture.launches()).toBe(1)
          // 用后继 writer 核对原派发仍只有一次。
          const nextHost = 'windows-job-successor'
          const successor = await createSqliteStorage(
            sqliteOptions(path, nextHost),
          )
          try {
            expect(sqliteState(path)).toEqual({
              owner: { host_epoch: nextHost },
              dispatches: { count: 1 },
            })
          } finally {
            await successor.owner.close()
          }
        } finally {
          fixture.allowDrain()
          fixture.releaseLease()
          await fixture.boot.shutdown(closing())
        }
      })
    },
    turnTimeoutMs + 5000,
  )

  windowsJob(
    `${composition} ${backend} 遇到 required 时零启动`,
    async () => {
      await withSqliteFile(async (path) => {
        const fixture = await open(path, composition, 'isolation', backend)
        try {
          await terminal(fixture.boot, await start(fixture.boot))
          expect(fixture.launches()).toBe(0)
          expect(await Bun.file(join(fixture.workspace, 'root')).exists()).toBe(
            false,
          )
          expect(fixture.results[0]).toEqual({
            status: 'denied',
            reason: 'isolation',
          })
        } finally {
          expect((await fixture.boot.shutdown(closing())).status).toBe(
            'stopped',
          )
        }
      })
    },
    turnTimeoutMs + 5000,
  )
}
