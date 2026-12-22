import type { HostLifecycle } from '@browseros/harness-boot/lifecycle/host-runtime'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeFacade,
  RuntimeReadOptions,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  ApprovalRespondParams,
  ApprovalTarget,
} from '@browseros/harness-protocol/app/approval'
import type {
  BrowserTurnAdmissionParams,
  BrowserTurnDelegationReadParams,
  BrowserTurnDelegationWatchParams,
  BrowserTurnDelegationWatchResult,
  BrowserTurnInterruptParams,
  BrowserTurnStartParams,
} from '@browseros/harness-protocol/app/browser-turn'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import { NativeBrowserGrantSchema } from '@browseros/harness-protocol/native/browser-gateway'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

type Start = NonNullable<HostLifecycle['startBrowserTurn']>
type ReadTab = Parameters<Start>[2]['readTab']
type BrowserTurnHost = Pick<
  HostLifecycle,
  | 'startBrowserTurn'
  | 'readBrowserTurnAdmission'
  | 'interruptBrowserTurn'
  | 'readBrowserTurnApproval'
  | 'respondBrowserTurnApproval'
  | 'readBrowserTurnApprovalReceipt'
  | 'readBrowserTurnDelegation'
  | 'watchBrowserTurnDelegation'
  | 'readBrowserTurnResult'
  | 'readBrowserTurnOutline'
>

/** 原主体和浏览器路由由本代 Host 固定，入口只接受文本及原授予回执。 */
export function createNativeBrowserTurn(
  caller: Extract<CallerContext, { type: 'internal' }>,
  getFacade: () => Pick<RuntimeFacade, 'createThread'> | null,
  host: BrowserTurnHost,
  readTab: ReadTab,
) {
  const unavailable = () => ({
    ok: false as const,
    error: {
      message: 'Browser Turn Host 未就绪',
      data: { code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE, retryable: false },
    },
  })
  return Object.freeze({
    async createThread() {
      const facade = getFacade()
      return facade && host.startBrowserTurn
        ? facade.createThread(caller, { agentDefinitionId: 'orchestrator' })
        : unavailable()
    },
    async start({
      threadId,
      clientRequestId,
      input,
      grantId,
      extraction,
    }: BrowserTurnStartParams) {
      const start = host.startBrowserTurn
      if (!start || !getFacade()) return unavailable()
      if (!NativeBrowserGrantSchema.shape.grantId.safeParse(grantId).success)
        return {
          ok: false as const,
          error: {
            message: '原 Browser Tab 授予引用无效',
            data: {
              code: HARNESS_ERROR_CODES.STALE_RESOURCE,
              retryable: false,
            },
          },
        }
      // Core 先查原接纳，只有首次接纳才复核活 Tab。
      return start(
        caller.principal,
        { threadId, clientRequestId, input },
        { grantId, readTab, ...(extraction && { extraction }) },
      )
    },
    async readAdmission(
      params: BrowserTurnAdmissionParams,
      options?: RuntimeReadOptions,
    ) {
      const read = host.readBrowserTurnAdmission
      return read && getFacade() ? read(caller, params, options) : unavailable()
    },
    async interrupt(params: BrowserTurnInterruptParams) {
      const interrupt = host.interruptBrowserTurn
      return interrupt && getFacade()
        ? interrupt(caller, params)
        : unavailable()
    },
    async readApproval(params: TurnReadParams, options?: RuntimeReadOptions) {
      const read = host.readBrowserTurnApproval
      return read && getFacade() ? read(caller, params, options) : unavailable()
    },
    async respondApproval(params: ApprovalRespondParams) {
      const respond = host.respondBrowserTurnApproval
      return respond && getFacade() ? respond(caller, params) : unavailable()
    },
    async readApprovalReceipt(
      params: ApprovalTarget,
      options?: RuntimeReadOptions,
    ) {
      const read = host.readBrowserTurnApprovalReceipt
      return read && getFacade() ? read(caller, params, options) : unavailable()
    },
    async readDelegation(
      params: BrowserTurnDelegationReadParams,
      options?: RuntimeReadOptions,
    ) {
      const read = host.readBrowserTurnDelegation
      return read && getFacade() ? read(caller, params, options) : unavailable()
    },
    async watchDelegation(
      params: BrowserTurnDelegationWatchParams,
      changed: (hint: BrowserTurnDelegationWatchResult) => void,
      fail: () => void,
      options: RuntimeReadOptions,
    ) {
      const watch = host.watchBrowserTurnDelegation
      if (!getFacade()) return unavailable()
      if (!watch)
        return {
          ok: false as const,
          error: {
            message: 'Browser 委派观察不可用',
            data: {
              code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
              retryable: false,
            },
          },
        }
      return watch(caller, params, changed, fail, options)
    },
    async readOutline(
      params: BrowserTurnInterruptParams,
      options?: RuntimeReadOptions,
    ) {
      const read = host.readBrowserTurnOutline
      return read && getFacade() ? read(caller, params, options) : unavailable()
    },
    async readResult(params: TurnReadParams, options?: RuntimeReadOptions) {
      const read = host.readBrowserTurnResult
      return read && getFacade() ? read(caller, params, options) : unavailable()
    },
  })
}

export type NativeBrowserTurn = ReturnType<typeof createNativeBrowserTurn>
