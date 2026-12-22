import type { BrowserAdmissionChecks } from '@browseros/harness-client-ui/browser-progress'
import {
  browserTaskText,
  confirmBrowserAdmission,
  dismissPendingBrowserAdmission,
  matchesBrowserAdmission,
  type PendingBrowserAdmission,
  readPendingBrowserAdmissions,
  watchPendingBrowserAdmissions,
} from './harness-browser-pending-admission'
import {
  readHarnessBrowserTurnStatus,
  withHarnessBrowserConnection,
  withOriginalBrowserConnection,
} from './harness-browser-turn'
import { matchesHarnessReceiptBinding } from './harness-session-receipt'

/** 唯一业务入口是用户选中的原登记。查空不代表失败，绝不进入 start。 */
export async function checkBrowserAdmission(
  selected: PendingBrowserAdmission,
  lifetime: AbortSignal,
  removed?: AbortSignal,
) {
  const readSignal = removed ? AbortSignal.any([lifetime, removed]) : lifetime
  const { request, admissionOrder, hostEpoch, profileId, subjectId } = selected
  const binding = { hostEpoch, profileId, subjectId }
  if (admissionOrder) {
    const entries = await readPendingBrowserAdmissions()
    readSignal.throwIfAborted()
    if (!entries) throw new Error('无法读取待核对记录')
    if (!entries.some((item) => matchesBrowserAdmission(item, selected)))
      return { status: 'changed' } as const
  }
  const verified = await withOriginalBrowserConnection(
    binding,
    readSignal,
    async (client, signal) => {
      const { receipt } = await client.readAdmission(
        {
          ...request,
          input: [{ type: 'text', text: browserTaskText(request.extraction) }],
        },
        signal,
      )
      signal.throwIfAborted()
      if (receipt === null) return null
      if (receipt.threadId !== request.threadId)
        throw new Error('接纳回执与原 Thread 不匹配')
      const saved = {
        ...binding,
        receipt,
        ...(request.extraction && { purpose: request.extraction.purpose }),
      }
      const result = await readHarnessBrowserTurnStatus(client, saved, signal)
      const { turn } = result.snapshot
      if (
        turn.clientRequestId !== request.clientRequestId ||
        turn.driver !== 'native-loop'
      )
        throw new Error('接纳快照与原网页摘要请求不匹配')
      return { ...saved, ...result }
    },
  )
  if (!verified) return { status: 'missing' } as const
  lifetime.throwIfAborted()
  const publication = confirmBrowserAdmission(
    selected,
    verified.receipt,
    lifetime,
  )
  const published = await publication
  lifetime.throwIfAborted()
  if (published === 'changed' || (!published && removed?.aborted))
    return { status: 'changed' } as const
  return { status: 'accepted', ...verified, publication } as const
}

export type RecoveredBrowserTurn = Extract<
  Awaited<ReturnType<typeof checkBrowserAdmission>>,
  { status: 'accepted' }
>

/** 只在可见面板发现候选。跨页变更重建列表，旧连接和旧按钮不能操作新一代。 */
export function watchBrowserAdmissionChecks(
  local: PendingBrowserAdmission | undefined,
  publish: (state: BrowserAdmissionChecks) => void,
  accept: (turn: RecoveredBrowserTurn) => void,
  cleared: () => void,
) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let discovering: AbortController | undefined
  let entries: readonly PendingBrowserAdmission[] = local ? [local] : []
  let busy = false
  let notice = ''
  let changed = false
  let checking:
    | { entry: PendingBrowserAdmission; stop: AbortController }
    | undefined
  let confirming:
    | { entry: PendingBrowserAdmission; acknowledged: boolean }
    | undefined

  function render() {
    if (signal.aborted) return
    const current = entries
    const selection = confirming
    const active = () =>
      !signal.aborted &&
      !busy &&
      entries === current &&
      confirming === selection
    publish({
      busy,
      notice,
      // 提取 PopupSelectController 的原选项绑定。取消后再打开同一行也要重新确认。
      confirmation: selection && {
        key: String(selection.entry.admissionOrder),
        ...(selection.entry.request.extraction && {
          purpose: selection.entry.request.extraction.purpose,
        }),
        acknowledged: selection.acknowledged,
        acknowledge(value) {
          if (!active()) return
          confirming = { ...selection, acknowledged: value }
          render()
        },
        cancel() {
          if (!active()) return
          confirming = undefined
          render()
        },
        confirm() {
          if (!active() || !selection.acknowledged) return
          confirming = undefined
          void dismiss(selection.entry)
        },
      },
      actions: current.map((entry) => ({
        key: String(entry.admissionOrder),
        ...(entry.request.extraction && {
          purpose: entry.request.extraction.purpose,
        }),
        label: entry.request.extraction
          ? `核对页面提纲 #${entry.admissionOrder}`
          : current.length === 1
            ? '核对原回执'
            : `核对网页摘要 #${entry.admissionOrder}`,
        check() {
          if (active() && !selection) void check(entry)
        },
        requestDismiss() {
          if (!active() || selection) return
          confirming = { entry, acknowledged: false }
          render()
        },
      })),
    })
  }

  function finish() {
    if (signal.aborted) return
    busy = false
    if (changed) {
      changed = false
      if (!local) entries = []
      void watch.refresh()
    }
    render()
  }

  async function dismiss(entry: PendingBrowserAdmission) {
    busy = true
    notice = '正在移除待核对记录…'
    render()
    const removed = await dismissPendingBrowserAdmission(entry, signal)
    if (signal.aborted) return
    if (removed === undefined) {
      notice = '无法移除待核对记录，请重试。'
    } else {
      // 其他页已移除或结清时，同样放下原页等待，不将它推断为拒绝或取消。
      if (local) dispose()
      if (local || removed) cleared()
      changed = true
    }
    finish()
  }

  async function check(entry: PendingBrowserAdmission) {
    busy = true
    const stop = new AbortController()
    checking = { entry, stop }
    notice = '正在核对原接纳回执…'
    render()
    try {
      const result = await checkBrowserAdmission(entry, signal, stop.signal)
      if (signal.aborted) return
      if (result.status === 'accepted') {
        dispose()
        accept(result)
        return
      }
      notice =
        result.status === 'missing'
          ? '当前未查到原接纳回执。可再次核对，不会自动重发。'
          : '原记录已变更，请查看最近任务。'
      changed ||= result.status === 'changed'
    } catch {
      notice = stop.signal.aborted ? '' : '暂时无法核对原接纳回执，请重试。'
    } finally {
      checking = undefined
      finish()
    }
  }

  function retry(controller: AbortController, notice: string, label: string) {
    if (controller.signal.aborted) return
    publish({
      busy: false,
      notice,
      actions: [
        {
          key: 'retry',
          label,
          check() {
            if (controller.signal.aborted) return
            controller.abort()
            void watch.refresh()
          },
        },
      ],
    })
  }

  function discover(items: readonly PendingBrowserAdmission[] | undefined) {
    const gone = (entry: PendingBrowserAdmission) =>
      entry.admissionOrder !== 0 &&
      items &&
      !items.some((item) => matchesBrowserAdmission(item, entry))
    if (busy) {
      changed = true
      // 仅停止读连接。自身发布回执也会触发移除通知，写入结果由锁内校验决定。
      if (checking && gone(checking.entry)) checking.stop.abort()
      return
    }
    if (local) {
      if (gone(local)) {
        dispose()
        cleared()
      }
      return
    }
    confirming = undefined
    discovering?.abort()
    entries = []
    if (items?.length === 0) {
      notice = ''
      return render()
    }
    const controller = new AbortController()
    discovering = controller
    if (!items) return retry(controller, '暂时无法读取待核对记录。', '重新读取')
    // 挂载只握手过滤候选，业务查询必须等待用户点击。
    notice = '正在确认待核对记录的来源…'
    render()
    void withHarnessBrowserConnection(
      controller.signal,
      async (_client, _signal, connection) =>
        items.filter((entry) =>
          matchesHarnessReceiptBinding(entry, connection),
        ),
    )
      .then((matches) => {
        if (controller.signal.aborted) return
        entries = matches
        notice = matches.some((item) => item.request.extraction)
          ? '有网页任务接纳未确认，不会自动重发。'
          : matches.length
            ? '有网页摘要接纳未确认，不会自动重发。'
            : ''
        render()
      })
      .catch(() =>
        retry(controller, '暂时无法确认待核对记录的来源。', '重新连接'),
      )
  }
  const watch = watchPendingBrowserAdmissions(discover)
  render()
  function dispose() {
    if (signal.aborted) return
    lifetime.abort()
    discovering?.abort()
    watch.unwatch()
  }
  return dispose
}
