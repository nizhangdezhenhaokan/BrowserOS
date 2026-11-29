/** 用真实 SQLite、作用域和 Thread 授权服务验证 Host 装配。 */
import { describe, expect, mock, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import {
  type CoreBootstrap,
  type CoreBootstrapOptions,
  type CoreBootstrapTools,
  createCoreBootstrap as createStaticBootstrap,
} from '@browseros/harness-boot/core-bootstrap'
import { createReadCurrentToolPolicy } from '@browseros/harness-boot/factories/read-current-tool-policy'
import {
  createThreadToolPolicyOwner,
  THREAD_READ_CAPABILITY,
  THREAD_RESOURCE_NAMESPACE,
} from '@browseros/harness-boot/factories/thread-tool-policy-owner'
import { createVerifyDispatchClaim } from '@browseros/harness-boot/factories/verify-dispatch-claim'
import {
  createHostLifecycle as createHost,
  type HostControlPlaneContext,
  type HostLifecycleOptions,
} from '@browseros/harness-boot/lifecycle/host-lifecycle'
import { createBootStartupRecovery } from '@browseros/harness-boot/lifecycle/startup-recovery'
import { createStaticHostLifecycle } from '@browseros/harness-boot/lifecycle/static-host-lifecycle'
import type { StartupRecoveryVerifier } from '@browseros/harness-core/recovery/startup-recovery'
import {
  createScopeRegistry,
  type TurnScopeBinding,
} from '@browseros/harness-core/scopes/scope-registry'
import { createToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { DriverEvent } from '@browseros/harness-core-api/execution-driver'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolExecutionResult,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  caller,
  checkSqliteStartup,
  coreOptions,
  nativeDriver,
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../../storage/tests/fixtures/core-sqlite-harness'
import { killSqliteHostAt } from '../../storage/tests/fixtures/sqlite-crash-process'
import {
  invocationId as crashedInvocationId,
  toolHost as crashedToolHost,
} from '../../storage/tests/fixtures/sqlite-tool-ledger-harness'
import { createPluginBootstrap } from '../src/plugin-bootstrap'

describe.each(['static', 'cordis'] as const)(
  '%s composition',
  (composition) => {
    const createCoreBootstrap =
      composition === 'cordis' ? createPluginBootstrap : createStaticBootstrap
    // 直接覆盖 C6 使用的静态入口，Cordis 仍走原组合入口。
    const createHostLifecycle = (
      options: Omit<HostLifecycleOptions, 'composition' | 'plugins'>,
    ) =>
      composition === 'static'
        ? createStaticHostLifecycle(options)
        : createHost({ ...options, composition })
    const hostEpoch = 'boot-test-host'
    const replacement = 'boot-test-replacement'
    const invocationId = 'boot-tool-invocation'
    const output: ToolOutput = {
      value: 4,
      modelContent: [],
      artifactIds: [],
      delegation: null,
      effects: { coverage: 'complete', resources: [] },
    }
    const unavailable = {
      ok: false,
      error: { data: { code: 'HOST_UNAVAILABLE' } },
    }
    const shutdownOptions = (timeout = 2_000) => ({
      signal: new AbortController().signal,
      deadlineAt: Date.now() + timeout,
    })

    function options(path: string, epoch = hostEpoch) {
      return {
        hostEpoch: epoch,
        storage: sqliteOptions(path, epoch),
        core: { ...coreOptions(epoch), checkStartup: checkSqliteStartup },
      } satisfies Pick<CoreBootstrapOptions, 'hostEpoch' | 'storage' | 'core'>
    }

    const idleDrivers = [
      nativeDriver({
        execute() {
          throw new Error('本用例不派发 Driver')
        },
        interrupt: async () => 'requested',
      }),
    ]

    async function close(boot: CoreBootstrap) {
      expect(await boot.shutdown(shutdownOptions())).toMatchObject({
        status: 'stopped',
      })
    }

    test('Host 在恢复和控制面挂载均完成后开放入口，停止时同步撤销就绪', async () => {
      await withSqliteFile(async (path) => {
        const config = options(path)
        const recoveryEntered = Promise.withResolvers<void>()
        const recover = Promise.withResolvers<void>()
        const mounting = Promise.withResolvers<HostControlPlaneContext>()
        const mounted = Promise.withResolvers<void>()
        const drained = Promise.withResolvers<void>()
        const closing = mock(() => drained.promise)
        const host = await createHostLifecycle({
          bootstrap: {
            ...config,
            drivers: idleDrivers,
            core: {
              ...config.core,
              async checkStartup(context, persistence) {
                recoveryEntered.resolve()
                await recover.promise
                await config.core.checkStartup(context, persistence)
              },
            },
          },
          controlPlane: {
            async start(context) {
              mounting.resolve(context)
              await mounted.promise
            },
            close: closing,
          },
          startupRollbackTimeoutMs: 2_000,
        })
        expect(host.phase()).toBe('created')
        const start = host.start()
        expect(host.start()).toBe(start)
        await recoveryEntered.promise
        expect(host.phase()).toBe('starting')
        recover.resolve()
        const { getServices } = await mounting.promise
        try {
          expect(getServices()).toBeNull()
          expect(host.phase()).toBe('starting')
          mounted.resolve()
          await start
          expect(host.phase()).toBe('ready')
          const services = getServices()
          if (!services) throw new Error('控制面未开放')
          requireSuccess(
            await services.facade.createThread(caller(hostEpoch), {}),
          )
          const shutdown = host.shutdown(shutdownOptions(20))
          expect(host.phase()).toBe('stopping')
          expect(getServices()).toBeNull()
          expect(
            await services.facade.createThread(caller(hostEpoch), {}),
          ).toMatchObject(unavailable)
          expect(await shutdown).toMatchObject({
            status: 'incomplete',
            stage: 'control-plane',
            reason: 'deadline',
          })
          await expect(
            createCoreBootstrap({
              ...options(path, replacement),
              drivers: idleDrivers,
            }),
          ).rejects.toThrow('SQLite 已有 Host 持有写入资格')
          await expect(host.start()).rejects.toThrow('Host 已请求停止')
        } finally {
          mounted.resolve()
          drained.resolve()
          expect(await host.shutdown(shutdownOptions())).toMatchObject({
            status: 'stopped',
          })
        }
        expect(host.phase()).toBe('stopped')
        expect(closing).toHaveBeenCalledTimes(1)
      })
    })

    test('挂载期间停止保留原传输与 SQLite，观察超时和取消互不影响', async () => {
      await withSqliteFile(async (path) => {
        const mounting = Promise.withResolvers<HostControlPlaneContext>()
        const mounted = Promise.withResolvers<void>()
        const closing = mock(async () => {})
        const host = await createHostLifecycle({
          bootstrap: { ...options(path), drivers: idleDrivers },
          controlPlane: {
            async start(context) {
              mounting.resolve(context)
              await mounted.promise
            },
            close: closing,
          },
          startupRollbackTimeoutMs: 2_000,
        })
        const start = host.start().catch((cause: unknown) => cause)
        const context = await mounting.promise
        const other = { ...options(path, replacement), drivers: idleDrivers }
        try {
          const timed = host.shutdown(shutdownOptions(20))
          const abort = new AbortController()
          const cancelled = host.shutdown({
            ...shutdownOptions(),
            signal: abort.signal,
          })
          abort.abort()
          expect(context.signal.aborted).toBe(true)
          expect(context.getServices()).toBeNull()
          expect(await cancelled).toMatchObject({
            status: 'incomplete',
            stage: 'control-plane',
            reason: 'cancelled',
          })
          expect(await timed).toMatchObject({
            status: 'incomplete',
            stage: 'control-plane',
            reason: 'deadline',
          })
          expect(closing).not.toHaveBeenCalled()
          await expect(createCoreBootstrap(other)).rejects.toThrow(
            'SQLite 已有 Host 持有写入资格',
          )
        } finally {
          mounted.resolve()
          expect(await host.shutdown(shutdownOptions())).toMatchObject({
            status: 'stopped',
          })
        }
        expect(await start).toBe(context.signal.reason)
        expect(context.getServices()).toBeNull()
        expect(closing).toHaveBeenCalledTimes(1)
        await close(await createCoreBootstrap(other))
      })
    })

    test.each([false, true])(
      '部分挂载失败回滚原 Host，关闭首次失败=%s',
      async (retry) => {
        await withSqliteFile(async (path) => {
          const cause = new Error('控制面挂载失败')
          const cleanup = new Error('控制面关闭失败')
          const closing = mock(async () => {})
          if (retry)
            closing.mockImplementationOnce(async () => {
              throw cleanup
            })
          const host = await createHostLifecycle({
            bootstrap: { ...options(path), drivers: idleDrivers },
            controlPlane: {
              async start() {
                throw cause
              },
              close: closing,
            },
            startupRollbackTimeoutMs: 2_000,
          })
          const other = { ...options(path, replacement), drivers: idleDrivers }
          try {
            const failure = await host.start().catch((error: unknown) => error)
            if (retry) {
              expect(failure).toBeInstanceOf(AggregateError)
              expect(failure).toMatchObject({ cause })
              expect(host.phase()).toBe('stopping')
              await expect(createCoreBootstrap(other)).rejects.toThrow(
                'SQLite 已有 Host 持有写入资格',
              )
            } else {
              expect(failure).toBe(cause)
              expect(host.phase()).toBe('stopped')
              await close(await createCoreBootstrap(other))
            }
          } finally {
            expect(await host.shutdown(shutdownOptions())).toMatchObject({
              status: 'stopped',
            })
          }
          expect(closing).toHaveBeenCalledTimes(retry ? 2 : 1)
          await close(await createCoreBootstrap(other))
        })
      },
    )

    test('Boot 在同一 SQLite 上完成启动门禁、Thread 持久化和新 Host 重开', async () => {
      await withSqliteFile(async (path) => {
        const boot = await createCoreBootstrap({
          ...options(path),
          drivers: idleDrivers,
        })
        const who = caller(hostEpoch)
        let threadId: string
        try {
          expect(boot.approvals).toBeNull()
          expect(await boot.facade.createThread(who, {})).toMatchObject(
            unavailable,
          )
          const start = boot.start()
          expect(boot.start()).toBe(start)
          await start
          const { thread } = requireSuccess(
            await boot.facade.createThread(who, { title: 'Boot 持久化' }),
          )
          threadId = thread.threadId
        } finally {
          await close(boot)
        }
        const reopened = await createCoreBootstrap({
          ...options(path, replacement),
          drivers: idleDrivers,
        })
        try {
          await reopened.start()
          expect(
            requireSuccess(
              await reopened.facade.readThread(caller(replacement), {
                threadId,
              }),
            ).thread,
          ).toMatchObject({ threadId, title: 'Boot 持久化' })
        } finally {
          await close(reopened)
        }
      })
    })

    test('Core 构造异常回收 SQLite 写入资格并保留原失败', async () => {
      await withSqliteFile(async (path) => {
        const config = options(path)
        await expect(
          createCoreBootstrap({
            ...config,
            drivers: idleDrivers,
            core: {
              ...config.core,
              callerAccess: coreOptions(replacement).callerAccess,
            },
          }),
        ).rejects.toThrow('Core 与 CallerAccess 必须绑定同一 Host')
        const reopened = await createCoreBootstrap({
          ...options(path, replacement),
          drivers: idleDrivers,
        })
        await close(reopened)
      })
    })

    test('启动检查仍在运行时保留 SQLite，等待原检查退出后才释放', async () => {
      await withSqliteFile(async (path) => {
        const config = options(path)
        const entered = Promise.withResolvers<AbortSignal>()
        const release = Promise.withResolvers<void>()
        const boot = await createCoreBootstrap({
          ...config,
          drivers: idleDrivers,
          core: {
            ...config.core,
            async checkStartup({ signal }) {
              entered.resolve(signal)
              await release.promise
            },
          },
        })
        const replacementOptions = {
          ...options(path, replacement),
          drivers: idleDrivers,
        }
        const start = boot.start()
        try {
          const startupSignal = await entered.promise
          expect(await boot.shutdown(shutdownOptions(20))).toMatchObject({
            status: 'incomplete',
          })
          expect(startupSignal.aborted).toBe(true)
          await expect(createCoreBootstrap(replacementOptions)).rejects.toThrow(
            'SQLite 已有 Host 持有写入资格',
          )
        } finally {
          release.resolve()
          await close(boot)
        }
        await expect(start).rejects.toThrow()
        const reopened = await createCoreBootstrap(replacementOptions)
        await close(reopened)
      })
    })

    test('可信启动检查失败后原 Host 句柄仍可完成清理', async () => {
      await withSqliteFile(async (path) => {
        const config = options(path)
        const cause = new Error('启动恢复失败')
        config.core.checkStartup = async () => {
          throw cause
        }
        const boot = await createCoreBootstrap({
          ...config,
          drivers: idleDrivers,
        })
        try {
          await expect(boot.start()).rejects.toBe(cause)
          expect(
            await boot.facade.createThread(caller(hostEpoch), {}),
          ).toMatchObject(unavailable)
        } finally {
          await close(boot)
        }
        const reopened = await createCoreBootstrap({
          ...options(path, replacement),
          drivers: idleDrivers,
        })
        await close(reopened)
      })
    })

    const toolCrashChild = fileURLToPath(
      new URL(
        '../../storage/tests/fixtures/sqlite-tool-crash-child.ts',
        import.meta.url,
      ),
    )

    test.each([
      'after-claim',
      'before-result',
      'refused',
      'unconfirmed',
      'omitted',
    ] as const)(
      'Boot 启动通过同一 SQLite 核对旧工具调用：%s',
      async (scenario) => {
        await withSqliteFile(async (path) => {
          const boundary =
            scenario === 'before-result' ? 'before-result' : 'after-claim'
          await killSqliteHostAt(toolCrashChild, boundary, path)
          const config = options(path)
          const read = scope(hostEpoch, 'read')
          const write = scope(hostEpoch, 'write')
          const loaded = Promise.withResolvers<void>()
          const allowVerification = Promise.withResolvers<void>()
          const lostConfirmation = Promise.withResolvers<void>()
          const execute = mock(() => {
            throw new Error('恢复不能派发旧执行')
          })
          let recoveryPersistence: HarnessPersistence | undefined
          let verifyToolEvidence: (() => Promise<void>) | undefined
          const verifyRecovery = mock<StartupRecoveryVerifier>(
            async (check, signal) => {
              signal.throwIfAborted()
              expect(check.admission.hostEpoch).toBe(crashedToolHost)
              const persistence = recoveryPersistence
              if (!persistence) throw new Error('缺少启动恢复的持久化端口')
              const readTool = () =>
                persistence.read(read, async (view) => {
                  const snapshot =
                    await view.toolInvocations.read(crashedInvocationId)
                  expect(snapshot?.status).toBe(
                    boundary === 'after-claim' ? 'authorized' : 'dispatched',
                  )
                  if (!snapshot || snapshot.origin.source === 'external-mcp')
                    throw new Error('缺少原工具调用')
                  expect(snapshot.origin.turn).toMatchObject({
                    threadId: check.admission.proposedExecution.threadId,
                    turnId: check.admission.proposedExecution.turnId,
                  })
                  const evidence = await view.toolInvocations.evidence(
                    crashedInvocationId,
                    snapshot.revision,
                  )
                  expect(evidence).toEqual({ claimed: true, observation: null })
                  return { snapshot, evidence }
                })
              const original = await readTool()
              verifyToolEvidence = async () => {
                expect(await readTool()).toEqual(original)
              }
              loaded.resolve()
              await allowVerification.promise
              await verifyToolEvidence()
              if (scenario === 'refused')
                return {
                  ok: false,
                  error: {
                    message: '外部资源未确认退出',
                    data: { code: 'PERMISSION_DENIED', retryable: false },
                  },
                }
              return { ok: true, value: null }
            },
          )
          const recovery = createBootStartupRecovery({
            clock: config.core.clock,
            maxTargets: 2,
            maxRecoveryFacts: 4,
            verifyRecovery,
            async resolveScope() {
              return write
            },
          })
          const boot = await createCoreBootstrap({
            ...config,
            storage: {
              ...config.storage,
              verifyPreviousHost: async (previous) =>
                previous.hostEpoch === crashedToolHost &&
                previous.generation === 1n,
            },
            core: {
              ...config.core,
              async checkStartup(context, persistence, scanStartupTurns) {
                if (scenario === 'omitted') return
                recoveryPersistence = persistence
                if (scenario !== 'unconfirmed')
                  return recovery.checkStartup(
                    context,
                    persistence,
                    scanStartupTurns,
                  )
                // 确认丢失发生在真实提交之后。恢复实例只读核对原写入。
                const injected: HarnessPersistence = {
                  read: persistence.read,
                  async write(scope, work, options) {
                    const result = await persistence.write(scope, work, options)
                    if (result.status !== 'committed') return result
                    setImmediate(lostConfirmation.resolve)
                    return {
                      status: 'indeterminate',
                      cause: new Error('恢复回执丢失'),
                    }
                  },
                }
                return recovery.checkStartup(
                  context,
                  injected,
                  scanStartupTurns,
                )
              },
            },
            drivers: [
              nativeDriver({ execute, interrupt: async () => 'requested' }),
            ],
          })
          const start = boot.start()
          const where = {
            threadId: `${crashedToolHost}-thread-1`,
            turnId: `${crashedToolHost}-turn-1`,
          }
          try {
            if (scenario === 'omitted') {
              await expect(start).rejects.toThrow('仍有非终态 Turn')
              expect(
                await boot.facade.readTurn(caller(hostEpoch), where),
              ).toMatchObject(unavailable)
              expect(verifyRecovery).not.toHaveBeenCalled()
              expect(execute).not.toHaveBeenCalled()
              return
            }
            await Promise.race([loaded.promise, start])
            expect(
              await boot.facade.readTurn(caller(hostEpoch), where),
            ).toMatchObject(unavailable)
            allowVerification.resolve()
            if (scenario === 'unconfirmed') {
              await Promise.race([lostConfirmation.promise, start])
              const [pending] = recovery.pending()
              if (!pending) throw new Error('启动未保留原恢复批次')
              expect(await boot.shutdown(shutdownOptions(20))).toMatchObject({
                status: 'incomplete',
              })
              expect(
                await boot.facade.readTurn(caller(hostEpoch), where),
              ).toMatchObject(unavailable)
              expect(
                await recovery.reconcile(read, pending.admission, {
                  signal: new AbortController().signal,
                }),
              ).toMatchObject({
                status: 'confirmed',
                snapshot: { turn: { status: 'interrupted' } },
              })
              await expect(start).rejects.toThrow('需要重新检查启动资格')
              expect(recovery.pending()).toEqual([])
            } else if (scenario === 'refused') {
              await expect(start).rejects.toThrow('verification-refused')
              expect(
                await boot.facade.readTurn(caller(hostEpoch), where),
              ).toMatchObject(unavailable)
            } else {
              await start
              expect(
                requireSuccess(
                  await boot.facade.readTurn(caller(hostEpoch), where),
                ).turn.status,
              ).toBe('interrupted')
            }
            await verifyToolEvidence?.()
            expect(verifyRecovery).toHaveBeenCalledTimes(1)
            expect(execute).not.toHaveBeenCalled()
          } finally {
            allowVerification.resolve()
            for (const pending of recovery.pending())
              await recovery.reconcile(read, pending.admission, {
                signal: new AbortController().signal,
              })
            await close(boot)
          }
        })
      },
      20_000,
    )

    function toolFixture(
      mode: 'allowed' | 'outside-scope' | 'revoked' | 'changed',
      extra: {
        execute?: () => Promise<ToolOutput>
        notifyApproval?: NonNullable<CoreBootstrapTools['notifyApproval']>
        controlApprovalExpiry?: boolean
        parallelCalls?: boolean
        invalidateScopeBeforeClaim?: boolean
        forgeBudget?: boolean
      } = {},
    ) {
      let simulatedTime = Date.now()
      const now = extra.controlApprovalExpiry ? () => simulatedTime : Date.now
      const deadlines = new Map<number, () => void>()
      const execution = mock(extra.execute ?? (async () => output))
      const registry = createToolRegistry()
      const tool = registry.register(
        {
          toolName: 'read-thread',
          revision: 'read-thread-v1',
          scopeId: 'boot-tools',
          namespace: THREAD_RESOURCE_NAMESPACE,
          ownerId: 'test-owner',
          schemaVersion: 1,
          description: '读取 Thread',
          inputSchema: { type: 'string' },
          outputSchema: { type: 'integer' },
          effects: ['read'],
          requiredCapabilities: [THREAD_READ_CAPABILITY],
          timeoutMs: 10_000,
          concurrencyKey: null,
          idempotency: 'none',
        },
        { execute: execution },
      )
      const finished = Promise.withResolvers<ToolExecutionResult>()
      const results = Promise.withResolvers<readonly ToolExecutionResult[]>()
      const who = caller(hostEpoch)
      const scopes = createScopeRegistry(hostEpoch)
      const verifyDispatchClaim = createVerifyDispatchClaim(scopes)
      let invalidateScope: (() => void) | undefined
      const owner = createThreadToolPolicyOwner({
        hostEpoch,
        scopes,
        now,
      })
      const issuedRevisions = new Set<string>()
      let activeGrantRevision: string | undefined
      let changeGrant: (() => void) | undefined
      const policyReadResults: Awaited<
        ReturnType<typeof owner.readOwnerPolicy>
      >[] = []
      const readOwnerPolicy = mock<typeof owner.readOwnerPolicy>(
        async (...args) => {
          const result = await owner.readOwnerPolicy(...args)
          policyReadResults.push(result)
          return result
        },
      )
      const readCurrent = mock(
        createReadCurrentToolPolicy({
          hostEpoch,
          scopes,
          now,
          readOwnerPolicy,
        }),
      )
      const tools: CoreBootstrapTools = {
        readCurrent,
        ledger: {
          resolveAccess: async (input, request) => {
            if (input.type !== 'internal' || input.hostEpoch !== hostEpoch)
              throw new Error('集成测试仅允许当前内部 Caller')
            const scopeForRequest = scope(
              hostEpoch,
              request.method === 'tool/read' ? 'read' : 'write',
            )
            return {
              ...scopeForRequest,
              principal: input.principal,
              authorization: {
                ...scopeForRequest.authorization,
                policyRevision:
                  request.method === 'approval/respond'
                    ? (activeGrantRevision ??
                      scopeForRequest.authorization.policyRevision)
                    : scopeForRequest.authorization.policyRevision,
              },
            }
          },
          verifyDispatchClaim: async (tx, snapshot) => {
            if (extra.invalidateScopeBeforeClaim) invalidateScope?.()
            if (!(await verifyDispatchClaim(tx, snapshot))) return false
            if (
              extra.parallelCalls &&
              (await tx.toolInvocations.claim(snapshot))
            )
              throw new Error('重复原版本不能再次占用')
            // 用占用事务作为明确的时间点，在两次查询之间更新资源 owner 的状态。
            changeGrant?.()
            return true
          },
        },
        executor: {
          registry,
          resolveScope: () => 'boot-tools',
          resolveAction: (_descriptor, args) =>
            typeof args === 'string'
              ? {
                  effects: ['read'],
                  resources: [
                    { namespace: THREAD_RESOURCE_NAMESPACE, resourceId: args },
                  ],
                }
              : undefined,
        },
        notifyApproval: extra.notifyApproval ?? (() => undefined),
        createDrivers: (executor) => [
          nativeDriver({
            execute({ context }) {
              const startedAt = now()
              const deadlineAt = startedAt + 10_000
              const target = {
                hostEpoch: context.hostEpoch,
                principal: context.principal,
                execution: context.execution,
                resourceScopeId: context.resources.scopeId,
              }
              const issue = () => {
                const grant = owner.grant(target, {
                  scopeId: context.authorization.scopeId,
                  expiresAt: deadlineAt,
                  approval: extra.notifyApproval
                    ? {
                        reason: '核对 Thread 读取',
                        argumentsSummary: '读取单个 Thread',
                        resourceScopeSummary: '当前 Thread',
                        expiresAt: extra.controlApprovalExpiry
                          ? startedAt + 1000
                          : deadlineAt,
                      }
                    : null,
                })
                issuedRevisions.add(grant.policyRevision)
                activeGrantRevision = grant.policyRevision
                return grant
              }
              let grant = issue()
              changeGrant = () => {
                if (mode === 'revoked' || mode === 'changed') {
                  grant.revoke()
                  activeGrantRevision = undefined
                }
                if (mode === 'changed') grant = issue()
              }
              const toolContext = extra.forgeBudget
                ? {
                    ...context,
                    budget: {
                      ...context.budget,
                      accountId: 'different-account',
                    },
                  }
                : context
              const calls = extra.parallelCalls
                ? [invocationId, `${invocationId}-parallel`]
                : [invocationId]
              const runs = calls.map((id) =>
                executor.execute({
                  source: 'tool-task',
                  invocationId: id,
                  context: toolContext,
                  turn: context.execution,
                  lineage: context.lineage,
                  itemId: `${id}-item`,
                  tool: tool.descriptor.reference,
                  arguments:
                    mode === 'outside-scope'
                      ? 'another-thread'
                      : context.execution.threadId,
                  signal: context.signal,
                  deadlineAt,
                  limits: {
                    maxArgumentsBytes: 128,
                    maxResultBytes: 1024,
                    maxModelContentBytes: 128,
                    maxArtifacts: 0,
                    maxResourceEffects: 1,
                  },
                }),
              )
              return {
                finished: Promise.allSettled(runs.map((run) => run.finished))
                  .then((exits) => {
                    const failure = exits.find(
                      (exit) => exit.status === 'rejected',
                    )
                    if (failure) throw failure.reason
                  })
                  .finally(() => grant.revoke()),
                events: (async function* (): AsyncGenerator<DriverEvent> {
                  const outcomes = await Promise.all(
                    runs.map(async (run) => {
                      let outcome: ToolExecutionResult | undefined
                      for await (const event of run.events) {
                        if (event.type === 'settled') outcome = event.result
                      }
                      if (!outcome) throw new Error('工具测试未收到结算')
                      return outcome
                    }),
                  )
                  const [first] = outcomes
                  if (!first) throw new Error('缺少第一个工具调用')
                  finished.resolve(first)
                  results.resolve(outcomes)
                  yield {
                    type: 'settled',
                    result: {
                      status: 'completed',
                      error: null,
                      indeterminateInvocationIds: [],
                    },
                  }
                })(),
              }
            },
            interrupt: async () => 'requested',
          }),
        ],
      }
      return {
        tools,
        who,
        execution,
        expireApproval(pending: Readonly<PendingApproval>) {
          simulatedTime = pending.expiresAt
          const wake = deadlines.get(pending.expiresAt)
          if (!wake) throw new Error('缺少审批计时器')
          wake()
        },
        options(path: string) {
          const config = options(path)
          const { resolveAccess } = config.storage
          return {
            ...config,
            core: {
              ...config.core,
              scopeRegistry: extra.invalidateScopeBeforeClaim
                ? {
                    register(target: TurnScopeBinding) {
                      const registration = scopes.register(target)
                      invalidateScope = registration.dispose
                      return registration
                    },
                  }
                : scopes,
              clock: { now },
              ...(extra.controlApprovalExpiry
                ? {
                    scheduleDeadline: (at: number, wake: () => void) => {
                      deadlines.set(at, wake)
                      return () => {
                        deadlines.delete(at)
                      }
                    },
                  }
                : {}),
            },
            storage: {
              ...config.storage,
              resolveAccess: (input, readOptions) => {
                // 原派发凭据可读，当前授予仍由实际资源 owner 核对。
                const issued = issuedRevisions.has(
                  input.authorization.policyRevision,
                )
                return resolveAccess(
                  issued
                    ? {
                        ...input,
                        authorization: {
                          ...input.authorization,
                          policyRevision: scope(hostEpoch, 'read').authorization
                            .policyRevision,
                        },
                      }
                    : input,
                  readOptions,
                )
              },
            } satisfies CoreBootstrapOptions['storage'],
          }
        },
        scopes,
        readOwnerPolicy,
        policyReadResults,
        readCurrent,
        result: finished.promise,
        results: results.promise,
      }
    }

    async function startTool(
      boot: Pick<CoreBootstrap, 'start' | 'facade'>,
      maxToolCalls?: number,
    ) {
      await boot.start()
      const who = caller(hostEpoch)
      const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
      requireSuccess(
        await boot.facade.startTurn(who, {
          threadId: thread.threadId,
          clientRequestId: 'boot-tool-turn',
          ...(maxToolCalls === undefined ? {} : { budget: { maxToolCalls } }),
          input: [{ type: 'text', text: '读取计数器' }],
        }),
      )
    }

    test('剩余额度为 1 时两个并发调用仅占用一次，重放同版本不重复计入', async () => {
      await withSqliteFile(async (path) => {
        const fixture = toolFixture('allowed', { parallelCalls: true })
        const boot = await createCoreBootstrap({
          ...fixture.options(path),
          tools: fixture.tools,
        })
        try {
          await startTool(boot, 1)
          const outcomes = await fixture.results
          expect(outcomes).toHaveLength(2)
          expect(
            outcomes.filter(
              (outcome) =>
                outcome.status === 'recorded' &&
                outcome.snapshot.status === 'succeeded',
            ),
          ).toHaveLength(1)
          expect(
            outcomes.filter((outcome) => outcome.status === 'unconfirmed'),
          ).toHaveLength(1)
          expect(fixture.execution).toHaveBeenCalledTimes(1)
        } finally {
          await close(boot)
        }
        const storage = await createSqliteStorage(
          sqliteOptions(path, replacement),
        )
        try {
          const claims = await storage.persistence.read(
            scope(replacement, 'read'),
            async (view) => {
              return Promise.all(
                [invocationId, `${invocationId}-parallel`].map(async (id) => {
                  const snapshot = await view.toolInvocations.read(id)
                  if (!snapshot) throw new Error('缺少原工具调用')
                  return (
                    await view.toolInvocations.evidence(id, snapshot.revision)
                  )?.claimed
                }),
              )
            },
          )
          expect(claims.sort()).toEqual([false, true])
        } finally {
          await storage.owner.close()
        }
      })
    })

    test.each(['预算耗尽', '预算账户失配', '已撤销原执行'] as const)(
      '%s 时占用回滚并零派发',
      async (reason) => {
        await withSqliteFile(async (path) => {
          const fixture = toolFixture('allowed', {
            forgeBudget: reason === '预算账户失配',
            invalidateScopeBeforeClaim: reason === '已撤销原执行',
          })
          const boot = await createCoreBootstrap({
            ...fixture.options(path),
            tools: fixture.tools,
          })
          try {
            await startTool(boot, reason === '预算耗尽' ? 0 : 1)
            expect(await fixture.result).toMatchObject({
              status: 'unconfirmed',
            })
            expect(fixture.execution).not.toHaveBeenCalled()
          } finally {
            await close(boot)
          }
          const storage = await createSqliteStorage(
            sqliteOptions(path, replacement),
          )
          try {
            const evidence = await storage.persistence.read(
              scope(replacement, 'read'),
              async (view) => {
                const snapshot = await view.toolInvocations.read(invocationId)
                if (snapshot?.status !== 'authorized')
                  throw new Error('缺少原工具授权')
                return view.toolInvocations.evidence(
                  invocationId,
                  snapshot.revision,
                )
              },
            )
            expect(evidence).toEqual({ claimed: false, observation: null })
          } finally {
            await storage.owner.close()
          }
        })
      },
    )

    test.each(['outside-scope', 'revoked', 'changed'] as const)(
      'Boot 权威状态 %s 时保留 SQLite 结算，工具调用次数为零',
      async (mode) => {
        await withSqliteFile(async (path) => {
          const fixture = toolFixture(mode)
          const boot = await createCoreBootstrap({
            ...fixture.options(path),
            tools: fixture.tools,
          })
          try {
            await startTool(boot)
            expect(await fixture.result).toMatchObject({
              status: 'recorded',
              snapshot: { status: 'failed', dispatch: 'not-dispatched' },
            })
            expect(
              fixture.readCurrent.mock.calls.map(([request]) => request.phase),
            ).toEqual(
              mode === 'outside-scope'
                ? ['preparation']
                : ['preparation', 'dispatch'],
            )
            const [prepared, dispatched] = fixture.policyReadResults
            if (mode === 'outside-scope') expect(prepared).toBeNull()
            else {
              expect(prepared?.policyRevision).toBeTruthy()
              if (mode === 'revoked') expect(dispatched).toBeNull()
              else {
                expect(dispatched?.policyRevision).toBeTruthy()
                expect(dispatched?.policyRevision).not.toBe(
                  prepared?.policyRevision,
                )
              }
            }
            expect(fixture.execution).not.toHaveBeenCalled()
          } finally {
            await close(boot)
          }
          const reopened = await createSqliteStorage(
            sqliteOptions(path, replacement),
          )
          try {
            expect(
              await reopened.persistence.read(
                scope(replacement, 'read'),
                (view) => view.toolInvocations.read(invocationId),
              ),
            ).toMatchObject({
              invocationId,
              status: 'failed',
              dispatch: 'not-dispatched',
            })
          } finally {
            await reopened.owner.close()
          }
        })
      },
    )

    test('Host 答复和等待读取共享审批账本，执行授权一次消费', async () => {
      await withSqliteFile(async (path) => {
        const requested = Promise.withResolvers<Readonly<PendingApproval>>()
        const notifications = mock(requested.resolve)
        const query = {
          caller: caller(hostEpoch),
          invocationId,
          signal: new AbortController().signal,
        }
        const fixture = toolFixture('allowed', {
          notifyApproval(pending) {
            notifications(pending)
          },
        })
        const boot = await createCoreBootstrap({
          ...fixture.options(path),
          tools: fixture.tools,
        })
        try {
          await startTool(boot)
          const { approvalId, threadId, turnId } = await requested.promise
          if (!boot.approvals) throw new Error('Boot 缺少审批账本入口')
          expect(await boot.approvals.readApproval(query)).toMatchObject({
            request: { approvalId, invocationId },
            decision: null,
          })
          const answer = {
            approvalId,
            invocationId,
            threadId,
            turnId,
            decision: 'approve_once',
          } as const
          const first = await boot.approvals.respondApproval(
            fixture.who,
            answer,
            query.signal,
          )
          expect(first.status).toBe('committed')
          expect(await fixture.result).toMatchObject({
            status: 'recorded',
            snapshot: { status: 'succeeded', output },
          })
          expect(await boot.approvals.readApproval(query)).toMatchObject({
            consumption: { decision: { approvalId, decision: 'approve_once' } },
          })
          expect(
            await boot.approvals.respondApproval(
              fixture.who,
              answer,
              query.signal,
            ),
          ).toMatchObject({ status: 'rolled-back', value: first.value })
          expect(fixture.execution).toHaveBeenCalledTimes(1)
          expect(notifications).toHaveBeenCalledTimes(1)
        } finally {
          await close(boot)
        }
      })
    })

    test.each(['拒绝', '取消', '超时', '批准后撤权'] as const)(
      '%s 后保留审批事实并零派发',
      async (outcome) => {
        await withSqliteFile(async (path) => {
          const requested = Promise.withResolvers<Readonly<PendingApproval>>()
          const fixture = toolFixture(
            outcome === '批准后撤权' ? 'revoked' : 'allowed',
            {
              controlApprovalExpiry: outcome === '超时',
              notifyApproval(pending) {
                requested.resolve(pending)
              },
            },
          )
          const boot = await createCoreBootstrap({
            ...fixture.options(path),
            tools: fixture.tools,
          })
          try {
            await startTool(boot)
            const pending = await requested.promise
            const { approvalId, threadId, turnId, invocationId } = pending
            const signal = new AbortController().signal
            if (!boot.approvals) throw new Error('Boot 缺少审批账本入口')
            if (outcome === '取消') {
              requireSuccess(
                await boot.facade.interruptTurn(fixture.who, {
                  threadId,
                  turnId,
                }),
              )
            } else if (outcome === '超时') {
              fixture.expireApproval(pending)
            } else {
              expect(
                await boot.approvals.respondApproval(
                  fixture.who,
                  {
                    approvalId,
                    threadId,
                    turnId,
                    invocationId,
                    decision: outcome === '拒绝' ? 'reject' : 'approve_once',
                  },
                  signal,
                ),
              ).toMatchObject({ status: 'committed' })
            }
            const status = outcome === '取消' ? 'cancelled' : 'failed'
            expect(await fixture.result).toMatchObject({
              status: 'recorded',
              snapshot: { status, dispatch: 'not-dispatched' },
            })
            const record = await boot.approvals.readApproval({
              caller: fixture.who,
              invocationId,
              signal,
            })
            if (outcome === '取消' || outcome === '超时')
              expect(record).toMatchObject({
                closed: outcome === '超时' ? 'expired' : 'cancelled',
                decision: null,
              })
            else
              expect(record).toMatchObject({
                decision: {
                  decision: outcome === '拒绝' ? 'reject' : 'approve_once',
                },
              })
            expect(fixture.execution).not.toHaveBeenCalled()
          } finally {
            await close(boot)
          }
        })
      },
    )

    test('Host 停止接纳后等待在途 Driver 和传输退出，SQLite 最后释放', async () => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<ToolOutput>()
        const fixture = toolFixture('allowed', {
          execute: () => {
            entered.resolve()
            return release.promise
          },
        })
        const mounting = Promise.withResolvers<HostControlPlaneContext>()
        const closing = mock(async () => {})
        const host = await createHostLifecycle({
          bootstrap: { ...fixture.options(path), tools: fixture.tools },
          controlPlane: {
            async start(context) {
              mounting.resolve(context)
            },
            close: closing,
          },
          startupRollbackTimeoutMs: 2_000,
        })
        const replacementOptions = {
          ...options(path, replacement),
          drivers: idleDrivers,
        }
        try {
          await host.start()
          const { getServices } = await mounting.promise
          const services = getServices()
          if (!services) throw new Error('控制面未开放')
          expect(services.approvals).not.toBeNull()
          await startTool({ facade: services.facade, start: host.start })
          await entered.promise
          const checked = fixture.readOwnerPolicy.mock.calls.map(
            ([live]) => live,
          )
          expect(checked).toHaveLength(2)
          expect(checked[0]).toBe(checked[1])
          expect(await host.shutdown(shutdownOptions(20))).toMatchObject({
            status: 'incomplete',
          })
          expect(getServices()).toBeNull()
          expect(closing).toHaveBeenCalledTimes(1)
          for (const binding of checked)
            expect(fixture.scopes.resolve(binding)).toBeUndefined()
          expect(
            await services.facade.createThread(fixture.who, {}),
          ).toMatchObject(unavailable)
          await expect(createCoreBootstrap(replacementOptions)).rejects.toThrow(
            'SQLite 已有 Host 持有写入资格',
          )
        } finally {
          release.resolve(output)
          expect(await host.shutdown(shutdownOptions())).toMatchObject({
            status: 'stopped',
          })
        }
        expect(closing).toHaveBeenCalledTimes(1)
        const reopened = await createCoreBootstrap(replacementOptions)
        await close(reopened)
      })
    })
  },
)
