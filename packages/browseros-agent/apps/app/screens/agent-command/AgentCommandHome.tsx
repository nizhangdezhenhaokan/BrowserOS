import { BookOpen, Bot, Layout, ShieldCheck } from 'lucide-react'
import { type FC, useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { AttachmentViewerLayout } from '@/components/chat/AttachmentViewer'
import { Feature } from '@/lib/browseros/capabilities'
import { prepareFinanceDraft } from '@/lib/browseros/inline-finance-credentials'
import { createBrowserOSAction } from '@/lib/chat-actions/types'
import { openSidePanelWithSearch } from '@/lib/messaging/sidepanel/openSidepanelWithSearch'
import { useCapabilities } from '@/modules/browseros/capabilities.hooks'
import { toAttachmentFilePart } from '@/modules/chat/attachment-file-parts'
import { stagePendingHomeMessage } from '@/modules/chat/pending-home-message'
import {
  discardPendingPanelFiles,
  stagePendingPanelFiles,
} from '@/modules/chat/pending-panel-files'
import { useChatTargetSelection } from '@/modules/chat/use-chat-target-selection'
import { useRecordedAutomationTasks } from '@/screens/skill-recorder/automation-tasks'
import {
  ConversationInput,
  type ConversationInputSendInput,
} from './ConversationInput'
import { resolveHomeLlmRoutingMode } from './home-compose.helpers'

const homeCapabilities = [
  {
    title: '财务制度知识问答',
    description: '快速检索知识，提供准确依据。',
    icon: BookOpen,
    iconClassName: 'border-sky-100 bg-sky-50 text-sky-700',
  },
  {
    title: '财务智能审核',
    description: '自动核对信息，提示潜在风险。',
    icon: ShieldCheck,
    iconClassName: 'border-emerald-100 bg-emerald-50 text-emerald-700',
  },
  {
    title: '浏览器界面智能问答',
    description: '理解当前页面，实时答疑解惑。',
    icon: Layout,
    iconClassName: 'border-blue-100 bg-blue-50 text-blue-700',
  },
  {
    title: '浏览器自动化操作',
    description: '自动执行重复操作，提升效率。',
    icon: Bot,
    iconClassName: 'border-indigo-100 bg-indigo-50 text-indigo-700',
  },
]

async function sendHomeMessageToSidePanel(input: ConversationInputSendInput) {
  const action = createBrowserOSAction({
    mode: 'chat',
    message: input.text,
    tabs: input.selectedTabs,
  })
  let attachmentToken: string | undefined
  try {
    if (input.attachments.length) {
      attachmentToken = await stagePendingPanelFiles(
        input.attachments.map(toAttachmentFilePart),
      )
    }
    const opened = await openSidePanelWithSearch('open', {
      query: input.text,
      mode: 'chat',
      action,
      skillMentions: input.skillMentions,
      attachmentToken,
    })
    if (!opened) throw new Error('Side panel unavailable')
  } catch {
    if (attachmentToken)
      await discardPendingPanelFiles(attachmentToken).catch(() => {})
    toast.error('无法将消息转交给侧边栏，请重试。')
  }
}

export const AgentCommandHome: FC = () => {
  const navigate = useNavigate()
  const homeMounted = useRef(false)
  useLayoutEffect(() => {
    homeMounted.current = true
    return () => {
      homeMounted.current = false
    }
  }, [])

  const recordedTasks = useRecordedAutomationTasks()
  const { supports, isLoading: capabilitiesLoading } = useCapabilities()
  const supportsInlineChat = supports(Feature.NEWTAB_CHAT_SUPPORT)
  const llmRoutingMode = resolveHomeLlmRoutingMode({
    capabilitiesLoading,
    supportsInlineChat,
  })
  // 能力信息加载完成前暂缓 LLM 提交，避免尚未确定支持情况时选错发送入口。
  // 首页、侧边栏和设置共用持久化选择；加载时恢复已选智能体，列表未就绪时回退到默认 LLM。
  const { chatTargets, selectedProvider, selectChatTarget } =
    useChatTargetSelection()
  const waitingForLlmCapabilities =
    selectedProvider?.kind === 'llm' && llmRoutingMode === 'wait'

  const handleSend = async (input: ConversationInputSendInput) => {
    if (!selectedProvider) return
    if (selectedProvider.kind === 'llm' && llmRoutingMode === 'wait') return
    const target = chatTargets.find(
      (entry) =>
        entry.kind === selectedProvider.kind &&
        entry.id === selectedProvider.id,
    )
    if (!target) return

    // 原生左栏可能先更新地址，再由路由卸载旧首页。两处都要确认，避免迟到的提交打开聊天页。
    const sourceHash = window.location.hash
    const isCurrentHome = () =>
      homeMounted.current && window.location.hash === sourceHash

    try {
      // 财务凭据须先交给本地安全通道处理，避免随消息进入 URL 或聊天记录。
      if (target.kind === 'llm')
        input = { ...input, ...(await prepareFinanceDraft(input)) }
    } catch {
      if (!isCurrentHome()) return
      toast.error(
        '无法安全接收登录凭据，请更新浏览器，或仅发送取数指令后通过专用表单输入。',
      )
      return
    }
    if (!isCurrentHome()) return
    await selectChatTarget(target)
    if (!isCurrentHome()) return
    if (target.kind === 'llm' && llmRoutingMode === 'sidepanel') {
      await sendHomeMessageToSidePanel(input)
      return
    }
    const search = new URLSearchParams({ q: input.text, mode: 'agent' })
    if (input.attachments.length > 0 || input.skillMentions?.length) {
      // 附件内容不放进 URL；暂存后只传短期令牌，由聊天页取回。
      search.set(
        'handoff',
        stagePendingHomeMessage({
          text: input.text,
          attachments: input.attachments,
          attachmentPreview: input.attachmentPreview,
          skillMentions: input.skillMentions,
        }),
      )
    }
    const tabIds = input.selectedTabs
      .map((tab) => tab.id)
      .filter((id): id is number => id !== undefined)
    if (tabIds.length > 0) search.set('tabs', tabIds.join(','))
    navigate(`/home/chat?${search.toString()}`)
  }

  return (
    <AttachmentViewerLayout
      alwaysDock
      className="absolute inset-0"
      contentClassName="overflow-hidden px-4 pt-6 pb-6"
    >
      {/* 输入框略微加宽；核心能力区保持原宽度，并与输入框共用中心线。 */}
      <div className="mx-auto flex min-h-0 w-full max-w-[800px] flex-1 flex-col gap-8">
        <div className="mx-auto min-h-0 w-full max-w-3xl flex-1 overflow-y-auto">
          <section className="flex min-h-full flex-col items-center justify-center gap-5 pb-[clamp(0px,calc(20dvh_-_9rem),4rem)] text-center">
            <div className="space-y-3">
              <img
                src="/gensideai-favicon.ico"
                alt="智慧小财神"
                className="mx-auto block size-12 object-contain"
              />
              <p className="select-none text-center font-semibold text-slate-700 text-sm leading-relaxed tracking-normal sm:text-[15px]">
                面向全省财审全专业、全角色、全业务的智能审核及质效提升智能体产品
              </p>
            </div>

            <section
              aria-label="核心能力"
              className="grid w-full max-w-[720px] grid-cols-1 gap-2 text-left sm:grid-cols-2"
            >
              {homeCapabilities.map((capability) => {
                const Icon = capability.icon
                return (
                  <article
                    key={capability.title}
                    className="flex items-start space-x-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 shadow-2xs"
                  >
                    <div
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${capability.iconClassName}`}
                    >
                      <Icon aria-hidden="true" className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 font-semibold text-slate-800 text-xs sm:text-[13px]">
                        {capability.title}
                      </div>
                      <p className="text-[11px] text-slate-500 leading-relaxed">
                        {capability.description}
                      </p>
                    </div>
                  </article>
                )
              })}
            </section>
          </section>
        </div>

        {/* 与聊天页一致，输入框底部距页面边缘 24px；内容增高时向上展开。 */}
        <div className="w-full shrink-0">
          <ConversationInput
            variant="home"
            automationTasks={recordedTasks}
            selectedProvider={selectedProvider}
            onSend={handleSend}
            streaming={false}
            disabled={!selectedProvider || waitingForLlmCapabilities}
            attachmentsEnabled={!!selectedProvider}
            placeholder="向智慧小财神发送指令或问答"
          />
        </div>
      </div>
    </AttachmentViewerLayout>
  )
}
