import { expect, test } from 'bun:test'
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import type { WorkspaceReadGrant, WorkspaceReadIntent } from '../src/api'
import type { OpenWorkspaceFile } from '../src/backends/local-read'
import { createWorkspaceReadService } from '../src/service'

const principal = { profileId: 'profile', subjectId: 'subject' }
const authorization = { scopeId: 'policy', policyRevision: '1', readOnly: true }
const workspace = { namespace: 'workspace', resourceId: 'workspace-1' }
const execution = {
  threadId: 'thread',
  turnId: 'turn',
  agentInstanceId: 'agent',
}
const signal = new AbortController().signal

async function inWorkspace(
  run: (root: string, outside: string) => Promise<void>,
) {
  const parent = resolve(tmpdir())
  const path = await mkdtemp(join(parent, 'harness-fs-'))
  if (dirname(resolve(path)) !== parent) throw new Error('临时目录超出验收范围')
  try {
    const root = join(path, 'workspace')
    const outside = join(path, 'outside')
    await Promise.all([mkdir(root), mkdir(outside)])
    await run(root, outside)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
}

async function fixture(
  root: string,
  options: {
    maxBytes?: number
    isolation?: WorkspaceReadGrant['isolation']
    openFile?: OpenWorkspaceFile
  } = {},
) {
  const binding = {
    hostEpoch: 'host',
    principal,
    execution,
    resourceScopeId: 'resource-scope',
  }
  let live = binding
  let opens = 0
  const sandbox = createSandboxService({
    hostEpoch: 'host',
    scopes: {
      resolve: (candidate) =>
        isDeepStrictEqual(candidate, live) ? live : undefined,
    },
  })
  const service = createWorkspaceReadService({
    hostEpoch: 'host',
    sandbox,
    now: Date.now,
    openFile(path, flags) {
      opens++
      return (options.openFile ?? open)(path, flags)
    },
  })
  const register = () =>
    service.grant({
      root,
      workspace,
      principal,
      authorization,
      maxBytes: options.maxBytes ?? 1024,
      isolation: options.isolation ?? 'trusted-local',
    })
  const grant = await register()
  const intent: WorkspaceReadIntent = {
    origin: {
      source: 'tool-task',
      turn: execution,
      itemId: 'item',
      lineage: { type: 'root' },
    },
    context: {
      hostEpoch: 'host',
      principal,
      authorization,
      resources: {
        scopeId: binding.resourceScopeId,
        workspace,
        references: [],
      },
      deadlineAt: null,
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
    },
    effects: ['read'],
    resources: [workspace],
    deadlineAt: Date.now() + 10_000,
  }
  return {
    service,
    grant,
    register,
    intent,
    opens: () => opens,
    replaceScope: () => {
      live = { ...binding }
    },
  }
}

test('同一句柄读取合法 UTF-8 文本并保留字节数、BOM 与换行', async () => {
  await inWorkspace(async (root) => {
    const text = '\uFEFF甲\r\n乙'
    await writeFile(join(root, 'text.txt'), text)
    const f = await fixture(root)
    expect(await f.service.readText(f.intent, 'text.txt', signal)).toEqual({
      status: 'read',
      text,
      bytes: Buffer.byteLength(text),
    })
    expect(f.opens()).toBe(1)
  })
})

test('跨主体、跨 Profile、缺 grant、原 scope 失效及要求隔离均拒绝打开', async () => {
  await inWorkspace(async (root) => {
    const f = await fixture(root)
    for (const principal of [
      { profileId: 'other', subjectId: 'subject' },
      { profileId: 'profile', subjectId: 'other' },
    ]) {
      const intent = {
        ...f.intent,
        context: { ...f.intent.context, principal },
      }
      expect(await f.service.readText(intent, 'text.txt', signal)).toEqual({
        status: 'rejected',
        reason: 'authorization',
      })
    }
    expect(
      await f.service.readText(
        { ...f.intent, resources: [] },
        'text.txt',
        signal,
      ),
    ).toEqual({
      status: 'rejected',
      reason: 'authorization',
    })
    f.grant.revoke()
    expect(await f.service.readText(f.intent, 'text.txt', signal)).toEqual({
      status: 'rejected',
      reason: 'authorization',
    })
    expect(f.opens()).toBe(0)
    const isolated = await fixture(root, { isolation: 'required' })
    expect(
      await isolated.service.readText(isolated.intent, 'text.txt', signal),
    ).toEqual({ status: 'rejected', reason: 'isolation' })
    expect(isolated.opens()).toBe(0)
  })
})

test('绝对路径、根外相对路径与链接或 junction 逃逸均在打开前拒绝', async () => {
  await inWorkspace(async (root, outside) => {
    await writeFile(join(outside, 'secret.txt'), '根外测试内容')
    await symlink(
      outside,
      join(root, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const f = await fixture(root)
    for (const path of [
      join(outside, 'secret.txt'),
      '../outside/secret.txt',
      'escape/secret.txt',
      'C:relative.txt',
    ]) {
      expect(await f.service.readText(f.intent, path, signal)).toEqual({
        status: 'rejected',
        reason: 'outside-workspace',
      })
    }
    if (process.platform === 'win32') {
      for (const path of [
        'NUL.txt',
        'CON .txt',
        'safe.txt:stream',
        'dir./file.txt',
      ]) {
        expect(await f.service.readText(f.intent, path, signal)).toEqual({
          status: 'rejected',
          reason: 'outside-workspace',
        })
      }
    }
    expect(f.opens()).toBe(0)
  })
})

test('根目录原地换成同名目录时，原 grant 不转移', async () => {
  await inWorkspace(async (root) => {
    const f = await fixture(root)
    await rename(root, `${root}-previous`)
    await mkdir(root)
    await writeFile(join(root, 'text.txt'), '替换目录的文件')
    expect(await f.service.readText(f.intent, 'text.txt', signal)).toEqual({
      status: 'rejected',
      reason: 'outside-workspace',
    })
    expect(f.opens()).toBe(0)
  })
})

test('拒绝超限、二进制、非法 UTF-8 与目录', async () => {
  await inWorkspace(async (root) => {
    await writeFile(join(root, 'large.txt'), '12345')
    await writeFile(join(root, 'binary.txt'), Buffer.from([0]))
    await writeFile(join(root, 'malformed.txt'), Buffer.from([0xc3, 0x28]))
    const f = await fixture(root, { maxBytes: 4 })
    for (const [path, reason] of [
      ['large.txt', 'too-large'],
      ['binary.txt', 'not-text'],
      ['malformed.txt', 'not-text'],
      ['.', 'not-file'],
    ] as const) {
      expect(await f.service.readText(f.intent, path, signal)).toEqual({
        status: 'rejected',
        reason,
      })
    }
  })
})

test('实际打开后替换原路径，读取正文之前拒绝并关闭原句柄', async () => {
  await inWorkspace(async (root) => {
    const path = join(root, 'text.txt')
    await writeFile(path, 'original')
    let reads = 0,
      closes = 0
    const f = await fixture(root, {
      async openFile(path, flags) {
        const handle = await open(path, flags)
        try {
          await rename(path, `${path}.old`)
          await writeFile(path, 'replacement')
        } catch (cause) {
          await handle.close()
          throw cause
        }
        return {
          stat: handle.stat.bind(handle),
          async read(...args) {
            reads++
            return handle.read(...args)
          },
          async close() {
            await handle.close()
            closes++
          },
        }
      },
    })
    expect(await f.service.readText(f.intent, 'text.txt', signal)).toEqual({
      status: 'rejected',
      reason: 'changed',
    })
    expect({ reads, closes }).toEqual({ reads: 0, closes: 1 })
  })
})

test('真实文件在读取中增长，读取最多只探测一个额外字节', async () => {
  await inWorkspace(async (root) => {
    const path = join(root, 'text.txt')
    await writeFile(path, 'abcd')
    const lengths: number[] = []
    const f = await fixture(root, {
      maxBytes: 4,
      async openFile(path, flags) {
        const handle = await open(path, flags)
        return {
          stat: handle.stat.bind(handle),
          close: handle.close.bind(handle),
          async read(buffer, offset, length, position) {
            lengths.push(length)
            await appendFile(path, 'grew')
            return handle.read(buffer, offset, length, position)
          },
        }
      },
    })
    expect(await f.service.readText(f.intent, 'text.txt', signal)).toEqual({
      status: 'rejected',
      reason: 'changed',
    })
    expect(lengths).toEqual([5])
  })
})

for (const action of [
  'revoke',
  'cancel',
  'replace-scope',
  'revoke-in-close',
] as const) {
  test(`在途 ${action} 时丢弃原内容，等待原文件关闭`, async () => {
    await inWorkspace(async (root) => {
      await writeFile(join(root, 'text.txt'), '测试中途撤权')
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const cancel = new AbortController()
      let closed = false
      const f = await fixture(root, {
        async openFile(path, flags) {
          const handle = await open(path, flags)
          return {
            stat: handle.stat.bind(handle),
            async read(...args) {
              const result = await handle.read(...args)
              if (action !== 'revoke-in-close') {
                entered.resolve()
                await release.promise
              }
              return result
            },
            async close() {
              if (action === 'revoke-in-close') {
                entered.resolve()
                await release.promise
              }
              await handle.close()
              closed = true
            },
          }
        },
      })
      const pending = f.service.readText(f.intent, 'text.txt', cancel.signal)
      try {
        const reached = await Promise.race([
          entered.promise.then(() => true),
          pending.then(() => false),
        ])
        expect(reached).toBe(true)
        if (action === 'cancel') cancel.abort()
        else if (action === 'replace-scope') f.replaceScope()
        else {
          f.grant.revoke()
          await f.register()
          f.grant.revoke()
        }
        expect(closed).toBe(false)
      } finally {
        release.resolve()
        await pending
      }
      expect(closed).toBe(true)
      expect(await pending).toEqual({
        status: 'rejected',
        reason: action === 'cancel' ? 'cancelled' : 'authorization',
      })
    })
  })
}
