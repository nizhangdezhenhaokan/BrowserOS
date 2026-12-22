import type { TurnScopeBinding } from '@browseros/harness-core/scopes/scope-registry'
import type {
  ExecutionPrincipal,
  ExecutionResourceReference,
} from '@browseros/harness-core-api/execution-context'
import {
  BROWSER_TAB_NAMESPACE,
  type BrowserServiceOptions,
  type BrowserTabGrant,
  type BrowserTabGrantRequest,
  type BrowserTabLease,
} from './api'

/** 代次绑定到本 Host。持久化引用本身不能重新取得 Tab。 */
export function createBrowserService({
  hostEpoch,
  scopes,
  now,
  scheduleDeadline,
  backend,
}: BrowserServiceOptions) {
  type GrantRecord = {
    readonly grant: BrowserTabGrant
    readonly principal: ExecutionPrincipal
    readonly target: string
    readonly revoked: AbortController
    readonly revoke: () => void
  }
  const grants = new Map<string, GrantRecord>()
  const active = new Set<BrowserTabLease>()
  const byScope = new WeakMap<
    TurnScopeBinding,
    {
      readonly lease: BrowserTabLease
      readonly isCurrent: () => boolean
    }
  >()
  const stopping = new AbortController()

  function current(
    { namespace, resourceId }: ExecutionResourceReference,
    principal: ExecutionPrincipal,
  ) {
    if (namespace !== BROWSER_TAB_NAMESPACE || stopping.signal.aborted) return
    const record = grants.get(resourceId)
    if (
      record?.principal.profileId === principal.profileId &&
      record.principal.subjectId === principal.subjectId &&
      !record.revoked.signal.aborted &&
      now() < record.grant.expiresAt
    )
      return record
    return undefined
  }

  function stop() {
    stopping.abort()
    for (const { revoke } of grants.values()) revoke()
  }

  return Object.freeze({
    hostEpoch,
    scopes,
    grant({ principal, target, expiresAt }: BrowserTabGrantRequest) {
      if (
        stopping.signal.aborted ||
        !principal.profileId ||
        !principal.subjectId ||
        !target ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now()
      )
        throw new Error('Browser Tab 授予或期限无效')
      const resourceId = crypto.randomUUID()
      const reference = Object.freeze({
        namespace: BROWSER_TAB_NAMESPACE,
        resourceId,
      })
      const grant = Object.freeze({ reference, expiresAt })
      const revoked = new AbortController()
      let cancelDeadline: (() => void) | undefined
      function revoke() {
        if (!grants.delete(resourceId)) return
        try {
          cancelDeadline?.()
        } finally {
          revoked.abort()
        }
      }
      grants.set(resourceId, {
        grant,
        principal: Object.freeze({
          profileId: principal.profileId,
          subjectId: principal.subjectId,
        }),
        target,
        revoked,
        revoke,
      })
      try {
        cancelDeadline = scheduleDeadline(expiresAt, revoke)
        if (revoked.signal.aborted) cancelDeadline()
      } catch (cause) {
        revoke()
        throw cause
      }
      return Object.freeze({ reference, revoke })
    },
    resolve(
      reference: ExecutionResourceReference,
      principal: ExecutionPrincipal,
    ) {
      return current(reference, principal)?.grant
    },
    open(
      child: TurnScopeBinding,
      parent: TurnScopeBinding,
      reference: ExecutionResourceReference,
      signal: AbortSignal,
      expiresAt: number,
    ): BrowserTabLease {
      const record = current(reference, child.principal)
      const childOwner = scopes.resolve(child)
      const parentOwner = scopes.resolve(parent)
      if (
        signal.aborted ||
        child.hostEpoch !== hostEpoch ||
        parent.hostEpoch !== hostEpoch ||
        !record ||
        current(reference, parent.principal) !== record ||
        !childOwner ||
        !parentOwner ||
        childOwner === parentOwner ||
        child.execution.agentInstanceId === parent.execution.agentInstanceId ||
        byScope.has(childOwner) ||
        !Number.isSafeInteger(expiresAt) ||
        now() >= expiresAt
      )
        throw new Error('Browser 子实例缺少有效 Tab 授予')

      const closed = new AbortController()
      const cancelDeadline = scheduleDeadline(expiresAt, () => closed.abort())
      const lifetime = AbortSignal.any([
        signal,
        closed.signal,
        record.revoked.signal,
        stopping.signal,
      ])
      const operations = new Set<Promise<string>>()
      const isCurrent = () =>
        !lifetime.aborted &&
        current(record.grant.reference, childOwner.principal) === record &&
        now() < expiresAt &&
        scopes.resolve(childOwner) === childOwner &&
        scopes.resolve(parentOwner) === parentOwner
      function check() {
        if (!isCurrent()) throw new Error('Browser Tab 原作用域或授予已失效')
      }
      const opening = Promise.resolve().then(() => {
        check()
        return backend.openTab(record.target, lifetime)
      })
      const ready = opening.then(() => check())
      void ready.catch(() => {})
      let closing: Promise<void> | undefined
      const lease = Object.freeze<BrowserTabLease>({
        grant: record.grant,
        lifetime,
        ready,
        async snapshot(maxBytes, signal, verify, dispatch, stillAuthorized) {
          check()
          const operation = AbortSignal.any([lifetime, signal])
          const handle = await opening
          check()
          operation.throwIfAborted()
          const task = Promise.resolve().then(async () => {
            await verify()
            check()
            operation.throwIfAborted()
            if (stillAuthorized && !stillAuthorized())
              throw new Error('Browser 原工具派发资格已失效')
            if (!handle.reportsDispatch) dispatch.markEntered()
            return handle.snapshot(maxBytes, operation, {
              ...dispatch,
              expiresAt: Math.min(
                dispatch.expiresAt,
                expiresAt,
                record.grant.expiresAt,
              ),
            })
          })
          operations.add(task)
          try {
            const text = await task
            check()
            operation.throwIfAborted()
            return text
          } finally {
            operations.delete(task)
          }
        },
        close() {
          if (closing) return closing
          // 先封闭新操作，再等待原后端退出。拒绝保留原清理结果。
          closing = Promise.resolve().then(async () => {
            const handle = await opening.catch(() => undefined)
            await Promise.allSettled(operations)
            await handle?.close()
            cancelDeadline()
            active.delete(lease)
          })
          closed.abort()
          return closing
        },
      })
      byScope.set(childOwner, { lease, isCurrent })
      active.add(lease)
      return lease
    },
    lease(target: TurnScopeBinding) {
      const owner = scopes.resolve(target)
      const entry = owner && byScope.get(owner)
      return entry?.isCurrent() ? entry.lease : undefined
    },
    stop,
    async drain() {
      stop()
      const results = await Promise.allSettled(
        [...active].map((lease) => lease.close()),
      )
      const failures = results.filter((result) => result.status === 'rejected')
      if (failures.length)
        throw new AggregateError(
          failures.map(({ reason }) => reason),
          'Browser 租约仍未确认释放',
        )
    },
  })
}

export type BrowserService = ReturnType<typeof createBrowserService>
