import type { DriverExecutionTarget } from '@browseros/harness-core-api/execution-driver'
import type {
  SandboxAdmission,
  SandboxLease,
  SandboxRequirement,
  SandboxService,
} from './api'
import {
  satisfiesIsolation,
  trustedLocalCapabilities,
} from './capabilities/resolve'

type ScopeBinding = DriverExecutionTarget & { readonly resourceScopeId: string }

interface SandboxOptions {
  readonly hostEpoch: string
  /** 借用 Core ScopeRegistry，同值重登记也有新的对象身份。 */
  readonly scopes: {
    readonly resolve: (binding: ScopeBinding) => ScopeBinding | undefined
  }
}

/** 一次 Host 持有租约，领域服务在原句柄退出后释放。 */
export function createSandboxService({
  hostEpoch,
  scopes,
}: SandboxOptions): SandboxService {
  const active = new Set<Promise<void>>()
  const stopping = new AbortController()
  let draining: Promise<void> | undefined

  function stop() {
    stopping.abort()
  }

  /** 工具与 Driver 共用原登记代次、撤销与实际释放。 */
  function acquire(
    target: ScopeBinding | null,
    requirement: SandboxRequirement,
    signal: AbortSignal,
    grantSignal: AbortSignal,
  ): SandboxAdmission {
    if (!satisfiesIsolation(trustedLocalCapabilities, requirement))
      return { status: 'denied', reason: 'isolation' }
    if (stopping.signal.aborted) return { status: 'denied', reason: 'stopped' }
    if (signal.aborted) return { status: 'denied', reason: 'cancelled' }
    if (target?.hostEpoch !== hostEpoch || grantSignal.aborted)
      return { status: 'denied', reason: 'authorization' }

    const originalScope = scopes.resolve(target)
    if (!originalScope || grantSignal.aborted)
      return { status: 'denied', reason: 'authorization' }
    if (stopping.signal.aborted) return { status: 'denied', reason: 'stopped' }
    if (signal.aborted) return { status: 'denied', reason: 'cancelled' }

    const { promise, resolve } = Promise.withResolvers<void>()
    const lease = Object.freeze<SandboxLease>({
      signal: AbortSignal.any([signal, grantSignal, stopping.signal]),
      check() {
        if (signal.aborted || stopping.signal.aborted) return 'cancelled'
        if (
          !active.has(promise) ||
          grantSignal.aborted ||
          scopes.resolve(target) !== originalScope
        )
          return 'authorization'
        return null
      },
      [Symbol.dispose]() {
        if (active.delete(promise)) resolve()
      },
    })
    active.add(promise)
    return { status: 'acquired', lease }
  }

  return Object.freeze<SandboxService>({
    capabilities: trustedLocalCapabilities,
    acquire({ context, origin }, requirement, signal, grantSignal) {
      const target =
        origin.source === 'external-mcp'
          ? null
          : {
              hostEpoch: context.hostEpoch,
              principal: context.principal,
              execution: origin.turn,
              resourceScopeId: context.resources.scopeId,
            }
      return acquire(target, requirement, signal, grantSignal)
    },
    acquireTurn(context, requirement, signal, grantSignal) {
      return acquire(
        {
          hostEpoch: context.hostEpoch,
          principal: context.principal,
          execution: context.execution,
          resourceScopeId: context.resources.scopeId,
        },
        requirement,
        signal,
        grantSignal,
      )
    },
    stop,
    drain() {
      stop()
      draining ??= Promise.all(active).then(() => {})
      return draining
    },
  })
}
