import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import type { WorkspaceReadIntent } from '@browseros/harness-fs/api'
import { createWorkspaceReadService } from '@browseros/harness-fs/service'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import {
  NATIVE_WORKSPACE_GRANT,
  NATIVE_WORKSPACE_GRANT_CAPABILITY,
  NATIVE_WORKSPACE_REVOKE,
  NativeWorkspaceGrantReceiptSchema,
  NativeWorkspaceRevokeReceiptSchema,
} from '@browseros/harness-protocol/native/workspace-grant'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import { createNativeWorkspace } from '../../../../../apps/server/src/harness/native-workspace'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { directoryIdentity } from '../fixtures/native-workspace-identity'

function writerEpoch(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ host_epoch: string | null }, []>(
      'SELECT host_epoch FROM harness_host_ownership',
    )
    .get()?.host_epoch
}

async function start(path: string, composition: 'static' | 'cordis') {
  const hostEpoch = crypto.randomUUID()
  const { principal, authorization } = scope(hostEpoch, 'read')
  const identity = {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding: principal,
  }
  const scopes = createScopeRegistry(hostEpoch)
  const { options } = loopFixture(
    path,
    modelFixture(),
    false,
    undefined,
    hostEpoch,
    'static',
    undefined,
    undefined,
    scopes,
  )
  const sandbox = createSandboxService({ hostEpoch, scopes })
  const service = createWorkspaceReadService({
    hostEpoch,
    now: Date.now,
    sandbox,
  })
  const workspace = createNativeWorkspace({
    hostEpoch,
    principal,
    authorization,
    service,
  })
  const input = new PassThrough()
  const ready = Promise.withResolvers<void>()
  type Reply = { id: number; result?: unknown; error?: { code: number } }
  let pending = Promise.withResolvers<Reply>()
  const run = runNativeHost({
    identity,
    bootstrap: { ...options, sandbox },
    createHost: (value) => createHostLifecycle({ ...value, composition }),
    input,
    output: new Writable({
      write(chunk, _encoding, done) {
        pending.resolve(JSON.parse(chunk.toString()))
        done()
      },
    }),
    workspace,
    onReady: ready.resolve,
  })
  await Promise.race([ready.promise, run])
  let sequence = 0
  async function request(method: string, params?: object) {
    const id = ++sequence
    pending = Promise.withResolvers<Reply>()
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    const reply = await Promise.race([
      pending.promise,
      run.then(() => {
        throw new Error('Native Host 已退出')
      }),
    ])
    expect(reply.id).toBe(id)
    return reply
  }
  const execution = {
    threadId: 'thread',
    turnId: 'turn',
    agentInstanceId: 'agent',
  }
  scopes.register({
    hostEpoch,
    principal,
    execution,
    resourceScopeId: 'workspace-scope',
  })
  function read(workspaceId: string, subject = principal) {
    const resource = { namespace: 'workspace', resourceId: workspaceId }
    const intent: WorkspaceReadIntent = {
      origin: {
        source: 'tool-task',
        turn: execution,
        itemId: 'item',
        lineage: { type: 'root' },
      },
      context: {
        hostEpoch,
        principal: subject,
        authorization: { ...authorization, readOnly: true },
        resources: {
          scopeId: 'workspace-scope',
          workspace: resource,
          references: [],
        },
        deadlineAt: null,
        budget: {
          accountId: 'workspace',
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
      resources: [resource],
      deadlineAt: Date.now() + 3000,
    }
    return service.readText(intent, 'file.txt', AbortSignal.timeout(3000))
  }
  return {
    request,
    read,
    hostEpoch,
    run,
    input,
    workspace,
    handshake: { ...identity, ipcVersion: HOST_IPC_VERSION },
    binding: { hostEpoch, profileBinding: principal },
  }
}

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)
for (const composition of ['static', 'cordis'] as const) {
  windows(
    `${composition} Chromium 工作区授予及 EOF 交接原 SQLite writer`,
    () =>
      withSqliteFile(async (path) => {
        const f = await start(path, composition)
        try {
          const root = join(dirname(path), 'chosen')
          const other = join(dirname(path), 'other')
          await Promise.all([mkdir(root), mkdir(other)])
          await Promise.all([
            writeFile(join(root, 'file.txt'), 'original'),
            writeFile(join(other, 'file.txt'), 'replacement'),
          ])
          const first = {
            ...f.binding,
            root,
            revision: 1,
            directoryIdentity: directoryIdentity(root),
          }
          const handshake = {
            ...f.handshake,
            workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY,
          }
          expect(
            (await f.request(NATIVE_WORKSPACE_GRANT, first)).error?.code,
          ).toBe(-32600)
          const ready = await f.request(HOST_IPC_HANDSHAKE_METHOD, handshake)
          expect(
            HostIpcHandshakeResultSchema.parse(ready.result).capabilities
              .workspaceGrant,
          ).toBe(NATIVE_WORKSPACE_GRANT_CAPABILITY)
          expect(writerEpoch(path)).toBe(f.hostEpoch)
          const wrongPrincipal = {
            ...first.profileBinding,
            profileId: 'other-profile',
          }
          for (const bad of [
            { ...first, profileBinding: wrongPrincipal },
            { ...first, hostEpoch: crypto.randomUUID() },
          ]) {
            expect(
              (await f.request(NATIVE_WORKSPACE_GRANT, bad)).error?.code,
            ).toBe(-32600)
          }
          const granted = NativeWorkspaceGrantReceiptSchema.parse(
            (await f.request(NATIVE_WORKSPACE_GRANT, first)).result,
          )
          const original = granted.workspaceId
          expect(granted).toEqual({
            hostEpoch: f.hostEpoch,
            revision: 1,
            workspaceId: original,
          })
          expect(await f.read(original)).toMatchObject({
            status: 'read',
            text: 'original',
          })
          expect(await f.read(original, wrongPrincipal)).toEqual({
            status: 'rejected',
            reason: 'authorization',
          })
          expect(
            (await f.request(NATIVE_WORKSPACE_GRANT, first)).error?.code,
          ).toBe(-32600)

          const otherIdentity = directoryIdentity(other)
          await rename(other, join(dirname(path), 'moved'))
          await mkdir(other)
          await writeFile(join(other, 'file.txt'), 'new root')
          const second = {
            ...first,
            root: other,
            revision: 2,
            directoryIdentity: otherIdentity,
          }
          expect(
            (await f.request(NATIVE_WORKSPACE_GRANT, second)).error?.code,
          ).toBe(-32600)
          expect(await f.read(original)).toMatchObject({
            status: 'read',
            text: 'original',
          })
          const current = NativeWorkspaceGrantReceiptSchema.parse(
            (
              await f.request(NATIVE_WORKSPACE_GRANT, {
                ...second,
                revision: 3,
                directoryIdentity: directoryIdentity(other),
              })
            ).result,
          ).workspaceId
          const revoke = async (workspaceId: string) =>
            NativeWorkspaceRevokeReceiptSchema.parse(
              (
                await f.request(NATIVE_WORKSPACE_REVOKE, {
                  ...f.binding,
                  workspaceId,
                })
              ).result,
            )
          expect((await revoke(original)).revoked).toBe(false)
          expect(await f.read(original)).toEqual({
            status: 'rejected',
            reason: 'authorization',
          })
          expect(await f.read(current)).toMatchObject({
            status: 'read',
            text: 'new root',
          })
          expect((await revoke(current)).revoked).toBe(true)
          expect(await f.read(current)).toEqual({
            status: 'rejected',
            reason: 'authorization',
          })
          const last = NativeWorkspaceGrantReceiptSchema.parse(
            (await f.request(NATIVE_WORKSPACE_GRANT, { ...first, revision: 4 }))
              .result,
          ).workspaceId
          f.input.end()
          await f.run
          expect(await f.read(last)).toEqual({
            status: 'rejected',
            reason: 'authorization',
          })
          expect(
            await f.workspace.install({ ...first, revision: 5 }),
          ).toBeNull()
          expect(writerEpoch(path)).toBeNull()
          const successor = await createSqliteStorage(
            sqliteOptions(path, 'workspace-successor'),
          )
          try {
            expect(writerEpoch(path)).toBe('workspace-successor')
          } finally {
            await successor.owner.close()
          }
        } finally {
          f.input.end()
          await f.run
        }
      }),
    15000,
  )
}

test('关闭 Host 时撤回随后完成的原候选授予', async () => {
  const hostEpoch = crypto.randomUUID()
  const { principal, authorization } = scope(hostEpoch, 'read')
  const granted = Promise.withResolvers<{ revoke: () => void }>()
  let revoked = 0
  const workspace = createNativeWorkspace({
    hostEpoch,
    principal,
    authorization,
    service: { grant: () => granted.promise },
  })
  const pending = workspace.install({
    hostEpoch,
    profileBinding: principal,
    root: 'C:/chosen',
    directoryIdentity: 'a'.repeat(48),
    revision: 1,
  })
  workspace.close()
  granted.resolve({
    revoke: () => {
      revoked++
    },
  })
  expect(await pending).toBeNull()
  workspace.close()
  expect(revoked).toBe(1)
})
