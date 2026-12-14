import type { HostLifecycle } from '@browseros/harness-boot/lifecycle/host-runtime'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import type {
  RuntimeFacade,
  RuntimeFailure,
  RuntimeReadOptions,
} from '@browseros/harness-core-api/runtime-facade'
import type { ThreadSubscribeParams } from '@browseros/harness-protocol/app/event-stream'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import type { WorkspaceReadStartParams } from '@browseros/harness-protocol/app/workspace-read'
import { NativeWorkspaceGrantReceiptSchema } from '@browseros/harness-protocol/native/workspace-grant'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { NativeWorkspace } from './native-workspace'

export const NATIVE_WORKSPACE_AGENT = 'native-workspace-read'

/** 专用工具线程使用已提交的原 Profile 绑定。 */
export function isNativeWorkspaceThread(thread: ThreadSnapshot['thread']) {
  return (
    thread.agentDefinitionId === NATIVE_WORKSPACE_AGENT &&
    thread.driver === 'tool-task' &&
    thread.origin.type === 'root'
  )
}

type Facade = Pick<
  RuntimeFacade,
  | 'createThread'
  | 'readThread'
  | 'readTurn'
  | 'interruptTurn'
  | 'openThreadEvents'
>

export function nativeWorkspaceFailure(
  code: Exclude<RuntimeFailure['data']['code'], 'CURSOR_EXPIRED'>,
  message: string,
): { readonly ok: false; readonly error: RuntimeFailure } {
  return { ok: false, error: { message, data: { code, retryable: false } } }
}

/** 可信入口只借用就绪的原 Host，不允许调用方指定主体或工具版本。 */
export function createNativeWorkspaceTask(
  caller: Extract<CallerContext, { type: 'internal' }>,
  tool: ToolRegistrationReference,
  getFacade: () => Facade | null,
  getToolTasks: () => HostLifecycle['toolTasks'],
  getWorkspaceResult: () => HostLifecycle['readWorkspaceResult'],
  getWorkspaceAdmission: () => HostLifecycle['readWorkspaceAdmission'],
  readCurrentGrant: NativeWorkspace['readCurrent'],
) {
  const unavailable = () =>
    nativeWorkspaceFailure(
      HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
      '工作区工具任务 Host 未就绪',
    )

  async function withWorkspaceThread<R>(
    threadId: string,
    use: (facade: Facade) => Promise<R>,
    options?: RuntimeReadOptions,
  ) {
    const facade = getFacade()
    if (!facade) return unavailable()
    const thread = await facade.readThread(caller, { threadId }, options)
    if (!thread.ok) return thread
    if (!isNativeWorkspaceThread(thread.value.thread))
      return nativeWorkspaceFailure(
        HARNESS_ERROR_CODES.PERMISSION_DENIED,
        '线程不属于工作区工具任务',
      )
    return use(facade)
  }

  return Object.freeze({
    readCurrentGrant() {
      // 签名连接借用同一个已就绪的 Host 授予，查询不进入 Core。
      const value = getFacade() && readCurrentGrant()
      return value ? ({ ok: true, value } as const) : unavailable()
    },
    createThread() {
      return (
        getFacade()?.createThread(caller, {
          agentDefinitionId: NATIVE_WORKSPACE_AGENT,
        }) ?? Promise.resolve(unavailable())
      )
    },
    openThreadEvents(
      { threadId, afterSeq }: Readonly<ThreadSubscribeParams>,
      options?: RuntimeReadOptions,
    ) {
      return withWorkspaceThread(
        threadId,
        (facade) =>
          facade.openThreadEvents(caller, { threadId, afterSeq }, options),
        options,
      )
    },
    start({
      threadId,
      clientRequestId,
      workspaceId,
      path,
    }: WorkspaceReadStartParams) {
      const tasks = getToolTasks()
      if (!tasks || !getFacade()) return Promise.resolve(unavailable())
      if (
        !NativeWorkspaceGrantReceiptSchema.shape.workspaceId.safeParse(
          workspaceId,
        ).success
      )
        return Promise.resolve(
          nativeWorkspaceFailure(
            HARNESS_ERROR_CODES.STALE_RESOURCE,
            '工作区引用无效',
          ),
        )
      // 当前授予由接纳计划复核，已提交的重试先走 Core 原接纳查询。
      return tasks.start({
        principal: caller.principal,
        threadId,
        clientRequestId,
        tool,
        arguments: { path },
        workspace: { namespace: 'workspace', resourceId: workspaceId },
      })
    },
    readAdmission(
      params: WorkspaceReadStartParams,
      options: { readonly signal: AbortSignal },
    ) {
      // 只查询原接纳；当前授予即使已撤回也能核对已提交凭据。
      return (
        getWorkspaceAdmission()?.(caller, params, options) ??
        Promise.resolve(unavailable())
      )
    },
    readTurn(
      { threadId, turnId }: TurnReadParams,
      options?: RuntimeReadOptions,
    ) {
      // 断线只释放读取等待，已接纳的任务仍由 Boot 持有。
      return withWorkspaceThread(
        threadId,
        (facade) => facade.readTurn(caller, { threadId, turnId }, options),
        options,
      )
    },
    readResult(
      target: TurnReadParams,
      options: { readonly signal: AbortSignal },
    ) {
      // Boot 核对同一读视图中的原 Turn 和原工具结果。
      return (
        getWorkspaceResult()?.(caller, target, options) ??
        Promise.resolve(unavailable())
      )
    },
    interruptTurn({ threadId, turnId }: TurnReadParams) {
      return withWorkspaceThread(threadId, (facade) =>
        facade.interruptTurn(caller, { threadId, turnId }),
      )
    },
  })
}

export type NativeWorkspaceTask = ReturnType<typeof createNativeWorkspaceTask>
export type NativeWorkspaceTaskFactory = (
  getFacade: () => Facade | null,
  getToolTasks: () => HostLifecycle['toolTasks'],
  getWorkspaceResult: () => HostLifecycle['readWorkspaceResult'],
  getWorkspaceAdmission: () => HostLifecycle['readWorkspaceAdmission'],
) => NativeWorkspaceTask
