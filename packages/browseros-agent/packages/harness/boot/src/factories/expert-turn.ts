import {
  authorizeExpertTurn,
  type CallerAccessResolver,
  type ExpertTurnOperation,
} from '@browseros/harness-core/access/caller-access'
import type { HarnessCore } from '@browseros/harness-core/create-harness-core'
import { EXPERT_TURN_AGENT } from '@browseros/harness-core/runtime/expert-turn'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import { EXPERT_TASK_TOOL_NAME } from '@browseros/harness-core-api/ports/expert-task'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { matchesApprovalTarget } from '@browseros/harness-protocol/app/approval'
import {
  type ExpertTurnAdmissionParams,
  type ExpertTurnAdmissionResult,
  type ExpertTurnSelection,
  type ExpertTurnTarget,
  type ExpertTurnView,
  ExpertTurnViewSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import {
  bindAuthorizedThreadRead,
  confirmThread,
  staleThread,
} from './authorized-thread-read'
import { isPendingAtSnapshot } from './browser-turn-approval'
import type { bindBrowserTurnApprovalResponse } from './browser-turn-approval-response'
import { bindExpertTaskControls } from './expert-task-control'
import type { bindExpertTasks } from './expert-tasks'
import {
  originalExpertIntent,
  readExpertTurnEvidence,
  readOriginalExpertTurn,
} from './expert-turn-evidence'
import { bindExpertTurnWatch } from './expert-turn-watch'

type Operation<
  M extends ExpertTurnOperation['method'],
  R = HarnessRequestResult<M>,
> = (
  caller: CallerContext,
  params: HarnessRequestParams<M>,
  options: RuntimeReadOptions,
) => Promise<RuntimeResult<R>>
type Guarded<M extends ExpertTurnOperation['method']> = Operation<
  M,
  { data: HarnessRequestResult<M>; canDeliver: () => boolean }
>
export interface ExpertTurnControls {
  watch?: ReturnType<typeof bindExpertTurnWatch>
  readTask?: Guarded<'expert/task/read'>
  refreshTask?: Operation<'expert/task/refresh'>
  cancelTask?: Operation<'expert/task/cancel'>
  respondCancel?: Operation<'expert/task/cancel/approval/respond'>
  capability: Guarded<'expert/turn/capability'>
  createThread: Operation<'expert/turn/thread/create'>
  start: Operation<'expert/turn/start'>
  admission: Guarded<'expert/turn/admission'>
  read: Guarded<'expert/turn/read'>
  respond: Operation<'expert/turn/approval/respond'>
  interrupt: Operation<'expert/turn/interrupt'>
}

function internal({ hostEpoch, principal }: PersistenceScope) {
  return { type: 'internal' as const, hostEpoch, principal }
}

/** 已兑换票的连接仍须逐方法授权。可信内部调用只在原连接主体核实后构造。 */
export function bindExpertTurnControls(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  runtime: HarnessCore,
  tasks: ReturnType<typeof bindExpertTasks> | undefined,
  respond: Parameters<typeof bindBrowserTurnApprovalResponse>[0],
  now: () => number,
  watchPresentation?: import('./plugin-directory').PluginDirectory['watchPresentation'],
): ExpertTurnControls | null {
  if (!tasks?.singleSendOnly || !respond) return null
  async function authorize(
    caller: CallerContext,
    request: ExpertTurnOperation,
    options?: RuntimeReadOptions,
  ) {
    if (caller.type !== 'connection') return staleThread()
    return authorizeExpertTurn(access, caller, request, options)
  }
  const queryAdmission = bindAuthorizedThreadRead<ExpertTurnAdmissionParams>(
    access,
    persistence,
    (_, caller, params, options) =>
      authorize(caller, { method: 'expert/turn/admission', params }, options),
  )
  const queryRead = bindAuthorizedThreadRead<ExpertTurnTarget>(
    access,
    persistence,
    (_, caller, params, options) =>
      authorize(caller, { method: 'expert/turn/read', params }, options),
  )
  const queryStop = bindAuthorizedThreadRead<ExpertTurnTarget>(
    access,
    persistence,
    (_, caller, params, options) =>
      authorize(caller, { method: 'expert/turn/interrupt', params }, options),
    'control',
  )
  const current = (
    scope: PersistenceScope,
    { expertId, expertRevision }: ExpertTurnSelection,
  ) => tasks.canSend(scope, { expertId, expertRevision })
  const { watermark, ...taskControls } = bindExpertTaskControls(
    access,
    persistence,
    runtime,
    tasks,
    now,
    respond,
  )
  const controls: ExpertTurnControls = {
    ...taskControls,
    async capability(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'expert/turn/capability', params },
        options,
      )
      if (!grant.ok) return grant
      const available = current(grant.value, params)
      return {
        ok: true,
        value: {
          data: { ...params, available },
          canDeliver: () =>
            !options.signal?.aborted &&
            current(grant.value, params) === available,
        },
      }
    },
    async createThread(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'expert/turn/thread/create', params },
        options,
      )
      if (!grant.ok) return grant
      if (!current(grant.value, params)) return staleThread()
      return runtime.facade.createThread(internal(grant.value), {
        agentDefinitionId: EXPERT_TURN_AGENT,
      })
    },
    async start(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'expert/turn/start', params },
        options,
      )
      if (!grant.ok) return grant
      // 已接纳时仅返回原凭据。只有全新的接纳才要求原专家仍可执行。
      return runtime.owner.startExpertTurn(
        grant.value.principal,
        params,
        (selection) => current(grant.value, selection),
      )
    },
    async admission(caller, params, options) {
      const result = await queryAdmission<ExpertTurnAdmissionResult>(
        caller,
        params,
        options,
        async (view, thread, scope) => {
          const found = await readOriginalExpertTurn(
            view,
            thread,
            scope,
            params,
          )
          return found.ok
            ? {
                ok: true,
                value: { receipt: found.value?.admission.receipt ?? null },
              }
            : found
        },
      )
      if (!result.ok) return result
      return {
        ok: true,
        value: {
          data: result.value.data,
          canDeliver: () => !options.signal?.aborted,
        },
      }
    },
    async read(caller, params, options) {
      const result = await queryRead<ExpertTurnView>(
        caller,
        params,
        options,
        async (view, thread, scope) => {
          if (!current(scope, params)) return staleThread()
          const found = await readOriginalExpertTurn(
            view,
            thread,
            scope,
            params,
          )
          if (!found.ok) return found
          if (!found.value) return staleThread()
          return readExpertTurnEvidence(view, found.value, tasks, params, now())
        },
      )
      if (!result.ok) return result
      const { data, scope } = result.value
      const parsed = ExpertTurnViewSchema.safeParse(data)
      if (!parsed.success) return staleThread()
      return {
        ok: true,
        value: {
          data: parsed.data,
          canDeliver: () =>
            !options.signal?.aborted &&
            (!data.pending || now() < data.pending.expiresAt) &&
            current(scope, params),
        },
      }
    },
    async respond(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'expert/turn/approval/respond', params },
        options,
      )
      if (!grant.ok) return grant
      const { approvalId, invocationId, threadId, turnId, decision } = params
      return respond(
        internal(grant.value),
        { approvalId, invocationId, threadId, turnId, decision },
        async (tx, approval, invocation) => {
          const found = await readOriginalExpertTurn(
            tx,
            await tx.threads.read(threadId),
            grant.value,
            params,
          )
          if (
            !found.ok ||
            !found.value ||
            !matchesApprovalTarget(approval.request, params)
          )
            return null
          const { snapshot, admission, active } = found.value
          const intent = originalExpertIntent(
            tasks,
            invocation,
            approval,
            admission,
            params,
          )
          if (!intent) return null
          if (approval.decision) return () => true
          if (
            !active ||
            invocation?.status !== 'prepared' ||
            !isPendingAtSnapshot(
              approval,
              snapshot,
              grant.value.principal.profileId,
              EXPERT_TASK_TOOL_NAME.send,
            )
          )
            return null
          return () =>
            current(grant.value, params) && now() < approval.request.expiresAt
        },
      )
    },
    async interrupt(caller, params, options) {
      const verified = await queryStop(
        caller,
        params,
        options,
        async (view, thread, scope) => {
          const found = await readOriginalExpertTurn(
            view,
            thread,
            scope,
            params,
          )
          if (!found.ok) return found
          return found.value ? confirmThread() : staleThread()
        },
      )
      if (!verified.ok) return verified
      // 撤权不妨碍停止原本地执行。它不能替用户确认或取消远端任务。
      return runtime.facade.interruptTurn(internal(verified.value.scope), {
        threadId: params.threadId,
        turnId: params.turnId,
      })
    },
  }
  return {
    ...controls,
    ...(persistence.watchThreadCommits && {
      watch: bindExpertTurnWatch(
        access,
        persistence,
        tasks,
        controls.read,
        watermark,
        watchPresentation,
      ),
    }),
  }
}
