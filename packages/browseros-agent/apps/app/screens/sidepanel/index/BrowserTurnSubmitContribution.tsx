import { BrowserTurnSubmitPanel } from '@browseros/harness-client-ui/browser-progress'
import type { SlotRegistrar } from '@browseros/harness-client-ui/slots'
import { useEffect, useRef, useState } from 'react'
import { useAgentShortcut } from '@/components/layout/AgentShortcuts'
import { useHarnessBrowserAdmission } from '@/hooks/use-harness-browser-admission'
import {
  hasHarnessBrowserSubmission,
  useHarnessBrowserTabs,
} from '@/hooks/use-harness-browser-tabs'
import {
  type BrowserExtraction,
  type ExtractionState,
  watchBrowserExtraction,
} from '@/lib/browseros/harness-browser-extraction'
import {
  type BrowserSubmission,
  browserSubmissionNotice,
  submitHarnessBrowserSummary,
} from '@/lib/browseros/harness-browser-submit'

function BrowserTurnSubmit() {
  const [open, setOpen] = useState(false)
  const [submission, setSubmission] = useState<
    BrowserSubmission & {
      notice?: string
      hint?: string
    }
  >()
  const active = useRef<AbortController | null>(null)
  const tools = useRef<AbortController | null>(null)
  const [extraction, show] = useState<ExtractionState>()
  function closeTools() {
    tools.current?.abort()
    tools.current = null
    show(undefined)
  }
  function inspect() {
    if (tools.current) {
      closeTools()
      return
    }
    const view = new AbortController()
    tools.current = view
    show('loading')
    watchBrowserExtraction(view.signal, show)
  }
  const pending = submission?.status === 'unconfirmed'
  const tabs = useHarnessBrowserTabs(open && !pending)
  const recovery = useHarnessBrowserAdmission(
    open && !!tabs.allowed && submission?.status !== 'submitting',
    pending ? submission.pending : undefined,
    ({ hostEpoch, profileId, subjectId, receipt, publication, purpose }) => {
      tabs.select('')
      void accept({
        status: 'accepted',
        hostEpoch,
        profileId,
        ...(purpose && { purpose }),
        subjectId,
        receipt,
        publication,
      })
    },
    () => {
      tabs.select('')
      if (pending) setSubmission(undefined)
    },
  )

  useEffect(() => {
    function hide() {
      active.current?.abort()
      tools.current?.abort()
      tools.current = null
      show(undefined)
      setOpen(false)
    }
    function onVisibility() {
      if (document.hidden) hide()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', hide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', hide)
      active.current?.abort()
      active.current = null
      tools.current?.abort()
      tools.current = null
    }
  }, [])

  async function submit(tool?: BrowserExtraction) {
    if (
      !open ||
      document.hidden ||
      pending ||
      recovery?.busy ||
      recovery?.confirmation ||
      active.current ||
      !tabs.selectedTab()
    )
      return
    if (!tool) closeTools()
    const controller = new AbortController()
    active.current = controller
    setSubmission({ status: 'submitting' })
    const result = await submitHarnessBrowserSummary(
      tabs.selectedTab,
      controller.signal,
      tool,
    )
    if (active.current !== controller) return
    active.current = null
    closeTools()
    tabs.select('')
    if (result.status === 'rejected')
      return setSubmission({ ...result, notice: result.message })
    if (result.status === 'unconfirmed')
      return setSubmission({
        ...result,
        notice: browserSubmissionNotice(result),
      })
    await accept(result)
  }

  async function accept(
    result: Extract<BrowserSubmission, { status: 'accepted' }>,
  ) {
    // 接纳立即生效。缓存发布较慢时，不阻塞新的选页，也不覆盖之后的操作。
    const accepted = { ...result, notice: `原任务 ${result.receipt.turnId}` }
    setSubmission(accepted)
    closeTools()
    setOpen(false)
    const saved = await result.publication
    const hint =
      saved === 'published'
        ? '可在上方查看进度'
        : saved === 'superseded'
          ? '已有更新的任务'
          : saved === 'changed'
            ? '原登记已变更'
            : '回执未保存'
    setSubmission((current) =>
      current === accepted ? { ...accepted, hint } : current,
    )
  }

  const toggleRef = useAgentShortcut('orchestrator', !!tabs.allowed, () =>
    setOpen(true),
  )
  if (!tabs.allowed) return null
  return (
    <BrowserTurnSubmitPanel
      toggleRef={toggleRef}
      open={open}
      onToggle={() => {
        if (open) {
          active.current?.abort()
          closeTools()
        }
        setOpen(!open)
      }}
      choices={tabs.choices}
      selectedId={tabs.selection?.id}
      listFailed={tabs.listFailed}
      onSelect={(id) => {
        if (id && !pending && !active.current) setSubmission(undefined)
        tabs.select(id)
      }}
      onRefresh={tabs.refresh}
      onSubmit={() => submit()}
      onInspect={inspect}
      extraction={typeof extraction === 'object' ? 'ready' : extraction}
      onExtract={() => {
        if (typeof extraction === 'object') void submit(extraction)
      }}
      status={submission?.status}
      notice={submission?.notice}
      hint={submission?.hint}
      recovery={recovery}
    />
  )
}

export function registerBrowserTurnSubmit(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  if (!hasHarnessBrowserSubmission()) return
  slots.inject(
    {
      name: 'sidebar.footer',
      id: 'browseros.browser-submit',
      component: BrowserTurnSubmit,
    },
    onConflict,
  )
}
