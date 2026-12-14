import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  type ApprovalDecision,
  type ApprovalRespondResult,
  matchesApprovalTarget,
  type PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type { BrowserTurnResultReadResult } from '@browseros/harness-protocol/app/browser-turn'
import type {
  TurnReadResult,
  TurnStartResult,
  TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  createHarnessBrowserTurnClient,
  grantHarnessBrowserSnapshot,
  prepareHarnessBrowserApproval,
  prepareHarnessBrowserTurn,
} from '@/lib/browseros/harness-browser-turn'

type TabChoice = { id: number; url: string; title: string }
type OriginalRequest = ReturnType<typeof prepareHarnessBrowserTurn>
type AcceptedTurn = {
  status: 'accepted'
  tab: TabChoice
  receipt: TurnStartResult
  snapshot?: TurnReadResult
  summary?: BrowserTurnResultReadResult['summary']
}
type Submission =
  | { status: 'submitting' }
  | AcceptedTurn
  | { status: 'unconfirmed'; tab: TabChoice; request: OriginalRequest }
  | { status: 'rejected'; message: string }
type OriginalApproval = ReturnType<typeof prepareHarnessBrowserApproval>
type BrowserTurnClient = ReturnType<typeof createHarnessBrowserTurnClient>
type ApprovalState =
  | { status: 'ready'; pending: PendingApproval | null }
  | { status: 'responding'; decision: ApprovalDecision }
  | { status: 'recorded'; receipt: ApprovalRespondResult }
  | {
      status: 'unconfirmed'
      request: OriginalApproval
      check?: 'missing' | 'failed'
    }
  | { status: 'checking-receipt'; request: OriginalApproval }
  | { status: 'rejected'; message: string }

const summaryInput = '请根据当前页面的快照总结内容'

const turnStatusLabels: Record<TurnStatus, string> = {
  created: '已接纳',
  running: '运行中',
  waiting_approval: '等待审批',
  waiting_remote: '等待响应',
  cancelling: '正在取消',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

function choiceFor(tab: chrome.tabs.Tab): TabChoice | undefined {
  const { id, url, title } = tab
  if (
    id === undefined ||
    id < 0 ||
    tab.incognito ||
    tab.pendingUrl ||
    tab.status === 'loading' ||
    !url ||
    !/^https?:\/\//i.test(url)
  )
    return
  return { id, url, title: title || url }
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

/** 只有明确的业务拒绝可结束原审批答复尝试。 */
function approvalRejection(error: unknown) {
  if (!(error instanceof JsonRpcResponseError)) return
  const parsed = HarnessErrorDataSchema.safeParse(error.data)
  if (!parsed.success) return
  switch (parsed.data.code) {
    case HARNESS_ERROR_CODES.APPROVAL_EXPIRED:
    case HARNESS_ERROR_CODES.STALE_RESOURCE:
      return '原审批或标签页授予已失效。'
    case HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT:
      return '原审批已有其他决定。'
    case HARNESS_ERROR_CODES.HOST_UNAVAILABLE:
    case HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED:
    case HARNESS_ERROR_CODES.PERMISSION_DENIED:
      return '当前 Harness 无法接纳这次审批答复。'
  }
}

const decisionLabel = { approve_once: '批准', reject: '拒绝' }

/** 显示已观察到的原决定，查无记录时继续保留未确认提示。 */
function approvalStatusText(approval: ApprovalState) {
  switch (approval.status) {
    case 'responding':
      return `正在提交${decisionLabel[approval.decision]}…`
    case 'rejected':
      return approval.message
    case 'checking-receipt':
      return '正在读取原审批回执…'
    case 'unconfirmed': {
      const detail = {
        missing: '当前尚未查到持久决定。',
        failed: '暂时无法核对审批回执。',
      }
      return `${decisionLabel[approval.request.decision]}结果未确认。本页保留原审批。${approval.check ? detail[approval.check] : ''}`
    }
    case 'recorded': {
      const { decision, decidedSeq } = approval.receipt
      const label =
        decision === 'approve_once' ? '已记录批准' : '原审批已记录拒绝'
      return `${label}（审批记录序号 ${decidedSeq}）`
    }
    case 'ready':
      if (!approval.pending) return '当前没有待审批的浏览器委派。'
  }
}

/** 正文显示与审批状态独立，模型文本由 React 原样转义。 */
function BrowserTurnSummary({
  summary,
  busy,
  state,
  read,
}: {
  summary: AcceptedTurn['summary']
  busy: boolean
  state: 'loading' | 'failed' | undefined
  read: () => void
}) {
  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" disabled={busy} onClick={read}>
        {state === 'loading' ? '正在读取摘要…' : '查看摘要'}
      </Button>
      <div role="status" className="text-sm">
        {state === 'failed' && <p>暂时无法读取原网页摘要。</p>}
        {summary === null && <p>本次任务暂无网页摘要。</p>}
        {summary && (
          <p className="whitespace-pre-wrap break-words">{summary.text}</p>
        )}
      </div>
    </div>
  )
}

/** 只提交明确选中的一个 Tab，并展示该次原接纳回执。 */
export function HarnessBrowserTurnCard() {
  const fieldId = useId()
  const [choices, setChoices] = useState<TabChoice[] | null>(null)
  const [selection, setSelection] = useState<TabChoice>()
  const [listFailed, setListFailed] = useState(false)
  const [submission, setSubmission] = useState<Submission>()
  const [approval, setApproval] = useState<ApprovalState>()
  const [statusRead, setStatusRead] = useState<'loading' | 'failed'>()
  const [summaryRead, setSummaryRead] = useState<'loading' | 'failed'>()
  const currentChoices = useRef<TabChoice[]>([])
  const currentSelection = useRef<TabChoice | undefined>(undefined)
  const active = useRef<AbortController | null>(null)
  const refresh = useRef<(() => void) | null>(null)
  const api = globalThis.chrome
  const tabs = api?.tabs
  const available =
    api?.extension?.inIncognitoContext !== true &&
    typeof tabs?.query === 'function' &&
    typeof api?.browserOS?.grantHarnessBrowserSnapshot === 'function' &&
    typeof api?.browserOS?.getHarnessConnection === 'function'

  useEffect(() => {
    if (!available || !tabs) return
    let generation = 0
    function clearSelection() {
      currentSelection.current = undefined
      setSelection(undefined)
    }
    async function load() {
      const request = ++generation
      try {
        const found = await tabs.query({ windowType: 'normal' })
        if (generation !== request) return
        const next = found.map(choiceFor).filter((tab) => tab !== undefined)
        const selected = currentSelection.current
        if (
          selected &&
          !next.some(
            ({ id, url }) => id === selected.id && url === selected.url,
          )
        )
          clearSelection()
        currentChoices.current = next
        setChoices(next)
        setListFailed(false)
      } catch {
        if (generation !== request) return
        currentChoices.current = []
        clearSelection()
        setChoices([])
        setListFailed(true)
      }
    }
    function invalidateTab(id: number) {
      if (currentSelection.current?.id === id) clearSelection()
      const next = currentChoices.current.filter((tab) => tab.id !== id)
      currentChoices.current = next
      setChoices(next)
    }
    function onRemoved(id: number) {
      invalidateTab(id)
      void load()
    }
    function onUpdated(id: number, change: chrome.tabs.OnUpdatedInfo) {
      if (change.url !== undefined || change.status === 'loading')
        invalidateTab(id)
      if (
        change.url !== undefined ||
        change.status ||
        change.title !== undefined
      )
        void load()
    }
    refresh.current = load
    tabs.onRemoved.addListener(onRemoved)
    tabs.onUpdated.addListener(onUpdated)
    void load()
    return () => {
      generation++
      refresh.current = null
      tabs.onRemoved.removeListener(onRemoved)
      tabs.onUpdated.removeListener(onUpdated)
      active.current?.abort()
    }
  }, [available, tabs])

  useEffect(() => {
    if (approval?.status !== 'ready' || !approval.pending) return
    const timer = setTimeout(
      () =>
        setApproval((current) =>
          current === approval ? { status: 'ready', pending: null } : current,
        ),
      Math.max(0, approval.pending.expiresAt - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [approval])

  const waiting = submission?.status === 'submitting'
  const readingStatus = statusRead === 'loading'
  const readingSummary = summaryRead === 'loading'
  const responding = approval?.status === 'responding'
  const checkingReceipt = approval?.status === 'checking-receipt'
  const reading = readingStatus || readingSummary
  const busy = reading || responding || checkingReceipt
  const unconfirmed = submission?.status === 'unconfirmed'

  async function submit() {
    const tab = currentSelection.current
    if (!tab || active.current || unconfirmed) return
    const controller = new AbortController()
    active.current = controller
    setApproval(undefined)
    setStatusRead(undefined)
    setSummaryRead(undefined)
    setSubmission({ status: 'submitting' })
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(25_000),
    ])
    let client: ReturnType<typeof createHarnessBrowserTurnClient> | undefined
    let original: OriginalRequest | undefined
    const stopWaiting = () => client?.close()
    function checkGrant(expiresAt: number) {
      signal.throwIfAborted()
      if (Date.now() >= expiresAt) throw new Error('Tab grant expired')
    }
    try {
      // 原生授予直接消费本次点击的手势，之后才连接 Host。
      const grant = await grantHarnessBrowserSnapshot(tab.id)
      checkGrant(grant.expiresAt)
      client = createHarnessBrowserTurnClient()
      signal.addEventListener('abort', stopWaiting, { once: true })
      await client.connect()
      checkGrant(grant.expiresAt)
      const { thread } = await client.createThread(signal)
      checkGrant(grant.expiresAt)
      original = prepareHarnessBrowserTurn({
        threadId: thread.threadId,
        grantId: grant.grantId,
        input: [{ type: 'text', text: summaryInput }],
      })
      const receipt = await client.start(original, signal)
      if (receipt.threadId !== original.threadId)
        throw new Error('Unexpected Browser Turn receipt')
      if (!controller.signal.aborted)
        setSubmission({ status: 'accepted', tab, receipt })
    } catch (error) {
      if (controller.signal.aborted) return
      const message = rejectionMessage(error)
      if (original && !message)
        setSubmission({ status: 'unconfirmed', tab, request: original })
      else
        setSubmission({
          status: 'rejected',
          message: message ?? '提交前未成功。请确认所选标签页和 Harness 连接。',
        })
    } finally {
      signal.removeEventListener('abort', stopWaiting)
      client?.close()
      if (active.current === controller) active.current = null
    }
  }

  /** 状态查询、审批答复和回执核对共用一次签名连接和等待锁。 */
  async function runSignedOperation<Result>(
    start: () => void,
    request: (
      client: BrowserTurnClient,
      signal: AbortSignal,
    ) => Promise<Result>,
    success: (result: Result) => void,
    failure: (error: unknown) => void,
  ) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    start()
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(10_000),
    ])
    let client: BrowserTurnClient | undefined
    const stopWaiting = () => client?.close()
    try {
      client = createHarnessBrowserTurnClient()
      signal.addEventListener('abort', stopWaiting, { once: true })
      await client.connect()
      signal.throwIfAborted()
      const result = await request(client, signal)
      signal.throwIfAborted()
      success(result)
    } catch (error) {
      if (!controller.signal.aborted) failure(error)
    } finally {
      signal.removeEventListener('abort', stopWaiting)
      client?.close()
      if (active.current === controller) active.current = null
    }
  }

  function readTurnStatus(original: AcceptedTurn) {
    const { receipt, snapshot: previous } = original
    return runSignedOperation(
      () => setStatusRead('loading'),
      async (client, signal) => {
        const { threadId, turnId, acceptedSeq } = receipt
        const { snapshot, pendingApproval } = await client.readApproval(
          { threadId, turnId },
          signal,
        )
        if (
          snapshot.turn.threadId !== threadId ||
          snapshot.turn.turnId !== turnId ||
          snapshot.turn.acceptedSeq !== acceptedSeq ||
          (previous && snapshot.throughSeq < previous.throughSeq)
        )
          throw new Error('Unexpected Browser Turn snapshot')
        return { snapshot, pendingApproval }
      },
      ({ snapshot, pendingApproval }) => {
        setSubmission((current) =>
          current === original ? { ...current, snapshot } : current,
        )
        setStatusRead(undefined)
        const pending =
          pendingApproval && pendingApproval.expiresAt > Date.now()
            ? pendingApproval
            : null
        // 任务状态和审批决定各有原凭据，刷新保留已记录或未确认的决定。
        setApproval((current) =>
          current?.status === 'recorded' || current?.status === 'unconfirmed'
            ? current
            : { status: 'ready', pending },
        )
      },
      () => setStatusRead('failed'),
    )
  }

  /** 只展示原回执和已观察水位对应的正文，失败时保留已读结果。 */
  function readSummary(original: AcceptedTurn) {
    const { receipt, snapshot } = original
    if (snapshot?.turn.status !== 'completed') return
    return runSignedOperation(
      () => setSummaryRead('loading'),
      async (client, signal) => {
        const { threadId, turnId, acceptedSeq } = receipt
        const { summary } = await client.readResult(
          { threadId, turnId },
          signal,
        )
        if (
          summary &&
          (summary.threadId !== threadId ||
            summary.turnId !== turnId ||
            summary.acceptedSeq !== acceptedSeq ||
            summary.throughSeq < snapshot.throughSeq)
        )
          throw new Error('Unexpected Browser Turn summary')
        return summary
      },
      (summary) => {
        setSubmission((current) =>
          current === original ? { ...current, summary } : current,
        )
        setSummaryRead(undefined)
      },
      () => setSummaryRead('failed'),
    )
  }

  function respondToApproval(
    pending: PendingApproval,
    decision: ApprovalDecision,
  ) {
    // 两个按钮共用同一连接等待锁，首次点击冻结原身份与决定。
    const original = prepareHarnessBrowserApproval(pending, decision)
    let sent = false
    return runSignedOperation<ApprovalState>(
      () => setApproval({ status: 'responding', decision }),
      async (client, signal) => {
        if (Date.now() >= pending.expiresAt)
          return { status: 'rejected', message: '原审批已过期。' }
        sent = true
        const receipt = await client.respondApproval(original, signal)
        if (
          !matchesApprovalTarget(receipt, original) ||
          receipt.decision !== original.decision
        )
          throw new Error('Unexpected Browser approval receipt')
        return { status: 'recorded', receipt }
      },
      setApproval,
      (error) => {
        const message = approvalRejection(error)
        setApproval(
          sent && !message
            ? { status: 'unconfirmed', request: original }
            : {
                status: 'rejected',
                message:
                  message ?? '审批答复提交前未成功。请重新查看任务状态。',
              },
        )
      },
    )
  }

  function checkApprovalReceipt(original: OriginalApproval) {
    return runSignedOperation<ApprovalState>(
      () => setApproval({ status: 'checking-receipt', request: original }),
      async (client, signal) => {
        const { receipt } = await client.readApprovalReceipt(original, signal)
        // 当前查询为空时保留原目标，之后仍可手动核对。
        if (receipt === null)
          return { status: 'unconfirmed', request: original, check: 'missing' }
        if (!matchesApprovalTarget(receipt, original))
          throw new Error('Unexpected Browser approval receipt')
        return { status: 'recorded', receipt }
      },
      setApproval,
      () =>
        setApproval({
          status: 'unconfirmed',
          request: original,
          check: 'failed',
        }),
    )
  }

  if (!available) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>网页摘要</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3" aria-busy={waiting || busy}>
        <div className="space-y-2">
          <label className="font-medium text-sm" htmlFor={fieldId}>
            选择标签页
          </label>
          <select
            id={fieldId}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
            value={selection?.id ?? ''}
            disabled={waiting || !choices?.length}
            onChange={(event) => {
              const value = event.currentTarget.value
              const chosen = value
                ? currentChoices.current.find(({ id }) => id === Number(value))
                : undefined
              currentSelection.current = chosen
              setSelection(chosen)
            }}
          >
            <option value="">请选择一个网页标签页</option>
            {choices?.map(({ id, title, url }) => (
              <option key={id} value={id}>
                {title === url ? url : `${title} · ${url}`}
              </option>
            ))}
          </select>
        </div>
        {listFailed && <p role="status">无法读取标签页列表。</p>}
        {choices?.length === 0 && !listFailed && (
          <p className="text-muted-foreground text-sm">
            当前没有可选的网页标签页。
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={!selection || waiting || unconfirmed || busy}
            onClick={() => void submit()}
          >
            {waiting ? '正在提交…' : '授权并提交网页摘要'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={waiting}
            onClick={() => refresh.current?.()}
          >
            刷新标签页
          </Button>
        </div>
        <div role="status" className="text-sm">
          {submission?.status === 'rejected' && submission.message}
          {unconfirmed &&
            `「${submission.tab.title}」接纳未确认。本页保留原请求。`}
          {submission?.status === 'accepted' && (
            <>
              「{submission.tab.title}」
              {submission.snapshot
                ? `原任务状态 · ${turnStatusLabels[submission.snapshot.turn.status]}`
                : '已接纳'}
              <code className="ml-2 break-all">
                {submission.receipt.turnId}
              </code>
            </>
          )}
          {statusRead === 'failed' && <p>暂时无法查询原任务状态。</p>}
        </div>
        {submission?.status === 'accepted' && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void readTurnStatus(submission)}
          >
            {readingStatus ? '正在查询…' : '查看任务状态'}
          </Button>
        )}
        {(approval?.status === 'unconfirmed' ||
          approval?.status === 'checking-receipt') && (
          <Button
            type="button"
            variant="outline"
            disabled={checkingReceipt || reading}
            onClick={() => void checkApprovalReceipt(approval.request)}
          >
            {checkingReceipt ? '正在核对…' : '核对审批回执'}
          </Button>
        )}
        {approval && (
          <div role="status" className="text-sm">
            {approvalStatusText(approval)}
            {approval.status === 'ready' && approval.pending && (
              <dl className="space-y-1 break-words">
                <dt className="font-medium">审批原因</dt>
                <dd>{approval.pending.reason}</dd>
                {approval.pending.argumentsSummary && (
                  <>
                    <dt className="font-medium">操作</dt>
                    <dd>{approval.pending.argumentsSummary}</dd>
                  </>
                )}
                <dt className="font-medium">资源范围</dt>
                <dd>{approval.pending.resourceScopeSummary}</dd>
                <dt className="font-medium">有效期至</dt>
                <dd>{new Date(approval.pending.expiresAt).toLocaleString()}</dd>
              </dl>
            )}
          </div>
        )}
        {approval?.status === 'ready' && approval.pending && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={reading}
              onClick={() => {
                if (approval.pending)
                  void respondToApproval(approval.pending, 'approve_once')
              }}
            >
              批准一次
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={reading}
              onClick={() => {
                if (approval.pending)
                  void respondToApproval(approval.pending, 'reject')
              }}
            >
              拒绝
            </Button>
          </div>
        )}
        {submission?.status === 'accepted' &&
          submission.snapshot?.turn.status === 'completed' && (
            <BrowserTurnSummary
              summary={submission.summary}
              busy={busy}
              state={summaryRead}
              read={() => void readSummary(submission)}
            />
          )}
      </CardContent>
    </Card>
  )
}
