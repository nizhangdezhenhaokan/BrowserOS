import { BrowserAdmissionActions } from '@browseros/harness-client-ui/browser-progress'
import type {
  ApprovalDecision,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type { BrowserTurnResultReadResult } from '@browseros/harness-protocol/app/browser-turn'
import type {
  TurnReadResult,
  TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useHarnessBrowserAdmission } from '@/hooks/use-harness-browser-admission'
import {
  hasHarnessBrowserSubmission,
  useHarnessBrowserTabs,
} from '@/hooks/use-harness-browser-tabs'
import {
  type BrowserApprovalOutcome,
  checkBrowserApprovalReceipt,
  respondToBrowserApproval,
} from '@/lib/browseros/harness-browser-approval'
import {
  type BrowserSubmission,
  browserSubmissionNotice,
  submitHarnessBrowserSummary,
} from '@/lib/browseros/harness-browser-submit'
import {
  readHarnessBrowserTurnStatus,
  readHarnessBrowserTurnSummary,
  withOriginalBrowserConnection,
} from '@/lib/browseros/harness-browser-turn'

type AcceptedTurn = Extract<BrowserSubmission, { status: 'accepted' }> & {
  snapshot?: TurnReadResult
  summary?: BrowserTurnResultReadResult['summary']
}
type Submission =
  | Exclude<BrowserSubmission, { status: 'accepted' }>
  | AcceptedTurn
type UnknownApproval = Extract<
  BrowserApprovalOutcome,
  { status: 'unconfirmed' }
>
type ApprovalState =
  | { status: 'ready'; pending: PendingApproval | null }
  | { status: 'responding'; decision: ApprovalDecision }
  | (BrowserApprovalOutcome & { check?: 'missing' | 'failed' })
  | { status: 'checking-receipt' }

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
      return `${approval.decision ? decisionLabel[approval.decision] : '审批'}结果未确认。本页保留原审批。${approval.check ? detail[approval.check] : ''}`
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

function currentApproval(pending: PendingApproval | null) {
  return pending && pending.expiresAt > Date.now() ? pending : null
}

function submissionStatus(submission: Submission | undefined) {
  if (!submission || submission.status === 'submitting') return null
  if (submission.status === 'rejected') return submission.message
  if (submission.status === 'unconfirmed')
    return browserSubmissionNotice(submission)
  return (
    <>
      {submission.tab && `「${submission.tab.title}」`}
      {submission.snapshot
        ? `原任务状态 · ${turnStatusLabels[submission.snapshot.turn.status]}`
        : '已接纳'}
      <code className="ml-2 break-all">{submission.receipt.turnId}</code>
    </>
  )
}

/** 只提交明确选中的一个 Tab，并展示该次原接纳回执。 */
export function HarnessBrowserTurnCard() {
  const fieldId = useId()
  const available = hasHarnessBrowserSubmission()
  const {
    allowed,
    choices,
    selection,
    select,
    selectedTab,
    listFailed,
    refresh,
  } = useHarnessBrowserTabs(available)
  const [submission, setSubmission] = useState<Submission>()
  const [approval, setApproval] = useState<ApprovalState>()
  const [statusRead, setStatusRead] = useState<'loading' | 'failed'>()
  const [summaryRead, setSummaryRead] = useState<'loading' | 'failed'>()
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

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
  const unconfirmed = submission?.status === 'unconfirmed'
  const recovery = useHarnessBrowserAdmission(
    available && !!allowed && !waiting && submission?.status !== 'accepted',
    unconfirmed ? submission.pending : undefined,
    ({ pendingApproval, ...accepted }) => {
      select('')
      setSubmission({
        ...accepted,
        tab: unconfirmed ? submission.tab : undefined,
      })
      setApproval({
        status: 'ready',
        pending: currentApproval(pendingApproval),
      })
      setStatusRead(undefined)
      setSummaryRead(undefined)
    },
    () => {
      select('')
      setSubmission(undefined)
    },
  )
  const busy = reading || responding || checkingReceipt || !!recovery?.busy
  const selectionLocked =
    waiting || unconfirmed || busy || !!recovery?.confirmation

  function submit() {
    if (!selectedTab() || selectionLocked) return
    return runOperation(
      () => {
        setApproval(undefined)
        setStatusRead(undefined)
        setSummaryRead(undefined)
        setSubmission({ status: 'submitting' })
      },
      (signal) => submitHarnessBrowserSummary(selectedTab, signal),
      (result) => setSubmission(result),
      () =>
        setSubmission({ status: 'rejected', message: '无法提交网页摘要。' }),
    )
  }

  /** 状态查询、审批答复和回执核对共用等待锁。 */
  async function runOperation<Result>(
    start: () => void,
    request: (signal: AbortSignal) => Promise<Result>,
    success: (result: Result) => void,
    failure: (error: unknown) => void,
  ) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    start()
    try {
      const result = await request(controller.signal)
      if (!controller.signal.aborted) success(result)
    } catch (error) {
      if (!controller.signal.aborted) failure(error)
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  function readTurnStatus(original: AcceptedTurn) {
    const { snapshot: previous } = original
    return runOperation(
      () => setStatusRead('loading'),
      (view) =>
        withOriginalBrowserConnection(
          original,
          view,
          async (client, signal) => {
            const result = await readHarnessBrowserTurnStatus(
              client,
              original,
              signal,
            )
            if (previous && result.snapshot.throughSeq < previous.throughSeq)
              throw new Error('Unexpected Browser Turn snapshot')
            return result
          },
        ),
      ({ snapshot, pendingApproval }) => {
        setSubmission((current) =>
          current === original ? { ...current, snapshot } : current,
        )
        setStatusRead(undefined)
        const pending = currentApproval(pendingApproval)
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
    return runOperation(
      () => setSummaryRead('loading'),
      (view) =>
        withOriginalBrowserConnection(original, view, (client, signal) =>
          readHarnessBrowserTurnSummary(
            client,
            receipt,
            Math.max(snapshot.throughSeq, original.summary?.throughSeq ?? 0),
            signal,
          ),
        ),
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
    if (submission?.status !== 'accepted' || !submission.snapshot) return
    const { throughSeq } = submission.snapshot
    return runOperation<BrowserApprovalOutcome>(
      () => setApproval({ status: 'responding', decision }),
      (signal) =>
        respondToBrowserApproval(
          submission,
          pending,
          throughSeq,
          decision,
          signal,
        ),
      setApproval,
      () =>
        setApproval({ status: 'rejected', message: '无法提交原审批答复。' }),
    )
  }

  function checkApprovalReceipt(original: UnknownApproval) {
    return runOperation(
      () => setApproval({ status: 'checking-receipt' }),
      (signal) => checkBrowserApprovalReceipt(original.attempt, signal),
      (receipt) =>
        setApproval(
          receipt
            ? { status: 'recorded', receipt }
            : { ...original, check: 'missing' },
        ),
      () => setApproval({ ...original, check: 'failed' }),
    )
  }

  if (!available || allowed === false) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>网页摘要</CardTitle>
      </CardHeader>
      <CardContent
        className="browser-turn-card space-y-3"
        aria-busy={waiting || busy}
      >
        <div className="space-y-2">
          <label className="font-medium text-sm" htmlFor={fieldId}>
            选择标签页
          </label>
          <select
            id={fieldId}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
            value={selection?.id ?? ''}
            disabled={selectionLocked || !choices?.length}
            onChange={(event) => select(event.currentTarget.value)}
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
            disabled={!selection || selectionLocked}
            onClick={() => void submit()}
          >
            {waiting ? '正在提交…' : '授权并提交网页摘要'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={selectionLocked}
            onClick={refresh}
          >
            刷新标签页
          </Button>
        </div>
        <div role="status" className="text-sm">
          {submissionStatus(submission)}
          {statusRead === 'failed' && <p>暂时无法查询原任务状态。</p>}
          {!recovery?.confirmation && recovery?.notice && (
            <p>{recovery.notice}</p>
          )}
        </div>
        {recovery && <BrowserAdmissionActions recovery={recovery} />}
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
            onClick={() => {
              if (approval.status === 'unconfirmed')
                void checkApprovalReceipt(approval)
            }}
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
