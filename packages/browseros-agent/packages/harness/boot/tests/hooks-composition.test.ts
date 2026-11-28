import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { registerPluginHook } from '@browseros/harness-cordis/bindings/hook-registration'
import { defineStaticPlugin } from '@browseros/harness-cordis/loader/static-plugins'
import {
  getHookRegistry,
  HOOK_REGISTRY_SERVICE,
} from '@browseros/harness-cordis/services/hook-registry-service'
import { createHookRegistry } from '@browseros/harness-core/hooks/hook-registry'
import type {
  HookDefinition,
  HookDiagnostic,
  HookMap,
  HookName,
} from '@browseros/harness-core/hooks/hook-types'
import type { ToolExecutionResult } from '@browseros/harness-core-api/ports/tool-executor'
import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import {
  caller,
  requireSuccess,
  withSqliteFile,
} from '../../storage/tests/fixtures/core-sqlite-harness'
import {
  loopFixture,
  modelFixture,
} from '../../storage/tests/fixtures/native-loop'
import { createCoreBootstrap } from '../src/core-bootstrap'
import { createPluginBootstrap } from '../src/plugin-bootstrap'

async function until<T>(read: () => T | undefined | Promise<T | undefined>) {
  const signal = AbortSignal.timeout(5000)
  for (;;) {
    signal.throwIfAborted()
    const result = await read()
    if (result !== undefined) return result
    await Bun.sleep(5)
  }
}
const closing = (ms = 5000) => ({
  signal: new AbortController().signal,
  deadlineAt: Date.now() + ms,
})
const scenarios = [
  'transform',
  'reject',
  'invalid',
  'policy-denied',
  'observer-fails',
  'approval',
] as const
type Scenario = (typeof scenarios)[number]

async function run(composition: 'static' | 'cordis', scenario: Scenario) {
  let transcript: unknown
  await withSqliteFile(async (path) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const fixture = loopFixture(
      path,
      modelFixture({
        onExecute: () => entered.resolve(),
        beforeStep: (step) => (step === 1 ? release.promise : undefined),
      }),
    )
    const diagnostics: HookDiagnostic[] = []
    const hooks = createHookRegistry({
      hostEpoch: fixture.options.hostEpoch,
      maxRegistrations: 16,
      maxPendingObservers: 4,
      onDiagnostic: (event) => {
        diagnostics.push(event)
      },
    })
    const metadata = {
      ownerId: 'hook-owner',
      scopeId: 'native-tools',
      profileId: fixture.own.profileId,
      capabilities: [],
      priority: 0,
      timeoutMs: 1000,
    }
    const before: HookDefinition<'tool/before-execute'> = {
      ...metadata,
      hookName: 'tool/before-execute',
      handlerId: 'transform',
    }
    const after: HookDefinition<'tool/after-execute'> = {
      ...metadata,
      hookName: 'tool/after-execute',
      handlerId: 'observer',
    }
    const results: ToolExecutionResult[] = []
    const trace: string[] = []
    const policyArguments: unknown[] = []
    const approvals: PendingApproval[] = []
    const disposals: (() => Promise<void>)[] = []
    let pluginReleased = false
    function install(
      register: <K extends HookName>(
        definition: HookDefinition<K>,
        handler: HookMap[K],
      ) => void,
    ) {
      register(before, ({ arguments: value }) => {
        trace.push(`before:${value}`)
        if (scenario === 'reject') throw new Error('测试拒绝')
        if (scenario === 'invalid') return '不是整数'
        return Number(value) + 10
      })
      register(after, ({ result }) => {
        results.push(result)
        trace.push('observe')
        expect(Object.isFrozen(result.snapshot)).toBe(true)
        if (scenario === 'observer-fails') {
          expect(Reflect.set(result.snapshot, 'status', 'failed')).toBe(false)
          throw new Error('测试观察失败')
        }
      })
      register({ ...after, handlerId: 'tail', priority: 1 }, () => {
        trace.push('tail')
      })
    }
    const plugin = defineStaticPlugin({
      id: 'hooks',
      inject: [HOOK_REGISTRY_SERVICE],
      schema: { parse: () => null },
      apply(ctx, _config, owner) {
        expect(getHookRegistry(ctx)).toBe(hooks)
        install((definition, handler) =>
          registerPluginHook(ctx, owner, definition, handler),
        )
        ctx.effect(() => () => {
          pluginReleased = true
        })
      },
    })
    if (composition === 'static')
      install((definition, handler) => {
        disposals.push(hooks.register(definition, handler).dispose)
      })
    const tools = fixture.options.tools
    if (!tools?.notifyApproval) throw new Error('需要工具和审批通知装配')
    const expiresAt = Date.now() + 10_000
    const options = {
      ...fixture.options,
      core: { ...fixture.options.core, hooks },
      tools: {
        ...tools,
        notifyApproval: (pending: Readonly<PendingApproval>): undefined => {
          approvals.push(pending)
          return undefined
        },
        async readCurrent(...args: Parameters<typeof tools.readCurrent>) {
          const [request] = args
          policyArguments.push(request.intent.arguments)
          if (scenario === 'policy-denied') return null
          const policy = await tools.readCurrent(...args)
          return policy &&
            scenario === 'approval' &&
            request.intent.arguments === 11
            ? {
                ...policy,
                scopes: policy.scopes.map((scope) => ({
                  ...scope,
                  approval: {
                    reason: '变换后审批',
                    argumentsSummary: '11',
                    resourceScopeSummary: '只读工具',
                    expiresAt,
                  },
                })),
              }
            : policy
        },
      },
    }
    const boot =
      composition === 'cordis'
        ? await createPluginBootstrap(options, {
            catalog: [plugin],
            beforeCore: [
              {
                id: plugin.id,
                ownerId: metadata.ownerId,
                scopeId: metadata.scopeId,
                config: null,
              },
            ],
          })
        : await createCoreBootstrap(options)
    try {
      await boot.start()
      const who = caller(options.hostEpoch)
      const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
      const accepted = requireSuccess(
        await boot.facade.startTurn(who, {
          threadId: thread.threadId,
          clientRequestId: 'hooks',
          input: [{ type: 'text', text: '固定 Hook' }],
        }),
      )
      await entered.promise
      // 接纳后增加变换不得影响本轮的任何一步。
      disposals.push(
        hooks.register({ ...before, handlerId: 'late' }, () => 999).dispose,
      )
      release.resolve()
      if (scenario === 'approval') {
        const pending = await until(() => approvals[0])
        expect(fixture.values).toEqual([])
        if (!boot.respondApproval) throw new Error('缺少审批入口')
        requireSuccess(
          await boot.respondApproval(who, {
            threadId: thread.threadId,
            turnId: accepted.turnId,
            invocationId: pending.invocationId,
            approvalId: pending.approvalId,
            decision: 'approve_once',
          }),
        )
      }
      const target = { threadId: thread.threadId, turnId: accepted.turnId }
      const terminal = await until(async () => {
        const value = requireSuccess(await boot.facade.readTurn(who, target))
        return ['completed', 'failed', 'cancelled'].includes(value.turn.status)
          ? value
          : undefined
      })
      await hooks.drain()
      const succeeded = ['transform', 'observer-fails', 'approval'].includes(
        scenario,
      )
      expect(fixture.values).toEqual(succeeded ? [11, 12] : [])
      if (succeeded) {
        expect(policyArguments).toEqual([11, 11, 12, 12])
        expect(
          results.map((result) =>
            result.status === 'recorded'
              ? result.snapshot.status
              : result.status,
          ),
        ).toEqual(['succeeded', 'succeeded'])
      }
      if (scenario === 'observer-fails')
        expect(diagnostics.map((event) => event.code)).toEqual([
          'failed',
          'failed',
        ])
      const beforeReplay = trace.length
      await boot.facade.readTurn(who, target)
      requireSuccess(
        await boot.facade.readHistory(who, {
          threadId: thread.threadId,
          limit: 16,
        }),
      )
      expect(trace.length).toBe(beforeReplay)
      transcript = {
        trace,
        policyArguments,
        values: fixture.values,
        diagnostics,
        status: terminal.turn.status,
      }
    } finally {
      release.resolve()
      expect(await boot.shutdown(closing())).toMatchObject({
        status: 'stopped',
      })
      await Promise.all(disposals.map((dispose) => dispose()))
    }
    expect(pluginReleased).toBe(composition === 'cordis')
  })
  return transcript
}

test.each([...scenarios])(
  '静态和 Cordis 的 Hook、授权和结果一致：%s',
  async (scenario) => {
    expect(await run('cordis', scenario)).toEqual(await run('static', scenario))
  },
)

test.each(['before', 'after'] as const)(
  '%s Hook 超时后保留插件资源与 SQLite，等待原任务退出',
  async (phase) => {
    await withSqliteFile(async (path) => {
      const fixture = loopFixture(path, modelFixture())
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let disposed = false
      const diagnostics: HookDiagnostic[] = []
      const hooks = createHookRegistry({
        hostEpoch: fixture.options.hostEpoch,
        maxRegistrations: 8,
        maxPendingObservers: 1,
        onDiagnostic: (event) => {
          diagnostics.push(event)
        },
      })
      const plugin = defineStaticPlugin({
        id: 'slow',
        inject: [HOOK_REGISTRY_SERVICE],
        schema: { parse: () => null },
        apply(ctx, _config, owner) {
          const common = {
            handlerId: 'slow',
            profileId: fixture.own.profileId,
            capabilities: [],
            priority: 0,
            timeoutMs: 15,
          }
          if (phase === 'before')
            registerPluginHook(
              ctx,
              owner,
              { ...common, hookName: 'tool/before-execute' },
              async (input) => {
                entered.resolve()
                await release.promise
                return input.arguments
              },
            )
          else
            registerPluginHook(
              ctx,
              owner,
              { ...common, hookName: 'tool/after-execute' },
              async () => {
                entered.resolve()
                await release.promise
              },
            )
          ctx.effect(() => () => {
            disposed = true
          })
        },
      })
      const boot = await createPluginBootstrap(
        { ...fixture.options, core: { ...fixture.options.core, hooks } },
        {
          catalog: [plugin],
          beforeCore: [
            {
              id: plugin.id,
              ownerId: 'slow-owner',
              scopeId: 'native-tools',
              config: null,
            },
          ],
        },
      )
      try {
        await boot.start()
        const who = caller(fixture.options.hostEpoch)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const turn = requireSuccess(
          await boot.facade.startTurn(who, {
            threadId: thread.threadId,
            clientRequestId: 'slow',
            input: [{ type: 'text', text: '等待' }],
          }),
        )
        await entered.promise
        if (phase === 'after')
          await until(async () =>
            requireSuccess(
              await boot.facade.readTurn(who, {
                threadId: thread.threadId,
                turnId: turn.turnId,
              }),
            ).turn.status === 'completed'
              ? true
              : undefined,
          )
        expect(await boot.shutdown(closing(30))).toMatchObject({
          status: 'incomplete',
        })
        expect(disposed).toBe(false)
        const db = new Database(path, { readonly: true })
        try {
          expect(
            db.query('SELECT host_epoch FROM harness_host_ownership').get(),
          ).toEqual({ host_epoch: fixture.options.hostEpoch })
        } finally {
          db.close()
        }
        if (phase === 'before') expect(fixture.values).toEqual([])
        else {
          expect(fixture.values).toEqual([1, 2])
          expect(diagnostics.map((event) => event.code)).toContain('timeout')
          expect(diagnostics.map((event) => event.code)).toContain('capacity')
        }
      } finally {
        release.resolve()
        expect(await boot.shutdown(closing())).toMatchObject({
          status: 'stopped',
        })
      }
      expect(disposed).toBe(true)
    })
  },
)
