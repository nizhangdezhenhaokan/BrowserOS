import { JsonRpcResponseError } from '@browseros/harness-client/client'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import type { BrowserExtraction } from './harness-browser-extraction'
import {
  browserTaskText,
  confirmBrowserAdmission,
  discardBrowserAdmission,
  type PendingBrowserAdmission,
  registerBrowserAdmission,
} from './harness-browser-pending-admission'
import type { RecentHarnessBrowserReceipt } from './harness-browser-receipt'
import {
  type BrowserTurnClient,
  createHarnessBrowserTurnClient,
  grantHarnessBrowserSnapshot,
  prepareHarnessBrowserTurn,
} from './harness-browser-turn'
import { captureHarnessReceiptBinding } from './harness-session-receipt'

export type BrowserTabChoice = Readonly<{
  id: number
  title: string
  url: string
}>
type OriginalRequest = ReturnType<typeof prepareHarnessBrowserTurn>
export type BrowserSubmission =
  | { status: 'submitting' }
  | (RecentHarnessBrowserReceipt & {
      status: 'accepted'
      tab?: BrowserTabChoice
      publication: ReturnType<typeof confirmBrowserAdmission>
    })
  | {
      status: 'unconfirmed'
      tab: BrowserTabChoice
      request: OriginalRequest
      pending: PendingBrowserAdmission
    }
  | { status: 'rejected'; message: string }

export function browserSubmissionNotice(
  result: Extract<BrowserSubmission, { status: 'unconfirmed' }>,
) {
  const local = result.pending.admissionOrder ? '' : '仅本页可核对。'
  return `「${result.tab.title}」接纳未确认。${local}不会自动重发。`
}

/** 只有原 Host 明确拒绝时，才将已发送请求标记为未接纳。 */
function rejectionMessage(error: unknown) {
  if (!(error instanceof JsonRpcResponseError)) return
  const parsed = HarnessErrorDataSchema.safeParse(error.data)
  if (!parsed.success) return
  switch (parsed.data.code) {
    case HARNESS_ERROR_CODES.STALE_RESOURCE:
      return '所选标签页的授予已失效。请重新选择标签页。'
    case HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED:
      return '当前 Harness 未启用网页摘要提交。'
    case HARNESS_ERROR_CODES.PERMISSION_DENIED:
      return '当前连接无法接纳这次网页摘要。'
    case HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT:
      return '原请求与已接纳记录冲突。'
  }
}

/** 必须从点击处理器同步进入。选择器和聊天输入都不能改变本次授予的目标或原文。 */
export async function submitHarnessBrowserSummary(
  selectedTab: () => BrowserTabChoice | undefined,
  lifetime: AbortSignal,
  extraction?: BrowserExtraction,
): Promise<Exclude<BrowserSubmission, { status: 'submitting' }>> {
  const tab = selectedTab()
  if (!tab || lifetime.aborted || extraction?.current.aborted)
    return { status: 'rejected', message: '请重新选择网页标签页。' }
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(25_000)])
  let client: BrowserTurnClient | undefined
  let original: OriginalRequest | undefined
  let pending: PendingBrowserAdmission | undefined
  let sent = false
  const stopWaiting = () => client?.close()
  function checkGrant(expiresAt: number) {
    signal.throwIfAborted()
    extraction?.current.throwIfAborted()
    if (selectedTab() !== tab || Date.now() >= expiresAt)
      throw new Error('Tab grant expired')
  }
  try {
    // 此前不能等待查询、锁或握手，Chromium 在此处消费用户手势。
    const grant = await grantHarnessBrowserSnapshot(tab.id, signal)
    checkGrant(grant.expiresAt)
    if (!extraction) {
      client = createHarnessBrowserTurnClient()
      signal.addEventListener('abort', stopWaiting, { once: true })
    }
    const actions = extraction ? await extraction.prepare(signal) : client
    const binding =
      extraction?.binding ??
      (client && captureHarnessReceiptBinding(await client.connect()))
    if (!actions || !binding) throw new Error('签名连接失效')
    checkGrant(grant.expiresAt)
    const { thread } = await actions.createThread(signal)
    checkGrant(grant.expiresAt)
    original = prepareHarnessBrowserTurn({
      threadId: thread.threadId,
      grantId: grant.grantId,
      input: [{ type: 'text', text: browserTaskText(extraction?.selection) }],
      ...(extraction && { extraction: extraction.selection }),
    })
    // 先登记再发送，覆盖请求送达后页面立即卸载的窗口。异步登记期间选页可能已变。
    pending = await registerBrowserAdmission(binding, original, signal)
    checkGrant(grant.expiresAt)
    sent = true
    const receipt = await actions.start(original, signal)
    signal.throwIfAborted()
    if (receipt.threadId !== original.threadId)
      throw new Error('Unexpected Browser Turn receipt')
    return {
      status: 'accepted',
      tab,
      receipt,
      ...binding,
      ...(extraction && { purpose: extraction.selection.purpose }),
      publication: confirmBrowserAdmission(pending, receipt),
    }
  } catch (error) {
    const message = rejectionMessage(error)
    if (sent && original && pending && !message)
      return { status: 'unconfirmed', tab, request: original, pending }
    if (pending) await discardBrowserAdmission(pending)
    return {
      status: 'rejected',
      message: extraction
        ? '原提纲请求未接纳。请核对插件与页面授权。'
        : (message ?? '提交前未成功。请确认所选标签页和 Harness 连接。'),
    }
  } finally {
    signal.removeEventListener('abort', stopWaiting)
    if (!signal.aborted) client?.close()
  }
}
