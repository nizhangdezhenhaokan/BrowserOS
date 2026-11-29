/** 静态与 Cordis 使用同一个 HookRegistry，读取核对用独立 SQLite 连接。 */
import { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import type { ModelService } from '@browseros/harness-core-api/ports/model'
import {
  type CoreBootstrap,
  type CoreBootstrapOptions,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { registerPluginHook } from '../../../cordis/src/bindings/hook-registration'
import { defineStaticPlugin } from '../../../cordis/src/loader/static-plugins'
import {
  getHookRegistry,
  HOOK_REGISTRY_SERVICE,
} from '../../../cordis/src/services/hook-registry-service'
import { createHookRegistry } from '../../../core/src/hooks/hook-registry'
import type {
  HookDefinition,
  HookDiagnostic,
  HookMap,
} from '../../../core/src/hooks/hook-types'
import { caller, requireSuccess, scope } from './core-sqlite-harness'
import { loopFixture } from './native-loop'

type StepHook = 'context/assemble' | 'model/prepare-request'
type AgentHook = StepHook | 'turn/started' | 'turn/settled'
export type Composition = 'static' | 'cordis'
export type Registration<K extends AgentHook> = Pick<
  HookDefinition<K>,
  'handlerId'
> &
  Partial<
    Pick<HookDefinition<K>, 'profileId' | 'scopeId' | 'priority' | 'timeoutMs'>
  > & { run: HookMap[K] }
export const host = 'step-hooks'
export const who = caller(host)
export const userText = '原用户输入'
const agent = 'agent-1'
export const shutdown = (ms = 5000) => ({
  signal: new AbortController().signal,
  deadlineAt: Date.now() + ms,
})

export async function until<T>(
  read: () => T | undefined | Promise<T | undefined>,
) {
  const deadline = AbortSignal.timeout(4000)
  for (;;) {
    deadline.throwIfAborted()
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(5)
  }
}

export function query<T>(path: string, run: (db: Database) => T) {
  const db = new Database(path, { readonly: true })
  try {
    return run(db)
  } finally {
    db.close()
  }
}

export async function openStepHooks<K extends StepHook>(
  path: string,
  composition: Composition,
  model: ModelService,
  hookName: K,
  registrations: readonly Registration<K>[],
) {
  const fixture = loopFixture(path, model, false, undefined, host)
  const f = await openAgentHooks(composition, fixture.options, (register) => {
    for (const registration of registrations) register(hookName, registration)
  })
  return { ...f, base: { ...f.base, hookName }, values: fixture.values }
}

/** 两种装配使用相同的注册清单，步骤和生命周期用例分别提供实际 Driver。 */
export async function openAgentHooks(
  composition: Composition,
  options: CoreBootstrapOptions,
  install: (
    register: <K extends AgentHook>(
      name: K,
      registration: Registration<K>,
    ) => void,
  ) => void,
  maxPendingObservers = 4,
) {
  const diagnostics: HookDiagnostic[] = []
  const hooks = createHookRegistry({
    hostEpoch: host,
    maxRegistrations: 16,
    maxPendingObservers,
    onDiagnostic: (event) => {
      diagnostics.push(event)
    },
  })
  const base = {
    scopeId: agent,
    ownerId: 'step-hook-provider',
    profileId: scope(host, 'read').principal.profileId,
    handlerId: 'default',
    capabilities: [],
    priority: 0,
    timeoutMs: 1000,
  }
  let released = false
  const plugin = defineStaticPlugin({
    id: 'test-step-hook',
    inject: [HOOK_REGISTRY_SERVICE],
    schema: { parse: () => null },
    apply(ctx, _config, owner) {
      expect(getHookRegistry(ctx)).toBe(hooks)
      install((hookName, { run, ...registration }) =>
        registerPluginHook(
          ctx,
          owner,
          { ...base, ...registration, hookName },
          run,
        ),
      )
      ctx.effect(() => () => {
        released = true
      })
    },
  })
  const disposals: (() => Promise<void>)[] = []
  if (composition === 'static')
    install((hookName, { run, ...registration }) => {
      disposals.push(
        hooks.register({ ...base, ...registration, hookName }, run).dispose,
      )
    })
  const configured = { ...options, core: { ...options.core, hooks } }
  const boot = await (composition === 'static'
    ? createCoreBootstrap(configured)
    : createPluginBootstrap(configured, {
        catalog: [plugin],
        beforeCore: [
          {
            id: plugin.id,
            ownerId: base.ownerId,
            scopeId: base.scopeId,
            config: null,
          },
        ],
      }))
  await boot.start()
  return {
    boot,
    base,
    hooks,
    diagnostics,
    released: () => released,
    async close() {
      expect(await boot.shutdown(shutdown())).toMatchObject({
        status: 'stopped',
      })
      await Promise.all(disposals.map((dispose) => dispose()))
    },
  }
}

export async function start(boot: CoreBootstrap) {
  const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
  const { turnId } = requireSuccess(
    await boot.facade.startTurn(who, {
      threadId: thread.threadId,
      clientRequestId: 'step-hook-test',
      input: [{ type: 'text', text: userText }],
    }),
  )
  return { threadId: thread.threadId, turnId }
}

export function terminal(
  boot: CoreBootstrap,
  target: { threadId: string; turnId: string },
) {
  return until(async () => {
    const { turn } = requireSuccess(await boot.facade.readTurn(who, target))
    return ['completed', 'failed', 'cancelled', 'interrupted'].includes(
      turn.status,
    )
      ? turn
      : undefined
  })
}

export function noDispatch(path: string) {
  return query(path, (db) => {
    expect(db.query('SELECT * FROM harness_model_attempts').all()).toEqual([])
    expect(db.query('SELECT * FROM harness_tool_invocations').all()).toEqual([])
  })
}
