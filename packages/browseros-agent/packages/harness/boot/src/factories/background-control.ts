import {
  authorizeBackground,
  type BackgroundOperation,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import { stageThreadCreation } from '@browseros/harness-core/persistence/admission-facts'
import { readBoundTurn } from '@browseros/harness-core/runtime/turn-controller'
import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type { PersistedJob } from '@browseros/harness-core-api/ports/job-execution'
import type {
  HarnessPersistence,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { type JobCaller, JobCommandError } from '@browseros/harness-jobs/api'
import { BACKGROUND_AGENT } from '@browseros/harness-protocol/app/jobs'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import type { ServiceCatalogChanged } from '@browseros/harness-protocol/app/service-catalog'
import { WORKFLOW_TOOL_AGENT } from '@browseros/harness-protocol/app/thread'
import type { WorkflowChoice } from '@browseros/harness-protocol/app/workflow'
import { sameThreadGrant, staleThread } from './authorized-thread-read'
import { createCommitWake } from './thread-commit-wake'

export type BackgroundMethod = BackgroundOperation['method']
export interface BackgroundPolicy {
  readonly principal: ExecutionPrincipal
  readonly revision: string
  readonly choices?: readonly WorkflowChoice[]
  readonly statistics?: ToolRegistrationReference
  readonly allows: (method: BackgroundMethod) => boolean
  readonly onRevoke: (revoked: () => void) => () => void
}
export type BackgroundTarget = Parameters<
  Parameters<NonNullable<HarnessPersistence['watchBackgroundCommits']>>[1]
>[0]

export interface BackgroundExecution {
  scope: PersistenceScope
  caller: JobCaller
  check: () => void
  signal?: AbortSignal
}
export function success<T>(value: T) {
  return { ok: true as const, value }
}
export function rejected(
  code:
    | 'PERMISSION_DENIED'
    | 'STALE_RESOURCE'
    | 'REQUEST_ID_CONFLICT' = 'STALE_RESOURCE',
): RuntimeResult<never> {
  return {
    ok: false,
    error: {
      message: '后台任务授权或原记录已失效',
      data: { code, retryable: false },
    },
  }
}
export async function stageBackgroundRoot(
  tx: PersistenceTransaction,
  profileId: string,
  threadId: string,
  now: number,
  driver: 'tool-task' | 'native-loop' = 'native-loop',
) {
  if (await tx.threads.read(threadId))
    throw new JobCommandError('REQUEST_ID_CONFLICT', '原任务根已存在')
  await stageThreadCreation(tx, {
    profileId,
    threadId,
    origin: { type: 'root' },
    agentDefinitionId:
      driver === 'tool-task' ? WORKFLOW_TOOL_AGENT : BACKGROUND_AGENT,
    driver,
    title: '后台任务',
    archived: false,
    createdAt: now,
    updatedAt: now,
  })
}

export function backgroundControl(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  policy: BackgroundPolicy,
) {
  const matches = (scope: PersistenceScope) =>
    scope.hostEpoch === access.hostEpoch &&
    scope.principal.profileId === policy.principal.profileId &&
    scope.principal.subjectId === policy.principal.subjectId
  function bind<M extends Exclude<BackgroundMethod, 'jobs/watch'>>(
    method: M,
    run: (
      execution: BackgroundExecution,
      params: HarnessRequestParams<M>,
    ) => Promise<RuntimeResult<HarnessRequestResult<M>>>,
  ) {
    return async (
      input: CallerContext,
      params: HarnessRequestParams<M>,
      options: RuntimeReadOptions,
    ) => {
      if (input.type !== 'connection' || !policy.allows(method))
        return rejected('PERMISSION_DENIED')
      const operation = { method, params } as BackgroundOperation
      const grant = await authorizeBackground(access, input, operation, options)
      if (!grant.ok) return grant
      const { hostEpoch, principal } = grant.value
      const canDeliver = () =>
        !options.signal?.aborted &&
        matches(grant.value) &&
        policy.allows(method)
      if (!canDeliver()) return rejected('PERMISSION_DENIED')
      const check = () => {
        if (!canDeliver())
          throw new JobCommandError('PERMISSION_DENIED', '后台任务授权失效')
      }
      const result = await run(
        {
          scope: grant.value,
          caller: { type: 'internal', hostEpoch, principal },
          check,
          ...options,
        },
        params,
      )
      if (!result.ok) return result
      const latest = await authorizeBackground(
        access,
        input,
        operation,
        options,
      )
      if (
        !latest.ok ||
        !sameThreadGrant(grant.value, latest.value) ||
        !canDeliver()
      )
        return rejected()
      return success({ data: result.value, canDeliver })
    }
  }
  function observe(
    visible: (
      view: PersistenceReadView,
      target: BackgroundTarget,
    ) => Promise<boolean>,
  ) {
    return async (
      caller: CallerContext,
      params: HarnessRequestParams<'jobs/watch'>,
      notify: (hint: ServiceCatalogChanged) => void,
      fail: () => void,
      options: RuntimeReadOptions,
    ): Promise<RuntimeResult<{ close(): Promise<void> }>> => {
      const listen = persistence.watchBackgroundCommits
      if (
        !listen ||
        caller.type !== 'connection' ||
        !policy.allows('jobs/watch')
      )
        return rejected('PERMISSION_DENIED')
      const authorize = (reads: RuntimeReadOptions) =>
        authorizeBackground(
          access,
          caller,
          { method: 'jobs/watch', params },
          reads,
        )
      const initial = await authorize(options)
      if (!initial.ok) return initial
      const scope = initial.value
      if (!matches(scope) || !policy.allows('jobs/watch')) return staleThread()
      const lifetime = new AbortController()
      const { signal } = lifetime
      let pending = new Map<string, BackgroundTarget>()
      let detach: (() => void) | undefined
      let revoke: (() => void) | undefined
      const stop = () => {
        if (signal.aborted) return
        lifetime.abort()
        detach?.()
        revoke?.()
        pending.clear()
      }
      function unavailable() {
        if (signal.aborted) return
        stop()
        notify({ status: 'unavailable' })
      }
      async function verify() {
        const grant = await authorize({ signal })
        return (
          grant.ok &&
          sameThreadGrant(scope, grant.value) &&
          policy.allows('jobs/watch')
        )
      }
      const { wake, drained } = createCommitWake(
        signal,
        async () => {
          const batch = pending
          pending = new Map()
          if (!(await verify())) return unavailable()
          const changed = await persistence.read(
            scope,
            async (view) => {
              for (const target of batch.values()) {
                signal.throwIfAborted()
                if (await visible(view, target)) return true
              }
              return false
            },
            { signal },
          )
          if (!(await verify())) return unavailable()
          if (changed && !signal.aborted) notify({ status: 'changed' })
        },
        () => {
          stop()
          fail()
        },
      )
      try {
        options.signal?.throwIfAborted()
        detach = listen(scope.principal, (target) => {
          if (signal.aborted) return
          pending.set(JSON.stringify(target), target)
          if (pending.size > 256) {
            stop()
            fail()
            return
          }
          wake()
        })
        revoke = policy.onRevoke(unavailable)
        if (!(await verify()) || signal.aborted) {
          stop()
          return rejected()
        }
        return success({
          async close() {
            stop()
            await drained()
          },
        })
      } catch {
        stop()
        return rejected()
      }
    }
  }
  return { bind, observe }
}

export async function originalJobTurn(
  view: PersistenceReadView,
  scope: PersistenceScope,
  record: PersistedJob,
) {
  if (record.kind !== 'agent' || !record.snapshot.turnId) return null
  const { threadId, turnId } = record.snapshot
  const bound = await readBoundTurn(view, scope, { threadId, turnId })
  if (!bound.ok) return null
  const { turn } = bound.value
  const admission = await view.admissions.find(threadId, record.turnRequestId)
  if (
    !admission ||
    admission.receipt.turnId !== turnId ||
    admission.receipt.acceptedSeq !== turn.acceptedSeq ||
    admission.context.principal.subjectId !== scope.principal.subjectId ||
    admission.context.principal.profileId !== scope.principal.profileId ||
    admission.context.lineage.type !== 'root' ||
    admission.configuration.agent.agentDefinitionId !== BACKGROUND_AGENT ||
    turn.clientRequestId !== record.turnRequestId
  )
    return null
  return { turnId, acceptedSeq: turn.acceptedSeq, status: turn.status }
}

export function backgroundThread(
  kind: 'job' | 'flow' | 'parent' | 'side',
  revision: string,
  key: string,
) {
  return `${kind}.${revision}.${key}`
}
