import {
  type ApprovalDecision,
  ApprovalRespondParamsSchema,
  type ApprovalTarget,
  type PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import {
  type BrowserTurnStartParams,
  BrowserTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import { NativeBrowserGrantReceiptSchema } from '@browseros/harness-protocol/native/browser-gateway'
import { createBrowserOSHarnessClient } from './harness-connection'

const BrowserSnapshotGrantSchema = NativeBrowserGrantReceiptSchema.omit({
  hostEpoch: true,
})

/** 在显式选中 Tab 的用户手势中同步调用 Chromium。 */
export function grantHarnessBrowserSnapshot(tabId: number) {
  return new Promise<ReturnType<typeof BrowserSnapshotGrantSchema.parse>>(
    (resolve, reject) => {
      const api = globalThis.chrome?.browserOS
      if (typeof api?.grantHarnessBrowserSnapshot !== 'function') {
        reject(new Error('Chromium Browser 快照授予不可用'))
        return
      }
      api.grantHarnessBrowserSnapshot(tabId, (value) => {
        const runtime = (
          chrome as typeof chrome & { runtime?: { lastError?: unknown } }
        ).runtime
        const grant = BrowserSnapshotGrantSchema.safeParse(value)
        if (runtime?.lastError || !grant.success)
          reject(new Error('无法取得原 Tab 快照授予'))
        else resolve(grant.data)
      })
    },
  )
}

/** 请求键与原文一起冻结，由调用方保留至接纳确认。 */
export function prepareHarnessBrowserTurn(
  params: Omit<BrowserTurnStartParams, 'clientRequestId'>,
) {
  const original = BrowserTurnStartParamsSchema.parse({
    ...params,
    clientRequestId: crypto.randomUUID(),
  })
  return Object.freeze({
    ...original,
    input: Object.freeze(original.input.map((item) => Object.freeze(item))),
  })
}

/** 从已显示的审批冻结原目标与用户选定的决定。 */
export function prepareHarnessBrowserApproval(
  { approvalId, threadId, turnId, invocationId }: PendingApproval,
  decision: ApprovalDecision,
) {
  return Object.freeze(
    ApprovalRespondParamsSchema.parse({
      approvalId,
      threadId,
      turnId,
      invocationId,
      decision,
    }),
  )
}

/** 连接只等待本次回复，已进入 Host 的接纳由原 owner 结算。 */
export function createHarnessBrowserTurnClient() {
  const client = createBrowserOSHarnessClient()
  return {
    connect: client.connect,
    close: client.close,
    createThread(signal = AbortSignal.timeout(10_000)) {
      return client.request('browser/turn/thread/create', undefined, { signal })
    },
    start(
      request: ReturnType<typeof prepareHarnessBrowserTurn>,
      signal = AbortSignal.timeout(10_000),
    ) {
      return client.request(
        'browser/turn/start',
        BrowserTurnStartParamsSchema.parse(request),
        { signal },
      )
    },
    readApproval(params: TurnReadParams, signal = AbortSignal.timeout(10_000)) {
      return client.request('browser/turn/approval/read', params, { signal })
    },
    /** 正文读取只携带已接纳的原根 Turn 身份。 */
    readResult(params: TurnReadParams, signal = AbortSignal.timeout(10_000)) {
      return client.request('browser/turn/result/read', params, { signal })
    },
    respondApproval(
      request: ReturnType<typeof prepareHarnessBrowserApproval>,
      signal = AbortSignal.timeout(10_000),
    ) {
      return client.request('approval/respond', request, { signal })
    },
    /** 从原答复中挑选四个身份字段，查询参数不携带决定。 */
    readApprovalReceipt(
      { approvalId, threadId, turnId, invocationId }: ApprovalTarget,
      signal = AbortSignal.timeout(10_000),
    ) {
      return client.request(
        'browser/turn/approval/receipt/read',
        { approvalId, threadId, turnId, invocationId },
        { signal },
      )
    },
  }
}
