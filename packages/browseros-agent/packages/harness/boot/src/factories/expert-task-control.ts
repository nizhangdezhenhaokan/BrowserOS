import {
  authorizeExpertTurn,
  type CallerAccessResolver,
  type ExpertTurnOperation,
} from '@browseros/harness-core/access/caller-access'
import type { HarnessCore } from '@browseros/harness-core/create-harness-core'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import {
  isTerminalExpertTask,
  type RemoteTaskBinding,
  type RemoteTaskState,
} from '@browseros/harness-core-api/ports/expert-task'
import type {
  HarnessPersistence,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { matchesApprovalTarget } from '@browseros/harness-protocol/app/approval'
import {
  canCancelExpertTask,
  type ExpertTaskRefreshParams,
  type ExpertTaskTarget,
  type ExpertTaskView,
  ExpertTaskViewSchema,
  expertTaskState,
  expertTaskVersion,
} from '@browseros/harness-protocol/app/expert-task'
import type { ExpertTurnTarget } from '@browseros/harness-protocol/app/expert-turn'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  bindAuthorizedThreadRead,
  sameThreadGrant,
  staleThread,
} from './authorized-thread-read'
import type { bindBrowserTurnApprovalResponse } from './browser-turn-approval-response'
import {
  type ExpertManagement,
  readExpertTaskEvidence,
} from './expert-task-evidence'
import { readerRequestId } from './expert-task-reader'
import type { bindExpertTasks } from './expert-tasks'
import type { ExpertTurnControls } from './expert-turn'
import {
  readExpertTurnEvidence,
  readOriginalExpertTurn,
} from './expert-turn-evidence'

type TaskRequest = Extract<
  ExpertTurnOperation,
  { method: `expert/task/${string}` }
>

/** 仅用于 Host 内部观察。标识、内部线程和控制参数不会出现在变更提示里。 */
export type ExpertTaskWatermark = (
  caller: CallerContext,
  target: ExpertTaskTarget,
  options: RuntimeReadOptions,
) => Promise<
  | {
      reader?: string | undefined
      version: number
      phase: string
      outcome?: string | undefined
      status?: string | undefined
      approval?: string | undefined
    }
  | undefined
>

/** 签名资格和原回执访问许可同时成立才可管理原任务。read 永远不创建执行。 */
export function bindExpertTaskControls(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  runtime: HarnessCore,
  tasks: ReturnType<typeof bindExpertTasks>,
  now: () => number,
  respond: NonNullable<Parameters<typeof bindBrowserTurnApprovalResponse>[0]>,
): Pick<
  ExpertTurnControls,
  'readTask' | 'refreshTask' | 'cancelTask' | 'respondCancel'
> & { watermark?: ExpertTaskWatermark } {
  const reader = tasks.reader
  if (!reader) return {}
  const admitting = new Set<string>()
  const readOriginal = bindAuthorizedThreadRead<ExpertTurnTarget>(
    access,
    persistence,
    (_, caller, params, options) =>
      authorizeExpertTurn(
        access,
        caller,
        { method: 'expert/turn/read', params },
        options,
      ),
  )

  function permissions(
    readScope: PersistenceScope,
    binding: RemoteTaskBinding,
  ): ExpertManagement | undefined {
    if (!reader) return
    const read =
      reader.readTool && reader.canManage(readScope, binding, 'read')
        ? { grant: readScope, tool: reader.readTool }
        : undefined
    const cancelScope = reader.signedCancel && {
      ...readScope,
      authorization: reader.signedCancel,
    }
    const cancel =
      reader.cancelTool &&
      cancelScope &&
      reader.canManage(cancelScope, binding, 'cancel')
        ? { grant: cancelScope, tool: reader.cancelTool }
        : undefined
    return read || cancel ? { agent: reader.agent, read, cancel } : undefined
  }

  type Bound = {
    binding: RemoteTaskBinding
    state: ExpertTaskView
    initial: RemoteTaskState
    allowed: ExpertManagement
  }
  async function readBound(
    view: PersistenceReadView,
    thread: ThreadSnapshot | null,
    scope: PersistenceScope,
    readScope: PersistenceScope,
    target: ExpertTaskTarget,
  ): Promise<RuntimeResult<Bound>> {
    const { taskId, ...original } = target
    if (!tasks.canSend(scope, original)) return staleThread()
    const found = await readOriginalExpertTurn(view, thread, scope, original)
    if (!found.ok || !found.value || found.value.active) return staleThread()
    const evidence = await readExpertTurnEvidence(
      view,
      found.value,
      tasks,
      original,
      now(),
    )
    if (
      !evidence.ok ||
      evidence.value.reply?.kind !== 'task' ||
      evidence.value.reply.taskId !== taskId
    )
      return staleThread()
    const binding = await view.expertTasks?.find(original.threadId, taskId)
    const allowed = binding && permissions(readScope, binding)
    if (!binding || !allowed) return staleThread()
    const state = ExpertTaskViewSchema.safeParse(
      await readExpertTaskEvidence(view, target, binding, allowed, now()),
    )
    return state.success
      ? {
          ok: true,
          value: {
            binding,
            state: state.data,
            initial: evidence.value.reply.state,
            allowed,
          },
        }
      : staleThread()
  }

  async function inspect(
    caller: CallerContext,
    request: TaskRequest,
    options: RuntimeReadOptions,
  ) {
    if (caller.type !== 'connection' || !reader) return staleThread()
    const grant = await authorizeExpertTurn(access, caller, request, options)
    if (!grant.ok) return grant
    const {
      expertId,
      expertRevision,
      threadId,
      turnId,
      clientRequestId,
      textDigest,
      acceptedSeq,
      taskId,
    } = request.params
    const original = {
      expertId,
      expertRevision,
      threadId,
      turnId,
      clientRequestId,
      textDigest,
      acceptedSeq,
    }
    const target = { ...original, taskId }
    const snapshot =
      request.method === 'expert/task/read'
        ? grant
        : await authorizeExpertTurn(
            access,
            caller,
            { method: 'expert/task/read', params: target },
            options,
          )
    if (!snapshot.ok) return snapshot
    const readScope = snapshot.value
    const result = await readOriginal<Bound>(
      caller,
      original,
      options,
      (view, thread, scope) =>
        readBound(view, thread, scope, readScope, target),
    )
    if (!result.ok) return result
    const confirmed = await authorizeExpertTurn(
      access,
      caller,
      request,
      options,
    )
    if (!confirmed.ok) return confirmed
    if (!sameThreadGrant(grant.value, confirmed.value)) return staleThread()
    const { scope, data } = result.value
    const current = () => {
      const allowed = permissions(readScope, data.binding)
      return (
        !options.signal?.aborted &&
        tasks.canSend(scope, original) &&
        !!allowed &&
        !!allowed.read === !!data.allowed.read &&
        !!allowed.cancel === !!data.allowed.cancel
      )
    }
    return current()
      ? {
          ok: true as const,
          value: {
            ...data,
            grant: grant.value,
            current,
            scope,
            readScope,
            target,
          },
        }
      : staleThread()
  }

  async function start<P extends ExpertTaskRefreshParams>(
    caller: CallerContext,
    request: TaskRequest & { params: P },
    options: RuntimeReadOptions,
    action: 'read' | 'cancel',
  ): Promise<RuntimeResult<P & { version: number }>> {
    const { params } = request
    if (!reader) return staleThread()
    // 从核验到接纳只允许一名创建者。接纳后由 Core 的原请求键与活跃槽位互斥。
    const { taskId, expectedVersion } = params
    if (caller.type !== 'connection') return staleThread()
    const { profileId, subjectId } = caller.session
    const key = JSON.stringify([caller.hostEpoch, profileId, subjectId, taskId])
    if (admitting.has(key)) return staleThread()
    admitting.add(key)
    try {
      const result = await inspect(caller, request, options)
      if (!result.ok) return result
      const { state, grant, initial, current, allowed } = result.value
      const permission = allowed[action]
      if (
        !permission ||
        !sameThreadGrant(permission.grant, grant) ||
        grant.access !== 'write' ||
        expertTaskVersion(state) !== expectedVersion ||
        state.phase === 'refreshing' ||
        state.cancellation?.receipt?.outcome === 'active' ||
        isTerminalExpertTask(expertTaskState(state, initial)) ||
        (action === 'cancel' && !canCancelExpertTask(state, initial))
      )
        return staleThread()
      let binding = result.value.binding
      const { principal, hostEpoch } = grant
      if (!binding.readerThreadId) {
        const created = await runtime.facade.createThread(
          { type: 'internal', hostEpoch, principal },
          { agentDefinitionId: reader.agent },
        )
        if (!created.ok) return created
        if (!current()) return staleThread()
        const linked = await reader.link(
          grant,
          binding,
          created.value.thread.threadId,
          options.signal ?? AbortSignal.timeout(3000),
          action,
        )
        if (!linked) return staleThread()
        binding = linked
      }
      if (
        !binding.readerThreadId ||
        !current() ||
        !reader.canManage(grant, binding, action)
      )
        return staleThread()
      const threadId = binding.readerThreadId
      const clientRequestId = readerRequestId(binding, expectedVersion, action)
      const started = await reader.admit(
        { binding, action, authorization: grant.authorization },
        () =>
          runtime.owner.toolTasks.start({
            principal,
            threadId,
            clientRequestId,
            tool: permission.tool,
            arguments: { taskId },
          }),
      )
      if (!started.ok) return started
      return {
        ok: true,
        value: { ...params, version: started.value.acceptedSeq },
      }
    } finally {
      admitting.delete(key)
    }
  }

  return {
    async watermark(caller, params, options) {
      const result = await inspect(
        caller,
        { method: 'expert/task/read', params },
        options,
      )
      if (!result.ok) return
      const { binding, state } = result.value
      const receipt = state.cancellation?.receipt
      return {
        reader: binding.readerThreadId,
        version: expertTaskVersion(state),
        phase: state.phase,
        outcome: receipt?.outcome,
        status: receipt?.status,
        approval: receipt?.pending
          ? 'pending'
          : (receipt?.decision?.decision ?? receipt?.closed?.status),
      }
    },
    async readTask(caller, params, options) {
      const result = await inspect(
        caller,
        { method: 'expert/task/read', params },
        options,
      )
      if (!result.ok) return result
      const { state, current } = result.value
      const pending = state.cancellation?.receipt?.pending
      return {
        ok: true,
        value: {
          data: state,
          canDeliver: () =>
            current() && (!pending || now() < pending.expiresAt),
        },
      }
    },
    ...(reader.readTool && {
      refreshTask: (caller, params, options) =>
        start(
          caller,
          { method: 'expert/task/refresh', params },
          options,
          'read',
        ),
    }),
    ...(reader.cancelTool && {
      cancelTask: (caller, params, options) =>
        start(
          caller,
          { method: 'expert/task/cancel', params },
          options,
          'cancel',
        ),
      async respondCancel(caller, params, options) {
        const result = await inspect(
          caller,
          { method: 'expert/task/cancel/approval/respond', params },
          options,
        )
        if (!result.ok) return result
        const { grant, scope, readScope, target, allowed, current } =
          result.value
        if (
          grant.access !== 'write' ||
          !allowed.cancel ||
          !sameThreadGrant(allowed.cancel.grant, grant)
        )
          return staleThread()
        const { approval, version } = params
        return respond(
          {
            type: 'internal',
            hostEpoch: grant.hostEpoch,
            principal: grant.principal,
          },
          approval,
          async (tx, stored, invocation) => {
            if (
              !matchesApprovalTarget(stored.request, approval) ||
              invocation?.invocationId !== approval.invocationId
            )
              return null
            // 事务中重新核对原发送、私有绑定和本次管理执行，拒绝过期或串用的审批。
            const checked = await readBound(
              tx,
              await tx.threads.read(target.threadId),
              scope,
              readScope,
              target,
            )
            if (!checked.ok) return null
            const receipt = checked.value.state.cancellation?.receipt
            if (!receipt || receipt.version !== version) return null
            if (stored.decision)
              return receipt.decision &&
                matchesApprovalTarget(receipt.decision, approval)
                ? current
                : null
            const pending = receipt.pending
            if (
              !pending ||
              !matchesApprovalTarget(pending, approval) ||
              invocation.status !== 'prepared'
            )
              return null
            return () => current() && now() < pending.expiresAt
          },
        )
      },
    }),
  }
}
