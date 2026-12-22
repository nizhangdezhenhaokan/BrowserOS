import type { AdmissionDismissPrompt } from '@browseros/harness-client-ui/workspace-progress'
import {
  dismissPendingHarnessWorkspaceAdmission,
  findPendingWorkspaceAdmission,
  matchesPendingWorkspaceAdmission,
  type PendingHarnessWorkspaceAdmission,
  watchPendingHarnessWorkspaceAdmissions,
} from './harness-workspace-pending-admission'
import type { HarnessWorkspaceReceiptBinding } from './harness-workspace-receipt'
import type {
  createHarnessWorkspaceTaskClient,
  prepareHarnessWorkspaceRead,
} from './harness-workspace-task'

type Entry = PendingHarnessWorkspaceAdmission
type Target = Entry | PreparedWorkspaceTask
type Client = ReturnType<typeof createHarnessWorkspaceTaskClient>

export type PreparedWorkspaceTask = {
  readonly request: ReturnType<typeof prepareHarnessWorkspaceRead>
  readonly binding: HarnessWorkspaceReceiptBinding
  readonly recovered?: Entry
}

export type WorkspaceAdmissions = {
  readonly entries: readonly Entry[]
  readonly removing: boolean
  readonly confirmation?: AdmissionDismissPrompt | undefined
  readonly problem?: string | undefined
  readonly retry?: (() => void) | undefined
}

function registration(target: Target) {
  // 工作区序号 0 是旧版持久记录，仅本页的请求没有 recovered。
  return 'admissionOrder' in target ? target : target.recovered
}

function bindingOf(target: Target) {
  return 'binding' in target ? target.binding : target
}

export function releasesWorkspaceRequest(
  prepared: PreparedWorkspaceTask | undefined,
  target: Target,
) {
  if (!prepared) return false
  const entry = registration(target)
  return entry && prepared.recovered
    ? matchesPendingWorkspaceAdmission(prepared.recovered, entry)
    : prepared === target
}

/** 设置卡片和页脚分别持有自己的监听、确认和在途核对，沿用各自的签名连接。 */
export function watchWorkspaceAdmissions(
  client: Client,
  publish: (view: WorkspaceAdmissions) => void,
  released: (target: Target) => void,
) {
  const lifetime = new AbortController()
  let entries: readonly Entry[] = []
  let prompt: AdmissionDismissPrompt | undefined
  let removal: AbortController | undefined
  let unavailable = false
  let problem = ''
  let tracked: Entry | undefined
  let checking: { entry: Entry; stop: AbortController } | undefined

  function render() {
    if (lifetime.signal.aborted) return
    publish({
      entries,
      removing: !!removal,
      confirmation: prompt,
      problem: unavailable ? '暂时无法读取待核对记录。' : problem,
      retry: unavailable ? watch.refresh : undefined,
    })
  }

  const watch = watchPendingHarnessWorkspaceAdmissions((items) => {
    unavailable = items === undefined
    prompt = undefined
    if (items) {
      problem = ''
      entries = items
      const missing = (entry: Entry) =>
        !items.some((item) => matchesPendingWorkspaceAdmission(item, entry))
      if (checking && missing(checking.entry)) checking.stop.abort()
      if (tracked && missing(tracked)) {
        const previous = tracked
        tracked = undefined
        released(previous)
      }
    }
    render()
  })

  async function dismiss(target: Target) {
    const controller = new AbortController()
    removal = controller
    prompt = undefined
    render()
    const entry = registration(target)
    const result = entry
      ? await dismissPendingHarnessWorkspaceAdmission(entry, controller.signal)
      : true
    if (lifetime.signal.aborted) return
    removal = undefined
    if (result === undefined) {
      if (!controller.signal.aborted) problem = '无法移除待核对记录，请重试。'
    } else {
      // 即使 storage.watch 不可用，也要解除当前原请求，不动其他路径草稿。
      if (entry)
        entries = entries.filter(
          (item) => !matchesPendingWorkspaceAdmission(item, entry),
        )
      released(target)
      if (entry) void watch.refresh()
    }
    render()
  }

  function cancel() {
    // 授权或页面变化仅撤回尚未写入的移除。已完成的写入依照会话结果更新。
    removal?.abort()
    if (!prompt) return
    prompt = undefined
    render()
  }

  function requestDismiss(target: Target) {
    if (lifetime.signal.aborted || removal || prompt || checking) return
    const entry = registration(target)
    const listed = 'admissionOrder' in target
    if (listed && !entries.includes(target)) return
    const binding = bindingOf(target)
    const connected = client.matchesReceiptBinding(binding)
    if (!connected && (listed || client.receiptBinding)) return
    const connection = client.connectionSignal
    problem = ''
    // 沿用 PopupSelectController 的原选项绑定。旧按钮不能确认重新打开的同一行。
    function show(acknowledged: boolean) {
      const active = () =>
        prompt === selected &&
        !lifetime.signal.aborted &&
        client.connectionSignal === connection &&
        (!connected || client.matchesReceiptBinding(binding))
      const selected: AdmissionDismissPrompt = {
        key: listed ? String(target.admissionOrder) : 'current',
        title: !entry
          ? '移除仅本页可核对的工作区读取记录？'
          : entry.admissionOrder === 0
            ? '移除这条工作区读取记录？'
            : `移除工作区读取 #${entry.admissionOrder} 的待核对记录？`,
        detail: connected ? target.request.path : undefined,
        acknowledged,
        acknowledge(value) {
          if (active()) show(value)
        },
        cancel() {
          if (active()) cancel()
        },
        confirm() {
          if (acknowledged && active()) void dismiss(target)
        },
      }
      prompt = selected
      render()
    }
    show(false)
  }

  async function check(target: Target, signal: AbortSignal) {
    if (lifetime.signal.aborted || removal || prompt || checking) return
    problem = ''
    const entry = registration(target)
    const stop = new AbortController()
    if (entry) checking = { entry, stop }
    try {
      const restored = entry
        ? await client.restorePendingAdmission(entry, signal, stop.signal)
        : await client.readAdmission(
            target.request,
            signal,
            bindingOf(target),
            null,
          )
      if (restored && 'saved' in restored) return restored
      if (entry) {
        // 迟到的查空不能重新冻结已被另一页释放的表单，包括没有收到变更通知的页面。
        const current = await findPendingWorkspaceAdmission(
          entry,
          entry.request,
          entry.admissionOrder,
        )
        signal.throwIfAborted()
        if (!current || stop.signal.aborted) {
          released(entry)
          void watch.refresh()
          return undefined
        }
      }
      return restored
    } catch (error) {
      if (!stop.signal.aborted) throw error
      return undefined
    } finally {
      if (checking?.stop === stop) checking = undefined
    }
  }

  return {
    track(entry: Entry | undefined) {
      tracked = entry
      // 原页可能错过自身登记通知。主动重读也能使早于本次登记的旧快照失效。
      if (
        entry &&
        !entries.some((item) => matchesPendingWorkspaceAdmission(item, entry))
      )
        void watch.refresh()
    },
    requestDismiss,
    cancel,
    check,
    close() {
      lifetime.abort()
      removal?.abort()
      checking?.stop.abort()
      watch.unwatch()
    },
  }
}
