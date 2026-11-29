import { expect, test } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import type { LocalCommand, SubprocessIntent } from '../src/api'
import { startLocalSubprocess } from '../src/backends/local'
import { createSubprocessService } from '../src/service'

const principal = { profileId: 'profile', subjectId: 'subject' }
const authorization = {
  scopeId: 'policy-scope',
  policyRevision: 'v1',
  readOnly: false,
}
const execution = {
  threadId: 'thread',
  turnId: 'turn',
  agentInstanceId: 'agent',
}
const context = {
  hostEpoch: 'host',
  principal,
  authorization,
  resources: { scopeId: 'resource-scope', workspace: null, references: [] },
  budget: {
    accountId: 'budget',
    limits: {
      maxSteps: null,
      maxModelAttempts: null,
      maxToolCalls: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      timeoutMs: null,
      maxConcurrency: null,
      maxArtifactBytes: null,
    },
  },
  deadlineAt: null,
}
const scope = {
  hostEpoch: 'host',
  principal,
  execution,
  resourceScopeId: 'resource-scope',
}
const signal = new AbortController().signal

function command(source: string): LocalCommand {
  return {
    executable: process.execPath,
    args: ['--no-env-file', '-e', source],
    // 避免子 Bun 在工作区根目录发现配置与依赖，命令只使用显式输入。
    cwd: tmpdir(),
    env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
    maxOutputBytes: 5,
  }
}

function fixture(source: string, spec = command(source), timeoutMs = 25_000) {
  let launches = 0
  let live = scope
  const spawned = Promise.withResolvers<number | null>()
  const sandbox = createSandboxService({
    hostEpoch: context.hostEpoch,
    scopes: {
      resolve(binding) {
        return JSON.stringify(binding) === JSON.stringify(live)
          ? live
          : undefined
      },
    },
  })
  const service = createSubprocessService({
    hostEpoch: context.hostEpoch,
    maxActive: 1,
    now: Date.now,
    scheduleDeadline(deadlineAt, due) {
      const timer = setTimeout(due, Math.max(0, deadlineAt - Date.now()))
      return () => clearTimeout(timer)
    },
    sandbox,
    run(cmd, active) {
      launches++
      const child = startLocalSubprocess(cmd, active)
      void child.started.then(spawned.resolve)
      return child.finished
    },
  })
  const grant = service.grant({
    commandId: 'probe',
    principal,
    authorization,
    command: spec,
    timeoutMs,
  })
  const intent: SubprocessIntent = {
    context,
    origin: {
      source: 'tool-task',
      turn: execution,
      lineage: { type: 'root' },
      itemId: 'item',
    },
    effects: ['process'],
    deadlineAt: Date.now() + 25_000,
  }
  return {
    service,
    grant,
    intent,
    launches: () => launches,
    spawned: spawned.promise,
    replaceScope: () => {
      live = { ...scope }
    },
  }
}

test('真实双管道读取到结束，按字节保留并修正 UTF-8 边界', async () => {
  const f = fixture(
    "process.stdout.write('甲乙' + 'x'.repeat(131072)); process.stderr.write('err' + '!'.repeat(131072)); process.exitCode = 7",
  )
  try {
    expect(
      await f.service.execute(f.intent, 'probe', 'trusted-local', signal),
    ).toEqual({
      status: 'exited',
      exit: {
        exitCode: 7,
        signal: null,
        stdout: { text: '甲', omittedBytes: 131075 },
        stderr: { text: 'err!!', omittedBytes: 131070 },
      },
    })
    expect(f.launches()).toBe(1)
  } finally {
    await f.service.drain()
  }
}, 30_000)

test('命令 argv 原样传递，只捕获 Host 显式提供的环境', async () => {
  const name = 'HARNESS_SUBPROCESS_PARENT_ONLY'
  const previous = process.env[name]
  process.env[name] = 'synthetic-parent-secret'
  const spec = command(
    "process.stdout.write((process.env.HARNESS_SUBPROCESS_PARENT_ONLY ?? '-') + ':' + (process.env.VISIBLE ?? '-') + ':' + Bun.argv.at(-1))",
  )
  const env = { ...spec.env, VISIBLE: 'yes' }
  const args = [...spec.args, 'arg & literal']
  const f = fixture('', { ...spec, env, args, maxOutputBytes: 128 })
  try {
    env.VISIBLE = 'after registration'
    args[args.length - 1] = 'after registration'
    expect(
      await f.service.execute(f.intent, 'probe', 'trusted-local', signal),
    ).toMatchObject({
      status: 'exited',
      exit: {
        exitCode: 0,
        stdout: { text: '-:yes:arg & literal', omittedBytes: 0 },
      },
    })
  } finally {
    if (previous === undefined) delete process.env[name]
    else process.env[name] = previous
    await f.service.drain()
  }
}, 30_000)

test('作用域、命令、主体、只读效果和隔离不符时零启动', async () => {
  const f = fixture("throw Error('禁止启动')")
  try {
    for (const intent of [
      {
        ...f.intent,
        context: {
          ...context,
          principal: { ...principal, profileId: 'other' },
        },
      },
      {
        ...f.intent,
        context: {
          ...context,
          principal: { ...principal, subjectId: 'other' },
        },
      },
      {
        ...f.intent,
        context: {
          ...context,
          resources: { ...context.resources, scopeId: 'other' },
        },
      },
      {
        ...f.intent,
        context: {
          ...context,
          authorization: { ...authorization, readOnly: true },
        },
      },
      { ...f.intent, effects: ['read'] as const },
    ]) {
      expect(
        await f.service.execute(intent, 'probe', 'trusted-local', signal),
      ).toEqual({ status: 'denied', reason: 'authorization' })
    }
    expect(
      await f.service.execute(f.intent, 'absent', 'trusted-local', signal),
    ).toEqual({ status: 'denied', reason: 'authorization' })
    expect(
      await f.service.execute(f.intent, 'probe', 'required', signal),
    ).toEqual({ status: 'denied', reason: 'isolation' })
    const pending = f.service.execute(
      f.intent,
      'probe',
      'trusted-local',
      signal,
    )
    f.replaceScope()
    expect(await pending).toEqual({ status: 'denied', reason: 'authorization' })
    const revoked = f.service.execute(
      f.intent,
      'probe',
      'trusted-local',
      signal,
    )
    f.grant.revoke()
    expect(await revoked).toEqual({ status: 'cancelled', exit: null })
    expect(f.launches()).toBe(0)
  } finally {
    await f.service.drain()
  }
})

test('实际启动失败和超时分别收尾，关闭后拒绝再启动', async () => {
  const missing = fixture('', {
    ...command(''),
    executable: join(tmpdir(), crypto.randomUUID(), 'missing.exe'),
  })
  try {
    expect(
      await missing.service.execute(
        missing.intent,
        'probe',
        'trusted-local',
        signal,
      ),
    ).toEqual({ status: 'failed', reason: 'spawn' })
  } finally {
    await missing.service.drain()
  }
  const stuck = fixture('setInterval(() => {}, 1000)', undefined, 500)
  try {
    expect(
      await stuck.service.execute(
        stuck.intent,
        'probe',
        'trusted-local',
        signal,
      ),
    ).toMatchObject({
      status: 'timed-out',
      exit: { signal: expect.any(String) },
    })
  } finally {
    await stuck.service.drain()
  }
  expect(
    await stuck.service.execute(stuck.intent, 'probe', 'trusted-local', signal),
  ).toEqual({ status: 'denied', reason: 'stopped' })
}, 30_000)

test('运行中撤销原真实进程，容量持有到退出并共享排空', async () => {
  const f = fixture('setInterval(() => {}, 1000)')
  try {
    const running = f.service.execute(
      f.intent,
      'probe',
      'trusted-local',
      signal,
    )
    const pid = await f.spawned
    if (!pid) throw new Error('未观察到子进程实际启动')
    expect(process.kill(pid, 0)).toBe(true)
    expect(
      await f.service.execute(f.intent, 'probe', 'trusted-local', signal),
    ).toEqual({ status: 'denied', reason: 'capacity' })
    f.grant.revoke()
    const drain = f.service.drain()
    expect(f.service.drain()).toBe(drain)
    expect(await running).toMatchObject({
      status: 'cancelled',
      exit: { signal: expect.any(String) },
    })
    await drain
    expect(() => process.kill(pid, 0)).toThrow()
    expect(f.launches()).toBe(1)
  } finally {
    await f.service.drain()
  }
}, 30_000)
