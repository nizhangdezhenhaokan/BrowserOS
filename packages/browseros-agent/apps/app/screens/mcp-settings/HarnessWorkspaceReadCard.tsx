import {
  AdmissionDismissConfirmation,
  acceptsWorkspaceTaskSnapshot,
  useAdmissionDismissFocus,
  type WorkspaceTaskSnapshot,
  workspaceTurnStatusLabels,
} from '@browseros/harness-client-ui/workspace-progress'
import {
  isTerminalTurnStatus,
  type TurnStartResult,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import type { WorkspaceReadResult } from '@browseros/harness-protocol/app/workspace-read'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  releasesWorkspaceRequest,
  type WorkspaceAdmissions,
  watchWorkspaceAdmissions,
} from '@/lib/browseros/harness-workspace-admission'
import type { PendingHarnessWorkspaceAdmission } from '@/lib/browseros/harness-workspace-pending-admission'
import {
  isWorkspaceInterruptSettled,
  type PendingHarnessWorkspaceInterrupt,
  setPendingHarnessWorkspaceInterruptHidden,
  watchPendingHarnessWorkspaceInterrupts,
} from '@/lib/browseros/harness-workspace-pending-interrupt'
import {
  type HarnessWorkspaceReceiptBinding,
  type RecentHarnessWorkspaceReceipt,
  readRecentHarnessWorkspaceReceipt,
} from '@/lib/browseros/harness-workspace-receipt'
import {
  grantMessages,
  openWorkspaceReadSession,
  type PreparedWorkspaceTask,
  type WorkspaceGrantState,
} from '@/lib/browseros/harness-workspace-submit'
import {
  type createHarnessWorkspaceTaskClient,
  hasHarnessWorkspacePicker,
  isDefinitivelyRejectedWorkspaceInterrupt,
  type RestoredWorkspaceTurn,
  type WorkspaceTurnObservation,
} from '@/lib/browseros/harness-workspace-task'

const pollingFailure = '无法查询原任务状态。可重连并继续查询。'

type CancelCheck = {
  readonly attemptId: string | null
  readonly checked: boolean
}

type TaskProgress = WorkspaceTaskSnapshot & {
  readonly receipt: TurnStartResult
  readonly cancelCheck?: CancelCheck | undefined
}

/** Turn 水位与取消尝试分别核对，较旧的快照只会被丢弃。 */
function applyTaskSnapshot(
  previous: TaskProgress | undefined,
  receipt: TurnStartResult,
  snapshot: WorkspaceTaskSnapshot,
  checked?: CancelCheck,
): TaskProgress | undefined {
  if (
    previous?.receipt !== receipt ||
    !acceptsWorkspaceTaskSnapshot(previous, snapshot)
  )
    return previous
  const pending = previous.cancelCheck
  const cancelCheck = isWorkspaceInterruptSettled(snapshot.status)
    ? undefined
    : checked && pending?.attemptId === checked.attemptId && !pending.checked
      ? checked
      : pending
  if (
    snapshot.throughSeq === previous.throughSeq &&
    cancelCheck === previous.cancelCheck
  )
    return previous
  return { receipt, ...snapshot, cancelCheck }
}

type PreviousWorkspaceTask = 'recent' | 'pending' | 'interrupt'
type PreviousWorkspaceSelection =
  | { kind: 'recent' }
  | { kind: 'pending'; admission: PendingHarnessWorkspaceAdmission }
  | { kind: 'interrupt'; attemptId: string }

const previousTaskErrors: Record<PreviousWorkspaceTask, string> = {
  recent: '无法查看上次读取。可重试查询。',
  pending: '无法核对上次接纳回执。可重试查询。',
  interrupt: '无法核对上次取消。可重试查询。',
}

export function HarnessWorkspaceReadCard() {
  if (!hasHarnessWorkspacePicker()) return null
  return <WorkspaceReadControls />
}

function WorkspaceReadControls() {
  const client =
    useRef<ReturnType<typeof createHarnessWorkspaceTaskClient>>(null)
  const [grant, setGrant] = useState<WorkspaceGrantState>({
    status: 'checking',
  })
  const session = useRef<ReturnType<typeof openWorkspaceReadSession>>(null)
  const [path, setPath] = useState('')
  const [prepared, setPrepared] = useState<PreparedWorkspaceTask>()
  const [task, setTask] = useState<RecentHarnessWorkspaceReceipt>()
  const [observingInterrupt, setObservingInterrupt] = useState(false)
  const receipt = task?.receipt
  const [progress, setProgress] = useState<TaskProgress>()
  const { status, cancelCheck } = progress ?? {}
  const interrupting = useRef(false)
  const [hasRecentTask, setHasRecentTask] = useState(false)
  const admissions = useRef<ReturnType<typeof watchWorkspaceAdmissions>>(null)
  const [recovery, setRecovery] = useState<WorkspaceAdmissions>({
    entries: [],
    removing: false,
  })
  const list = useAdmissionDismissFocus(recovery.confirmation?.key)
  const [pendingInterrupts, setPendingInterrupts] = useState<
    readonly PendingHarnessWorkspaceInterrupt[]
  >([])
  const refreshPendingInterrupts =
    useRef<
      ReturnType<typeof watchPendingHarnessWorkspaceInterrupts>['refresh']
    >(null)
  const [restoringTask, setRestoringTask] =
    useState<PreviousWorkspaceSelection>()
  const recentRequest = useRef<AbortController | null>(null)
  const [preview, setPreview] = useState<WorkspaceReadResult>()
  const previewRequest = useRef<AbortController | null>(null)
  const [previewPending, setPreviewPending] = useState(false)
  const [watching, setWatching] = useState(false)
  const [observation, setObservation] = useState<WorkspaceTurnObservation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hasTask = Boolean(prepared ?? receipt)
  const workspaceId = grant.status === 'active' ? grant.id : undefined
  const controlsBusy =
    busy ||
    grant.status === 'revoking' ||
    recovery.removing ||
    !!recovery.confirmation
  const canChangeInput = !controlsBusy && !hasTask
  const canSubmit =
    workspaceId !== undefined &&
    (prepared
      ? prepared.request.workspaceId === workspaceId &&
        client.current?.matchesReceiptBinding(prepared.binding) === true
      : path.trim() !== '')
  const canPreview =
    status === 'completed' &&
    workspaceId !== undefined &&
    task?.workspaceId === workspaceId &&
    client.current?.matchesReceiptBinding(task) === true
  const canInterrupt =
    status !== undefined &&
    !isWorkspaceInterruptSettled(status) &&
    cancelCheck?.checked !== false &&
    task !== undefined &&
    client.current?.matchesReceiptBinding(task) === true

  const applyTaskStatus = useCallback(
    (
      target: TurnStartResult,
      snapshot: WorkspaceTaskSnapshot,
      checked?: CancelCheck,
    ) => {
      setProgress((previous) =>
        applyTaskSnapshot(previous, target, snapshot, checked),
      )
    },
    [],
  )

  const clearPreview = useCallback(() => {
    previewRequest.current?.abort()
    previewRequest.current = null
    setPreview(undefined)
    setPreviewPending(false)
  }, [])

  const stopRecentLookup = useCallback(() => {
    const previous = recentRequest.current
    if (!previous) return
    recentRequest.current = null
    previous.abort()
    setRestoringTask(undefined)
  }, [])

  useEffect(() => {
    const current = openWorkspaceReadSession(
      (next, previous) => {
        admissions.current?.cancel()
        if (previous.id && previous.id !== next.id) setPath('')
        setGrant(next)
      },
      () => {
        stopRecentLookup()
        setWatching(false)
        setObservation(undefined)
      },
      clearPreview,
    )
    session.current = current
    client.current = current.client
    return () => {
      recentRequest.current?.abort()
      recentRequest.current = null
      previewRequest.current?.abort()
      previewRequest.current = null
      current.close()
      session.current = null
      client.current = null
    }
  }, [clearPreview, stopRecentLookup])

  useEffect(() => {
    if (hasTask) return
    const lifetime = new AbortController()
    // 只显示接续入口，点击后才按当前签名连接查原 Turn。
    void readRecentHarnessWorkspaceReceipt().then((recent) => {
      if (!lifetime.signal.aborted) setHasRecentTask(recent !== null)
    })
    return () => lifetime.abort()
  }, [hasTask])

  const releasePending = useEffectEvent(
    (target: PreparedWorkspaceTask | PendingHarnessWorkspaceAdmission) => {
      if (receipt || !releasesWorkspaceRequest(prepared, target)) return
      setPrepared(undefined)
      setPath('')
      setError('')
    },
  )

  // 原输入被锁定期间仍须接收另一页面的移除。已接纳任务只沿用原观察。
  useEffect(() => {
    if (receipt || !client.current) return
    const observer = watchWorkspaceAdmissions(
      client.current,
      setRecovery,
      releasePending,
    )
    admissions.current = observer
    function hide() {
      if (document.hidden) observer.cancel()
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', observer.cancel)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', observer.cancel)
      admissions.current = null
      observer.close()
    }
  }, [receipt])

  useEffect(() => {
    if (!receipt) admissions.current?.track(prepared?.recovered)
  }, [receipt, prepared])

  const keepWatching =
    watching && status !== undefined && !isTerminalTurnStatus(status)

  const refreshSettledInterrupt = useEffectEvent(
    async (
      saved: RecentHarnessWorkspaceReceipt,
      attemptId: string,
      lifetime: AbortSignal,
    ) => {
      const current = client.current
      const connection = current?.connectionSignal
      if (
        task !== saved ||
        status === undefined ||
        isWorkspaceInterruptSettled(status) ||
        keepWatching ||
        recentRequest.current ||
        interrupting.current ||
        !current ||
        !connection ||
        connection.aborted ||
        !current.matchesReceiptBinding(saved)
      )
        return

      const query = new AbortController()
      const signal = AbortSignal.any([lifetime, connection, query.signal])
      recentRequest.current = query
      try {
        // 共享槽只提示补查，原 Turn 的状态仍来自已签名连接的快照。
        const snapshot = await current.refreshPeerSettledInterrupt(
          saved,
          attemptId,
          signal,
        )
        if (!snapshot || signal.aborted || recentRequest.current !== query)
          return
        const { turn, throughSeq } = snapshot
        applyTaskStatus(saved.receipt, { status: turn.status, throughSeq })
        setError((previous) => (previous === pollingFailure ? '' : previous))
      } catch {
        if (!signal.aborted && recentRequest.current === query)
          setError((previous) => previous || '无法核对原任务状态。可重试查询。')
      } finally {
        if (recentRequest.current === query) recentRequest.current = null
      }
    },
  )

  useEffect(() => {
    let lastAttemptId: string | undefined
    let followUp: AbortController | undefined
    const { refresh, unwatch } = watchPendingHarnessWorkspaceInterrupts(
      (entries) => {
        setPendingInterrupts(entries)
        if (!task) return
        const pending = client.current?.observePendingInterrupt(entries, task)
        const previousAttemptId = lastAttemptId
        lastAttemptId = pending?.attemptId
        if (!pending) {
          if (previousAttemptId !== undefined) {
            followUp = new AbortController()
            void refreshSettledInterrupt(
              task,
              previousAttemptId,
              followUp.signal,
            )
          }
          return
        }
        // 新观测到的尝试接管本页提示，旧补查的回执不再交付。
        followUp?.abort()
        followUp = undefined
        // 共享记录只提供待核对状态，原 Turn 的终态仍来自 Host。
        setProgress((previous) =>
          previous?.receipt === task.receipt &&
          !isWorkspaceInterruptSettled(previous.status) &&
          previous.cancelCheck?.attemptId !== pending.attemptId
            ? {
                ...previous,
                cancelCheck: { attemptId: pending.attemptId, checked: false },
              }
            : previous,
        )
      },
    )
    refreshPendingInterrupts.current = refresh
    return () => {
      followUp?.abort()
      refreshPendingInterrupts.current = null
      unwatch()
    }
  }, [task])

  useEffect(() => {
    const current = client.current
    const connection = current?.connectionSignal
    if (!current || !connection || !task || !keepWatching) return
    if (observation && observation.connection !== connection) return
    const lifetime = new AbortController()
    current.followTurn(
      task,
      observation,
      lifetime.signal,
      ({ turn, throughSeq }) =>
        applyTaskStatus(task.receipt, { status: turn.status, throughSeq }),
      () => {
        setWatching(false)
        setObservation(undefined)
        setError(pollingFailure)
      },
    )
    return () => lifetime.abort()
  }, [task, keepWatching, observation, applyTaskStatus])

  async function act(operation: () => Promise<void>, failure: string) {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }

  function choose() {
    const current = session.current
    if (current && canChangeInput) void act(current.choose, '无法选择工作区。')
  }

  function submit() {
    const current = session.current
    const connection = current?.client.connectionSignal
    if (
      !current ||
      !connection ||
      receipt ||
      controlsBusy ||
      !canSubmit ||
      !workspaceId
    )
      return
    stopRecentLookup()
    void act(async () => {
      let original = prepared
      const accepted = await current.submit(
        workspaceId,
        prepared?.request.path ?? path,
        prepared,
        (task) => {
          original = task
          setPrepared(task)
        },
      )
      if (session.current !== current) return
      if (accepted && 'rejected' in accepted) {
        if (!prepared) setPrepared(undefined)
        setError(accepted.rejected)
      } else if (accepted && original)
        followReceipt(accepted, original, prepared ? undefined : connection)
      else setError('当前未查到原接纳回执。可继续核对。')
    }, '未取得接纳回执。可核对回执或显式重试原请求。')
  }

  function followReceipt(
    receipt: TurnStartResult,
    { request, binding }: PreparedWorkspaceTask,
    originalConnection?: AbortSignal,
  ) {
    setTask({ ...binding, receipt, workspaceId: request.workspaceId })
    setProgress({ receipt, status: 'created', throughSeq: receipt.acceptedSeq })
    // 只有本页首次接纳的原套接字可以启动这次事件观察。
    const canWatch =
      client.current?.matchesReceiptBinding(binding) === true &&
      (!originalConnection ||
        client.current.connectionSignal === originalConnection)
    setObservation(
      canWatch && originalConnection
        ? { connection: originalConnection, afterSeq: receipt.acceptedSeq }
        : undefined,
    )
    setWatching(canWatch)
  }

  function checkReceipt() {
    const current = admissions.current
    if (
      !current ||
      receipt ||
      controlsBusy ||
      !prepared ||
      recentRequest.current
    )
      return
    void act(async () => {
      const query = new AbortController()
      recentRequest.current = query
      try {
        const restored = await current.check(prepared, query.signal)
        if (recentRequest.current !== query || restored === undefined) return
        if (restored && 'saved' in restored) followRestoredTurn(restored)
        else setError('当前未查到原接纳回执。可继续核对。')
      } catch (error) {
        if (!query.signal.aborted) throw error
      } finally {
        if (recentRequest.current === query) recentRequest.current = null
      }
    }, '无法核对原接纳回执。')
  }

  async function restorePreviousTask(selection: PreviousWorkspaceSelection) {
    const current = client.current
    if (!current || controlsBusy || hasTask || recentRequest.current) return
    const { kind } = selection
    const request = new AbortController()
    recentRequest.current = request
    setRestoringTask(selection)
    setError('')
    try {
      const restored =
        selection.kind === 'interrupt'
          ? await current.restorePendingInterrupt(
              selection.attemptId,
              request.signal,
            )
          : selection.kind === 'pending'
            ? await admissions.current?.check(
                selection.admission,
                request.signal,
              )
            : await current.restoreRecentTask(request.signal)
      if (recentRequest.current !== request || restored === undefined) return
      if (restored && 'pending' in restored) {
        // 将查询所见的原请求交给显式操作，恢复时只读。
        const { pending, binding } = restored
        setPrepared({ request: pending.request, binding, recovered: pending })
        setError('当前未查到上次接纳回执。可继续核对。')
        return
      }
      if (!restored) {
        if (selection.kind === 'interrupt') {
          // 旧按钮的空结果不能隐藏监听已收到的新尝试。
          setPendingInterrupts((entries) =>
            entries.filter((entry) => entry.attemptId !== selection.attemptId),
          )
        } else if (selection.kind === 'recent') setHasRecentTask(false)
        return
      }
      followRestoredTurn(restored, kind === 'interrupt')
    } catch {
      if (recentRequest.current === request) setError(previousTaskErrors[kind])
    } finally {
      if (recentRequest.current === request) {
        recentRequest.current = null
        setRestoringTask(undefined)
      }
    }
  }

  /** 本页和重开页都按同一份原快照应用视图与订阅起点。 */
  function followRestoredTurn(
    {
      saved,
      status,
      throughSeq,
      observation,
      cancelCheck,
    }: RestoredWorkspaceTurn,
    observingInterrupt = false,
  ) {
    if (
      observation &&
      client.current?.connectionSignal !== observation.connection
    )
      return
    setObservation(observation)
    setTask(saved)
    setObservingInterrupt(observingInterrupt)
    setProgress({ receipt: saved.receipt, status, throughSeq, cancelCheck })
    setWatching(!isTerminalTurnStatus(status))
  }

  function dismissPendingAdmission(
    selection: PendingHarnessWorkspaceAdmission | PreparedWorkspaceTask,
  ) {
    if (controlsBusy || receipt || recentRequest.current) return
    setError('')
    admissions.current?.requestDismiss(selection)
  }

  function setPendingInterruptHidden(
    selection: PendingHarnessWorkspaceInterrupt,
    hidden: boolean,
  ) {
    if (
      controlsBusy ||
      hasTask ||
      recentRequest.current ||
      !client.current?.matchesReceiptBinding(selection.target)
    )
      return
    void act(
      async () => {
        const saved = await setPendingHarnessWorkspaceInterruptHidden(
          selection,
          hidden,
        )
        if (saved === undefined) throw new Error('会话存储无法更新取消记录')
        // 以共享槽为准，跨页通知与本页写入后的重读共用监听代次。
        await refreshPendingInterrupts.current?.()
      },
      hidden
        ? '无法隐藏待核对取消。可重试。'
        : '无法将取消记录移回默认列表。可重试。',
    )
  }

  function resume() {
    const current = client.current
    if (!current || !task || controlsBusy || recentRequest.current) return
    void act(async () => {
      const query = new AbortController()
      recentRequest.current = query
      try {
        // 核对已接纳的原执行可在授予撤回后继续，只发送原 Turn 的读取。
        const { snapshot, connection, checked } = cancelCheck
          ? await current.checkOriginalInterrupt(
              task,
              cancelCheck.attemptId,
              query.signal,
            )
          : await current.queryOriginalTask(task, query.signal)
        const { turn, throughSeq } = snapshot
        if (
          recentRequest.current !== query ||
          query.signal.aborted ||
          connection.aborted ||
          current.connectionSignal !== connection
        )
          return
        applyTaskStatus(
          task.receipt,
          { status: turn.status, throughSeq },
          checked && cancelCheck
            ? { ...cancelCheck, checked: true }
            : undefined,
        )
        // 终态由已采纳的快照停止跟踪。重复核对沿用同连接的观察器。
        if (isTerminalTurnStatus(turn.status)) return
        setObservation((previous) =>
          previous?.connection === connection
            ? previous
            : { connection, afterSeq: throughSeq },
        )
        setWatching(true)
      } catch (error) {
        if (!query.signal.aborted) throw error
      } finally {
        if (recentRequest.current === query) recentRequest.current = null
      }
    }, '无法核对原任务状态。可重试查询。')
  }

  function interrupt() {
    const current = client.current
    const connection = current?.connectionSignal
    if (
      !current ||
      !connection ||
      !task ||
      !canInterrupt ||
      controlsBusy ||
      interrupting.current
    )
      return
    interrupting.current = true
    const target = task.receipt
    function markUnconfirmed(attemptId: string | null) {
      setProgress((previous) =>
        previous?.receipt === target &&
        !isWorkspaceInterruptSettled(previous.status) &&
        previous.cancelCheck === cancelCheck
          ? { ...previous, cancelCheck: { attemptId, checked: false } }
          : previous,
      )
    }
    void act(async () => {
      try {
        const result = await current.interrupt(
          task,
          connection,
          cancelCheck?.checked
            ? (cancelCheck.attemptId ?? undefined)
            : undefined,
        )
        if ('pendingAttemptId' in result) {
          markUnconfirmed(result.pendingAttemptId)
          return
        }
        applyTaskStatus(target, result)
        setWatching(!isTerminalTurnStatus(result.status))
      } catch (error) {
        if (isDefinitivelyRejectedWorkspaceInterrupt(error)) throw error
        markUnconfirmed(cancelCheck?.attemptId ?? null)
      } finally {
        interrupting.current = false
      }
    }, '无法取消原任务。')
  }

  function revoke() {
    if (controlsBusy || !grant.id) return
    setError('')
    void session.current?.revoke()
  }

  async function readResult() {
    const current = client.current
    if (!current?.connectionSignal || !task || controlsBusy || !canPreview)
      return
    if (previewRequest.current) return
    const request = new AbortController()
    previewRequest.current = request
    setPreviewPending(true)
    setPreview(undefined)
    setError('')
    try {
      const result = await current.readResult(
        task.receipt,
        request.signal,
        task,
      )
      // 撤权和重置同步收回等待者，已排队的响应也不能恢复正文。
      if (previewRequest.current === request) setPreview(result)
    } catch {
      if (previewRequest.current === request)
        setError('无法查看本次读取结果。可重试原查询。')
    } finally {
      if (previewRequest.current === request) {
        previewRequest.current = null
        setPreviewPending(false)
      }
    }
  }

  /** 返回待核对列表只放弃当前页选择。 */
  function leavePrepared() {
    stopRecentLookup()
    setPrepared(undefined)
    setError('')
  }

  function reset() {
    leavePrepared()
    setTask(undefined)
    setProgress(undefined)
    setObservingInterrupt(false)
    clearPreview()
    setWatching(false)
    setObservation(undefined)
  }

  return (
    <section className="workspace-read-card space-y-3 rounded-xl border p-5">
      <h2 className="font-semibold">工作区只读任务</h2>
      <div ref={list} className="flex flex-wrap items-center gap-2">
        <WorkspaceGrantActions
          grant={grant}
          choose={choose}
          revoke={revoke}
          refresh={() => void session.current?.refresh()}
          canChangeInput={canChangeInput}
          controlsBusy={controlsBusy}
        />
        <Input
          aria-label="文件相对路径"
          className="max-w-xs"
          placeholder="文件相对路径"
          value={prepared?.request.path ?? path}
          onChange={(event) => setPath(event.target.value)}
          disabled={!canChangeInput}
        />
        {!receipt && (
          <WorkspaceAdmissionActions
            prepared={prepared}
            confirmation={recovery.confirmation}
            canSubmit={canSubmit}
            busy={controlsBusy}
            onSubmit={submit}
            onCheck={checkReceipt}
            onBack={leavePrepared}
            onDismiss={dismissPendingAdmission}
          />
        )}
        {!hasTask && !recovery.confirmation && (
          <PreviousWorkspaceActions
            hasRecentTask={hasRecentTask}
            admissions={recovery.entries}
            connected={client.current?.receiptBinding !== undefined}
            matchesReceiptBinding={client.current?.matchesReceiptBinding}
            interrupts={pendingInterrupts}
            restoring={restoringTask}
            disabled={controlsBusy}
            onRestore={restorePreviousTask}
            onDismiss={dismissPendingAdmission}
            onSetInterruptHidden={setPendingInterruptHidden}
          />
        )}
        <ObservedWorkspaceActions
          status={receipt ? status : undefined}
          watching={keepWatching}
          cancelCheck={cancelCheck}
          disabled={controlsBusy}
          canInterrupt={canInterrupt}
          canReturnToPending={observingInterrupt}
          onInterrupt={interrupt}
          onResume={resume}
          onReset={reset}
        />
        {canPreview && (
          <Button
            variant="outline"
            onClick={readResult}
            disabled={controlsBusy || previewPending}
          >
            查看结果
          </Button>
        )}
      </div>
      <GrantStatus status={grant.status} />
      {!receipt && (
        <WorkspaceAdmissionNotice recovery={recovery} busy={controlsBusy} />
      )}
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {cancelCheck && (
        <p role="status" className="text-sm">
          取消结果未确认。可核对原任务状态。
        </p>
      )}
      {receipt && status && (
        <p role="status" className="break-all text-muted-foreground text-sm">
          {workspaceTurnStatusLabels[status]} · Turn {receipt.turnId}
        </p>
      )}
      {canPreview && preview && (
        <div className="space-y-1">
          <p role="status" className="text-muted-foreground text-sm">
            {preview.bytes === 0 ? '空文件' : '结果预览'}
            {preview.omittedBytes > 0 &&
              ` · 已省略 ${preview.omittedBytes} 字节`}
          </p>
          {preview.text.length > 0 && (
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm">
              {preview.text}
            </pre>
          )}
        </div>
      )}
    </section>
  )
}

function PendingWorkspaceInterruptActions({
  entries,
  connected,
  restoringAttemptId,
  disabled,
  onRestore,
  onSetHidden,
}: {
  entries: readonly PendingHarnessWorkspaceInterrupt[]
  connected: boolean
  restoringAttemptId?: string
  disabled: boolean
  onRestore: (selection: PreviousWorkspaceSelection) => void
  onSetHidden: (
    selection: PendingHarnessWorkspaceInterrupt,
    hidden: boolean,
  ) => void
}) {
  const [showHidden, setShowHidden] = useState(false)
  const visible = entries.filter((entry) => !entry.hiddenFromList)
  const hidden = entries.filter((entry) => entry.hiddenFromList)
  // 隐藏只用于列表展示，活动页和客户端仍消费完整的会话记录。
  const listed = showHidden ? [...visible, ...hidden] : visible
  return (
    <>
      {listed.map((entry, index) => {
        const { attemptId, target, hiddenFromList } = entry
        const rowNumber = hiddenFromList
          ? index - visible.length + 1
          : index + 1
        const label = hiddenFromList
          ? `核对第 ${rowNumber} 条已隐藏的取消`
          : visible.length === 1
            ? '核对上次未确认的取消'
            : `核对第 ${rowNumber} 条未确认的取消`
        return (
          <div
            key={attemptId}
            className="inline-flex max-w-full flex-wrap items-center gap-2"
          >
            <Button
              variant="outline"
              className="max-w-full"
              onClick={() => onRestore({ kind: 'interrupt', attemptId })}
              disabled={disabled}
            >
              <span className="truncate">
                {restoringAttemptId === attemptId ? '正在核对所选取消' : label}
                {connected &&
                  (hiddenFromList || visible.length > 1) &&
                  ` · Turn ${target.receipt.turnId}`}
              </span>
            </Button>
            {connected && (
              <Button
                variant="ghost"
                aria-label={
                  hiddenFromList
                    ? `将第 ${rowNumber} 条已隐藏的取消移回默认列表`
                    : `隐藏第 ${rowNumber} 条待核对取消`
                }
                onClick={() => onSetHidden(entry, !hiddenFromList)}
                disabled={disabled}
              >
                {hiddenFromList ? '移回默认列表' : '隐藏'}
              </Button>
            )}
          </div>
        )
      })}
      {hidden.length > 0 && (
        <Button
          variant="ghost"
          aria-expanded={showHidden}
          onClick={() => setShowHidden((previous) => !previous)}
          disabled={disabled}
        >
          {showHidden ? '收起已隐藏的取消' : '已隐藏的取消'}
        </Button>
      )}
    </>
  )
}

function PreviousWorkspaceActions({
  hasRecentTask,
  admissions,
  connected,
  matchesReceiptBinding,
  interrupts,
  restoring,
  disabled,
  onRestore,
  onDismiss,
  onSetInterruptHidden,
}: {
  hasRecentTask: boolean
  admissions: readonly PendingHarnessWorkspaceAdmission[]
  connected: boolean
  matchesReceiptBinding:
    | ((binding: HarnessWorkspaceReceiptBinding) => boolean)
    | undefined
  interrupts: readonly PendingHarnessWorkspaceInterrupt[]
  restoring?: PreviousWorkspaceSelection
  disabled: boolean
  onRestore: (selection: PreviousWorkspaceSelection) => void
  onDismiss: (selection: PendingHarnessWorkspaceAdmission) => void
  onSetInterruptHidden: (
    selection: PendingHarnessWorkspaceInterrupt,
    hidden: boolean,
  ) => void
}) {
  const pendingAdmissions = connected
    ? admissions.filter((entry) => matchesReceiptBinding?.(entry))
    : admissions
  const pendingInterrupts = connected
    ? interrupts.filter(({ target }) => matchesReceiptBinding?.(target))
    : interrupts
  return (
    <>
      <PendingWorkspaceInterruptActions
        entries={pendingInterrupts}
        connected={connected}
        restoringAttemptId={
          restoring?.kind === 'interrupt' ? restoring.attemptId : undefined
        }
        disabled={disabled || restoring !== undefined}
        onRestore={onRestore}
        onSetHidden={onSetInterruptHidden}
      />
      {pendingAdmissions.map((admission, index) => (
        <div
          key={`${admission.admissionOrder}:${admission.request.threadId}:${admission.request.clientRequestId}`}
          className="inline-flex max-w-full flex-wrap items-center gap-2"
        >
          <Button
            variant="outline"
            className="max-w-full"
            title={connected ? admission.request.path : undefined}
            onClick={() => onRestore({ kind: 'pending', admission })}
            disabled={disabled || restoring !== undefined}
          >
            <span className="truncate">
              {pendingAdmissions.length === 1
                ? restoring?.kind === 'pending'
                  ? '正在核对上次回执'
                  : '核对上次未确认的读取'
                : `核对第 ${index + 1} 条未确认的读取${connected ? ` · ${admission.request.path}` : ''}`}
            </span>
          </Button>
          {connected && (
            <Button
              variant="ghost"
              aria-label={`移除第 ${index + 1} 条待核对记录`}
              data-dismiss-order={admission.admissionOrder}
              onClick={() => onDismiss(admission)}
              disabled={disabled || restoring !== undefined}
            >
              移除待核对记录
            </Button>
          )}
        </div>
      ))}
      {hasRecentTask && (
        <Button
          variant="outline"
          onClick={() => onRestore({ kind: 'recent' })}
          disabled={disabled || restoring !== undefined}
        >
          {restoring?.kind === 'recent' ? '正在查询上次读取' : '查看上次读取'}
        </Button>
      )}
    </>
  )
}

function WorkspaceGrantActions({
  grant,
  choose,
  revoke,
  refresh,
  canChangeInput,
  controlsBusy,
}: {
  grant: WorkspaceGrantState
  choose: () => void
  revoke: () => void
  refresh: () => void
  canChangeInput: boolean
  controlsBusy: boolean
}) {
  return (
    <>
      <Button variant="outline" onClick={choose} disabled={!canChangeInput}>
        {grant.id ? '更换工作区' : '选择工作区'}
      </Button>
      {grant.id && (
        <Button variant="outline" onClick={revoke} disabled={controlsBusy}>
          {grant.status === 'unconfirmed' ? '重试撤销' : '撤销工作区授权'}
        </Button>
      )}
      {(grant.status === 'check-failed' || grant.status === 'disconnected') && (
        <Button variant="outline" onClick={refresh} disabled={controlsBusy}>
          {grant.status === 'disconnected'
            ? '重新连接并查询授权'
            : '重试查询授权'}
        </Button>
      )}
    </>
  )
}

function WorkspaceAdmissionNotice({
  recovery,
  busy,
}: {
  recovery: WorkspaceAdmissions
  busy: boolean
}) {
  if (!recovery.problem) return null
  return (
    <div role="alert" className="text-sm">
      {recovery.problem}
      {recovery.retry && (
        <Button variant="outline" disabled={busy} onClick={recovery.retry}>
          重新读取待核对记录
        </Button>
      )}
    </div>
  )
}

function WorkspaceAdmissionActions({
  prepared,
  confirmation,
  canSubmit,
  busy,
  onSubmit,
  onCheck,
  onBack,
  onDismiss,
}: {
  prepared: PreparedWorkspaceTask | undefined
  confirmation: WorkspaceAdmissions['confirmation']
  canSubmit: boolean
  busy: boolean
  onSubmit: () => void
  onCheck: () => void
  onBack: () => void
  onDismiss: (original: PreparedWorkspaceTask) => void
}) {
  if (confirmation)
    return <AdmissionDismissConfirmation confirmation={confirmation} />
  return (
    <>
      <Button onClick={onSubmit} disabled={busy || !canSubmit}>
        {prepared ? '重试原请求' : '提交读取'}
      </Button>
      {prepared && (
        <Button variant="outline" onClick={onCheck} disabled={busy}>
          核对原回执
        </Button>
      )}
      {prepared?.recovered && (
        <Button variant="outline" onClick={onBack} disabled={busy}>
          返回待核对列表
        </Button>
      )}
      {prepared && (
        <Button
          variant="ghost"
          data-dismiss-order="current"
          onClick={() => onDismiss(prepared)}
          disabled={busy}
        >
          移除待核对记录
        </Button>
      )}
    </>
  )
}

function ObservedWorkspaceActions({
  status,
  watching,
  disabled,
  canInterrupt,
  canReturnToPending,
  cancelCheck,
  onInterrupt,
  onResume,
  onReset,
}: {
  status?: TurnStatus
  watching: boolean
  disabled: boolean
  canInterrupt: boolean
  canReturnToPending: boolean
  cancelCheck?: TaskProgress['cancelCheck']
  onInterrupt: () => void
  onResume: () => void
  onReset: () => void
}) {
  if (status === undefined) return null
  // 返回只结束本页观察，其他待核对尝试仍由会话监听提供。
  const terminal = isTerminalTurnStatus(status)
  return (
    <>
      {(canReturnToPending || terminal) && (
        <Button variant="outline" onClick={onReset} disabled={disabled}>
          {canReturnToPending ? '返回待核对列表' : '新建读取'}
        </Button>
      )}
      {!terminal &&
        status !== 'cancelling' &&
        cancelCheck?.checked !== false && (
          <Button
            variant="outline"
            onClick={onInterrupt}
            disabled={disabled || !canInterrupt}
          >
            {cancelCheck?.checked ? '再次取消本次读取' : '取消本次读取'}
          </Button>
        )}
      {!terminal && (!watching || cancelCheck) && (
        <Button variant="outline" onClick={onResume} disabled={disabled}>
          {cancelCheck ? '核对原任务状态' : '继续查询状态'}
        </Button>
      )}
    </>
  )
}

function GrantStatus({ status }: { status: WorkspaceGrantState['status'] }) {
  const isError = status === 'check-failed' || status === 'unconfirmed'
  return (
    <p role={isError ? 'alert' : 'status'} className="text-sm">
      {grantMessages[status]}
    </p>
  )
}
