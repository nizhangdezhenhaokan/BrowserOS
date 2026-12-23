/**
 * 管理聊天会话的发送、流式响应、恢复、重置和停止
 */
import { useChat } from '@ai-sdk/react'
import {
  readMessageSkillMentions,
  type SkillMention,
} from '@browseros/shared/skill-mentions'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DefaultChatTransport, type FileUIPart, type UIMessage } from 'ai'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import useDeepCompareEffect from 'use-deep-compare-effect'
import type { Provider } from '@/components/chat/chatComponentTypes'
import {
  conversationForTab,
  conversationPanelViewsStorage,
} from '@/lib/browseros/conversationPanelStorage'
import { isIncognitoWindow } from '@/lib/browseros/incognito'
import {
  containsRetiredFinanceCredentials,
  retiredFinanceCredentialsNotice,
} from '@/lib/browseros/inline-finance-credentials'
import { resolvePanelTabId } from '@/lib/browseros/panelTab'
import type { ChatAction } from '@/lib/chat-actions/types'
import {
  CONVERSATION_RESET_EVENT,
  GLOW_STOP_CLICKED_EVENT,
  MESSAGE_DISLIKE_EVENT,
  MESSAGE_LIKE_EVENT,
  MESSAGE_SENT_EVENT,
  PROVIDER_SELECTED_EVENT,
} from '@/lib/constants/analyticsEvents'
import { formatConversationHistory } from '@/lib/conversations/formatConversationHistory'
import type { ChatRequestBrowserContext } from '@/lib/messaging/server/buildChatRequestBody'
import { track } from '@/lib/metrics/track'
import {
  type SearchActionStorage,
  searchActionsStorage,
} from '@/lib/search-actions/searchActionsStorage'
import { selectedTextStorage } from '@/lib/selected-text/selectedTextStorage'
import { sentry } from '@/lib/sentry/sentry'
import { stopAgentStorage } from '@/lib/stop-agent/stop-agent-storage'
import { selectedWorkspaceStorage } from '@/lib/workspace/workspace-storage'
import { resolveAgentServerUrlWithRetry } from '@/modules/browseros/agent-server-url.helpers'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import {
  fetchServerConversation,
  SERVER_CONVERSATIONS_QUERY_KEY,
} from '@/modules/conversations/conversations.hooks'
import { useChatRefs } from './chat-refs.hooks'
import {
  didStreamingTurnFinish,
  getPersistableMessages,
  shouldPersistHistory,
} from './chat-session-persistence'
import {
  prepareSidepanelSendMessagesRequest,
  toProviderOption,
} from './chat-session-request'
import {
  resolveRestoredChatTarget,
  restoreServerConversation,
} from './chat-session-restore'
import type { ChatMode } from './chat-types'
import { addContentFilterNotice } from './content-filter-notice'
import {
  conversationReconnectUrl,
  fetchConversationRunState,
} from './conversation-run-client'
import { useExecutionHistoryTracker } from './execution-history-tracker.hooks'
import { PanelConversationAttachment } from './panel-conversation-attachment'
import { takePendingPanelFiles } from './pending-panel-files'
import { toLlmProviderConfig } from './sidepanel-chat-targets'
import { stripImageToolOutputs } from './tool-output-strip'

// 获取最后一条消息文本
const getLastMessageText = (messages: UIMessage[]) => {
  // 末尾的消息
  const lastMessage = messages[messages.length - 1]
  if (!lastMessage) return ''
  // 只拼接文本片段
  return lastMessage.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

// 获取最近一条用户消息的文本
const getLastUserMessageText = (messages: UIMessage[]) => {
  // 索引从末尾向前移动
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      return getLastMessageText([messages[i]])
    }
  }
  return ''
}

// 获取最近一条用户消息的附件
const getLastUserMessageFiles = (messages: UIMessage[]) => {
  // 索引从末尾向前移动
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // 当前检查的消息
    const message = messages[index]
    if (message?.role === 'user') {
      // 仅保留附件片段
      return message.parts.filter((part) => part.type === 'file')
    }
  }
  return []
}

// 按回答 ID 提取回答和前一条提问的文本
const getResponseAndQueryFromMessageId = (
  // 待查找的消息列表
  messages: UIMessage[],
  // 被评价的回答 ID
  messageId: string,
) => {
  // 回答在列表中的位置
  const messageIndex = messages.findIndex((each) => each.id === messageId)
  // 被评价的回答
  const response = messages?.[messageIndex] ?? []
  // 回答之前的提问
  const query = messages?.[messageIndex - 1] ?? []
  // 以空行分隔的回答文本
  const responseText = response.parts
    .filter((each) => each.type === 'text')
    .map((each) => each.text)
    .join('\n\n')
  // 以换行分隔的提问文本
  const queryText = query.parts
    .filter((each) => each.type === 'text')
    .map((each) => each.text)
    .join('\n')

  return {
    responseText,
    queryText,
  }
}

// 支持的聊天入口
export type ChatOrigin = 'sidepanel' | 'newtab'

// 聊天会话的初始化选项
export interface ChatSessionOptions {
  // 打开聊天的界面
  origin?: ChatOrigin
}

// 新标签页专用的系统提示词
const NEWTAB_SYSTEM_PROMPT = `重要：用户正在新标签页中聊天。执行浏览器操作时，务必在新的标签页中打开内容，不要导航当前标签页。始终保持用户的新标签页可访问。`

// 按聊天入口拼接个性化提示词
const getUserSystemPrompt = (
  // 聊天入口
  origin: ChatOrigin | undefined,
  // 用户的个性化提示词
  personalization: string,
) =>
  origin === 'newtab'
    ? [personalization, NEWTAB_SYSTEM_PROMPT].filter(Boolean).join('\n\n')
    : personalization

// 汇总标签页和工具配置，生成请求上下文
const buildRequestBrowserContext = ({
  // 当前标签页
  activeTab,
  // 用户触发的聊天操作
  action,
  // 已启用的自定义 MCP 服务
  customMcpServers,
}: {
  activeTab?: chrome.tabs.Tab
  action?: ChatAction
  customMcpServers: {
    name: string
    url?: string
  }[]
}): ChatRequestBrowserContext | undefined => {
  // 随请求发送的浏览器上下文
  const browserContext: ChatRequestBrowserContext = {}

  if (activeTab) {
    browserContext.windowId = activeTab.windowId
    browserContext.activeTab = {
      id: activeTab.id,
      url: activeTab.url,
      title: activeTab.title,
    }
  }

  if (action?.tabs?.length) {
    // 提取操作所选标签页的基本信息
    browserContext.selectedTabs = action.tabs.map((tab) => ({
      id: tab.id,
      url: tab.url,
      title: tab.title,
    }))
  }

  if (customMcpServers.length) {
    browserContext.customMcpServers = customMcpServers
  }

  return Object.keys(browserContext).length ? browserContext : undefined
}

// 根据入口选项初始化并管理聊天会话
export const useChatSession = (options?: ChatSessionOptions) => {
  const {
    // 最新的模型提供商配置
    selectedLlmProviderRef,
    // 最新的聊天目标
    selectedChatTargetRef,
    // 已启用的自定义 MCP 服务
    enabledCustomServersRef,
    // 最新的个性化提示词
    personalizationRef,
    // 可用的聊天目标列表
    chatTargets,
    // 当前选中的聊天目标
    selectedChatTarget,
    // 切换聊天目标
    selectChatTarget,
    // 当前模型提供商
    selectedLlmProvider,
    // 聊天目标列表是否正在加载
    isLoadingProviders,
  } = useChatRefs()
  // 用于刷新会话列表的查询客户端
  const queryClient = useQueryClient()

  // 当前窗口的无痕状态及更新函数
  const [isIncognito, setIsIncognito] = useState(false)
  // 从宿主窗口读取无痕状态
  useEffect(() => {
    // 组件是否已卸载
    let cancelled = false
    // 读取完成后更新无痕状态
    isIncognitoWindow().then((incognito) => {
      if (!cancelled) setIsIncognito(incognito)
    })
    return () => {
      cancelled = true
    }
  }, [])
  // 是否允许保存历史
  const persistHistory = shouldPersistHistory(isIncognito)

  const {
    // Agent 服务地址
    baseUrl: agentServerUrl,
    // 服务地址是否正在加载
    isLoading: isLoadingAgentUrl,
    // 获取服务地址时的错误
    error: agentUrlError,
  } = useAgentServerUrl()

  // 当前 URL 查询参数及更新函数
  const [searchParams, setSearchParams] = useSearchParams()
  // 供异步回调使用的 URL 更新函数
  const setSearchParamsRef = useRef(setSearchParams)
  setSearchParamsRef.current = setSearchParams
  // URL 指定的历史会话 ID
  const conversationIdParam = searchParams.get('conversationId')
  // URL 是否要求恢复自动化运行
  const restoreAutomationRun = searchParams.get('run') === 'automation'
  // 恢复错误提示及更新函数
  const [restoreError, setRestoreError] = useState<string | null>(null)
  // 恢复重试次数及更新函数
  const [restoreAttempt, setRestoreAttempt] = useState(0)

  // 并行加载会话详情、模型配置和服务地址
  // 离开页面时取消请求并释放会话详情缓存
  const conversationQuery = useQuery({
    queryKey: [
      'server-conversation',
      conversationIdParam,
      restoreAttempt,
      restoreAutomationRun,
    ],
    // 优先读取自动化运行，找不到时读取历史会话
    queryFn: async ({ signal }) => {
      // 本次要恢复的会话 ID
      const id = conversationIdParam as string
      if (restoreAutomationRun) {
        // 查询自动化运行的 Agent 服务地址
        const serverUrl = await resolveAgentServerUrlWithRetry()
        // 自动化运行状态和消息，失败时回退到历史会话
        const run = await fetchConversationRunState(
          serverUrl,
          id,
          fetch,
          signal,
        ).catch(() => undefined)
        if (run) {
          return {
            conversation: {
              id: run.conversationId,
              targetType: 'browseros' as const,
              messages: run.messages,
            },
            run,
          }
        }
      }
      return { conversation: await fetchServerConversation(id, signal) }
    },
    enabled: !!conversationIdParam,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  // 已处理恢复的会话 ID 及更新函数
  const [restoredConversationId, setRestoredConversationId] = useState<
    string | null
  >(null)
  // URL 指定的会话是否仍待恢复
  const isRestoringConversation =
    !!conversationIdParam && restoredConversationId !== conversationIdParam

  // 请求的历史模式，普通会话由服务端保存，无痕会话不落盘
  const historyModeRef = useRef<'local' | 'cloud'>('cloud')
  // 将是否保存历史同步给请求回调
  useEffect(() => {
    historyModeRef.current = persistHistory ? 'local' : 'cloud'
  }, [persistHistory])

  // 供异步回调使用的服务地址
  const agentUrlRef = useRef(agentServerUrl)

  // 服务地址变化时更新引用
  useEffect(() => {
    agentUrlRef.current = agentServerUrl
  }, [agentServerUrl])

  // 服务可用且会话可以继续时允许发送
  const canSend =
    !isLoadingAgentUrl &&
    !agentUrlError &&
    !!agentServerUrl &&
    !isRestoringConversation &&
    !restoreError

  // 供界面选择的模型和智能体
  const providers: Provider[] = chatTargets.map(toProviderOption)

  // 用户选中的模式及更新函数
  const [selectedMode, setSelectedMode] = useState<ChatMode>('agent')
  // 实际聊天模式，侧边栏固定为智能体模式
  const mode: ChatMode =
    options?.origin === 'sidepanel' ? 'agent' : selectedMode
  // 切换模式，仅新标签页等非侧边栏入口可用
  const setMode = useCallback(
    (newMode: ChatMode) => {
      if (options?.origin !== 'sidepanel') {
        setSelectedMode(newMode)
      }
    },
    [options?.origin],
  )
  // 按消息文本记录关联操作及其更新函数
  const [textToAction, setTextToAction] = useState<Map<string, ChatAction>>(
    new Map(),
  )
  // 按消息 ID 记录点赞状态及其更新函数
  const [liked, setLiked] = useState<Record<string, boolean>>({})
  // 按消息 ID 记录点踩状态及其更新函数
  const [disliked, setDisliked] = useState<Record<string, boolean>>({})
  // 当前会话 ID 及更新函数
  const [conversationId, setConversationId] = useState(crypto.randomUUID())
  // 供异步回调使用的会话 ID
  const conversationIdRef = useRef(conversationId)
  // 供异步回调使用的会话选项
  const optionsRef = useRef(options)
  // 解析侧边栏所属标签页的 Promise
  const panelTabRef = useRef<Promise<number | undefined> | undefined>(undefined)
  // 侧边栏会话绑定管理器
  const attachmentRef = useRef<PanelConversationAttachment | undefined>(
    undefined,
  )
  // 当前界面发起流式请求的会话 ID
  const localStreamConversationRef = useRef<string | undefined>(undefined)
  // 当前界面发起的运行 ID
  const localStreamRunRef = useRef<string | undefined>(undefined)
  // 当前流式请求的 Promise
  const streamRequestRef = useRef<Promise<void> | undefined>(undefined)
  // 会话视图切换完成的 Promise
  const viewTransitionRef = useRef<Promise<void>>(Promise.resolve())
  // 按需解析并复用侧边栏所属标签页
  const owningTab = () => {
    panelTabRef.current ??= resolvePanelTabId()
    return panelTabRef.current
  }

  // 将最新会话选项同步给异步回调
  useEffect(() => {
    optionsRef.current = options
  }, [options])

  // 将当前会话 ID 同步给异步回调
  useEffect(() => {
    conversationIdRef.current = conversationId
  }, [conversationId])

  const {
    // 开始记录一次执行
    startTask: startExecutionTask,
    // 根据消息和状态同步执行记录
    syncFromMessages: syncExecutionHistory,
    // 结束执行并记录结果
    finishTask: finishExecutionTask,
  } = useExecutionHistoryTracker({ enabled: persistHistory })

  // 上报点赞并切换该消息的点赞状态
  const onClickLike = (messageId: string) => {
    // 点赞消息的回答和提问文本
    const { responseText, queryText } = getResponseAndQueryFromMessageId(
      messages,
      messageId,
    )

    track(MESSAGE_LIKE_EVENT, { responseText, queryText, messageId })

    // 反转该消息的点赞状态
    setLiked((prev) => ({
      ...prev,
      [messageId]: !prev[messageId],
    }))
  }

  // 上报点踩及留言，并切换点踩状态
  const onClickDislike = (messageId: string, comment?: string) => {
    // 点踩消息的回答和提问文本
    const { responseText, queryText } = getResponseAndQueryFromMessageId(
      messages,
      messageId,
    )

    track(MESSAGE_DISLIKE_EVENT, {
      responseText,
      queryText,
      messageId,
      comment,
    })

    // 反转该消息的点踩状态
    setDisliked((prev) => ({
      ...prev,
      [messageId]: !prev[messageId],
    }))
  }

  // 供请求回调使用的聊天模式
  const modeRef = useRef<ChatMode>(mode)
  // 供请求回调使用的消息操作映射
  const textToActionRef = useRef<Map<string, ChatAction>>(textToAction)
  // 用户选中的工作目录
  const workingDirRef = useRef<string | undefined>(undefined)
  // 按标签页 ID 保存的选中文本和来源
  const selectionMapRef = useRef<
    Record<string, { text: string; url: string; title: string }>
  >({})
  // 本轮已发送选中文本的标签页键
  const pendingSelectionTabKeyRef = useRef<string | null>(null)
  // 当前会话的最新消息列表
  const messagesRef = useRef<UIMessage[]>([])

  // 读取并监听各标签页的选中文本
  useEffect(() => {
    // 将存储字段转换为请求所需格式
    const toRef = (
      map: Record<string, { text: string; pageUrl: string; pageTitle: string }>,
    ) => {
      // 按标签页键保存的转换结果
      const result: Record<
        string,
        { text: string; url: string; title: string }
      > = {}
      // 逐个转换标签页键及其选区数据
      for (const [k, v] of Object.entries(map)) {
        result[k] = { text: v.text, url: v.pageUrl, title: v.pageTitle }
      }
      return result
    }
    // 读取初始选区
    selectedTextStorage.getValue().then((map) => {
      selectionMapRef.current = toRef(map)
    })
    // 订阅选区变化并保存取消订阅函数
    const unwatchText = selectedTextStorage.watch((map) => {
      selectionMapRef.current = toRef(map)
    })
    return () => unwatchText()
  }, [])

  // 读取并监听用户选中的工作目录
  useEffect(() => {
    // 从已保存的文件夹读取路径
    selectedWorkspaceStorage.getValue().then((folder) => {
      workingDirRef.current = folder?.path
    })

    // 订阅工作目录变化并保存取消订阅函数
    const unwatch = selectedWorkspaceStorage.watch((folder) => {
      workingDirRef.current = folder?.path
    })
    return () => unwatch()
  }, [])

  // 把模式和消息操作映射同步给请求回调
  useDeepCompareEffect(() => {
    modeRef.current = mode
    textToActionRef.current = textToAction
  }, [mode, textToAction])

  // 界面显示的目标，未选择时用列表首项
  const selectedProvider = selectedChatTarget
    ? toProviderOption(selectedChatTarget)
    : providers[0]

  // 供当前会话复用的聊天传输实例
  const transportRef = useRef<DefaultChatTransport<UIMessage> | null>(null)
  if (!transportRef.current) {
    transportRef.current = new DefaultChatTransport<UIMessage>({
      // 构造续接流的请求地址
      prepareReconnectToStreamRequest: async ({ body }) => {
        // 续接流所用的 Agent 服务地址
        const serverUrl = await resolveAgentServerUrlWithRetry()
        return {
          api: conversationReconnectUrl(
            serverUrl,
            typeof body?.conversationId === 'string'
              ? body.conversationId
              : conversationIdRef.current,
            typeof body?.runId === 'string' ? body.runId : undefined,
          ),
        }
      },
      // 构造发送消息的请求
      prepareSendMessagesRequest: async ({ messages }) => {
        // 本次请求使用的聊天目标
        const target = selectedChatTargetRef.current
        // 当前模型提供商作为后备，缺省时由服务端读取已保存的默认模型
        const fallbackProvider = selectedLlmProviderRef.current ?? undefined
        // 侧边栏使用其所属标签页，即使准备请求期间切换了标签页
        const tabId =
          optionsRef.current?.origin === 'newtab'
            ? undefined
            : await owningTab()
        // 本次操作所针对的标签页
        const activeTab =
          tabId !== undefined
            ? await chrome.tabs.get(tabId)
            : (
                await chrome.tabs.query({ active: true, currentWindow: true })
              )[0]
        // 目标标签页上的选中文本及来源
        const activeTabSelection = activeTab?.id
          ? (selectionMapRef.current[String(activeTab.id)] ?? null)
          : null
        // 发送时的聊天模式
        const currentMode = modeRef.current
        // 发送时已启用的自定义 MCP 服务
        const customMcpServers = enabledCustomServersRef.current
        // 最近一条用户消息的文本
        const lastUserMessage = getLastUserMessageText(messages)
        // 从文本和元数据读取技能引用
        const skillMentions = readMessageSkillMentions(
          lastUserMessage,
          messages.findLast(({ role }) => role === 'user')?.metadata,
        )
        // 最近一条用户消息关联的操作
        const action = textToActionRef.current.get(lastUserMessage)
        // 本次请求携带的浏览器上下文
        const requestBrowserContext = buildRequestBrowserContext({
          activeTab,
          action,
          customMcpServers,
        })

        // 本次请求使用的历史模式
        const historyMode = historyModeRef.current
        // 已同步的会话消息
        const previousMessages = messagesRef.current
        // cloud 模式随请求发送历史，本地模式由服务端从 SQLite 读取
        const history =
          historyMode === 'cloud' && previousMessages.length > 0
            ? formatConversationHistory(previousMessages)
            : undefined
        // 仅传递非空的历史记录
        const previousConversation = history?.length ? history : undefined

        // 本次请求使用的个性化系统提示词
        const userSystemPrompt = getUserSystemPrompt(
          optionsRef.current?.origin,
          personalizationRef.current,
        )
        // 不同聊天目标共用的请求字段
        const commonRequest = {
          conversationId: conversationIdRef.current,
          mode: currentMode,
          browserContext: requestBrowserContext,
          userSystemPrompt,
          userWorkingDir: workingDirRef.current,
          previousConversation,
          historyMode,
          skillMentions,
          // 将文件片段转成服务端所需的附件格式
          attachments: getLastUserMessageFiles(messages).map((file) => ({
            mediaType: file.mediaType,
            data: file.url,
            filename: file.filename,
          })),
        }

        // 待发送的最后一条消息文本
        const message = getLastMessageText(messages)

        // 根据目标生成的请求地址和请求体
        const result = await prepareSidepanelSendMessagesRequest({
          resolveAgentServerUrl: resolveAgentServerUrlWithRetry,
          target,
          fallbackProvider,
          message,
          ...commonRequest,
          selectedText: activeTabSelection?.text,
          selectedTextSource: activeTabSelection
            ? {
                url: activeTabSelection.url,
                title: activeTabSelection.title,
              }
            : undefined,
        })

        // 记住随消息发送选区的标签页，成功后清除其选区
        pendingSelectionTabKeyRef.current =
          activeTabSelection && activeTab?.id ? String(activeTab.id) : null

        return result
      },
    })
  }

  // 交给聊天 SDK 的传输实例
  const chatTransport = transportRef.current

  const {
    // 当前会话的消息列表
    messages,
    // SDK 提供的底层发送函数
    sendMessage: baseSendMessage,
    // 替换 SDK 中的消息列表
    setMessages,
    // 聊天请求与响应的状态
    status,
    // 断开当前视图的响应流
    stop: detachStream,
    // 续接已有运行的响应流
    resumeStream,
    // 聊天请求或响应错误
    error: chatError,
    // 重新生成最近一轮回答
    regenerate,
  } = useChat({
    transport: chatTransport,
    // 处理响应流错误
    onError: () => {
      // 只重新挂载失败的镜像流，保留本地发送失败的消息供用户重试
      if (!localStreamConversationRef.current) attachmentRef.current?.retry()
    },
    // 处理响应结束并记录执行结果
    onFinish: async ({ message, messages, isAbort, isError, finishReason }) => {
      // 补充内容过滤提示后的消息列表
      const nextMessages = addContentFilterNotice(
        messages,
        message,
        finishReason,
      )
      if (nextMessages !== messages) {
        setMessages(nextMessages)
      }
      // 本轮最终用于记录的回答
      const responseMessage =
        nextMessages.find((each) => each.id === message.id) ?? message
      await finishExecutionTask({
        responseText: getLastMessageText([responseMessage]),
        isAbort,
        isError,
      })
    },
  })

  // 断开视图并等待旧流释放
  const detachView = useCallback(async () => {
    await detachStream()
    // 等旧流结束，防止它的结束回调改写新会话
    await streamRequestRef.current?.catch(() => undefined)
  }, [detachStream])

  // 离开新标签页会话时断开视图，服务端继续运行
  useEffect(() => {
    if (options?.origin !== 'newtab') return
    return () => {
      void detachView()
    }
  }, [detachView, options?.origin])

  // 断开当前视图并通知服务端终止运行
  const stop = useCallback(async () => {
    // 本次停止的会话 ID
    const stoppedConversationId = conversationIdRef.current
    // 等待视图断开的 Promise
    const detaching = detachView()
    try {
      // 停止请求使用的 Agent 服务地址
      const serverUrl =
        agentUrlRef.current ?? (await resolveAgentServerUrlWithRetry())
      // 服务端返回的停止结果
      const response = await fetch(
        `${serverUrl}/chat/${encodeURIComponent(stoppedConversationId)}/stop`,
        { method: 'POST' },
      )
      if (!response.ok) {
        throw new Error(`Conversation stop failed (${response.status})`)
      }
    } catch (error) {
      // 记录发送停止请求时的错误
      sentry.captureException(error, {
        extra: {
          conversationId: conversationIdRef.current,
          operation: 'stop-server-conversation',
        },
      })
    } finally {
      await detaching
    }
  }, [detachView])

  // 跟踪侧边栏所属标签页的会话绑定
  useEffect(() => {
    if (optionsRef.current?.origin === 'newtab') return
    // 侧边栏监听是否已清理
    let cancelled = false
    // 当前侧边栏所属的标签页 ID
    let tabId: number | undefined
    // 监听到的最新会话绑定
    let latestViews:
      | Awaited<ReturnType<typeof conversationPanelViewsStorage.getValue>>
      | undefined
    // 负责挂载、清理及续接会话的管理器
    const attachment = new PanelConversationAttachment({
      // 获取会话运行状态，最多等待十秒
      load: async (id, signal) =>
        fetchConversationRunState(
          agentUrlRef.current ?? (await resolveAgentServerUrlWithRetry()),
          id,
          fetch,
          AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        ),
      // 确认运行是否由当前侧边栏发起
      ownsLocalStream: (id, runId) => {
        if (localStreamConversationRef.current !== id) return false
        localStreamRunRef.current ??= runId
        return localStreamRunRef.current === runId
      },
      // 切换到指定会话并续接正在运行的流
      attach: async (state, isCurrent) => {
        await detachView()
        if (!isCurrent()) return
        // 将要挂载的会话 ID
        const id = state.conversationId as ReturnType<typeof crypto.randomUUID>
        conversationIdRef.current = id
        messagesRef.current = state.messages
        setConversationId(id)
        setMessages(state.messages)
        setSearchParamsRef.current({}, { replace: true })
        if (state.status === 'running') {
          streamRequestRef.current = resumeStream({
            body: {
              conversationId: state.conversationId,
              runId: state.runId,
            },
          })
        }
      },
      // 清空当前绑定的会话视图
      clear: (id) => {
        if (conversationIdRef.current !== id) return
        // 替换旧会话的新 ID
        const nextId = crypto.randomUUID()
        conversationIdRef.current = nextId
        // 等待旧流结束，确认会话未再切换后清空消息
        viewTransitionRef.current = detachView().then(() => {
          if (conversationIdRef.current !== nextId) return
          messagesRef.current = []
          setMessages([])
          setConversationId(nextId)
        })
      },
      // 上报绑定会话时的错误
      reportError: (error) =>
        sentry.captureException(error, {
          extra: { operation: 'attach-panel-conversation' },
        }),
    })
    attachmentRef.current = attachment
    // 订阅标签页会话绑定变化并保存取消订阅函数
    const unwatch = conversationPanelViewsStorage.watch((views) => {
      latestViews = views
      if (tabId !== undefined)
        attachment.update(conversationForTab(views, tabId))
    })
    // 读取侧边栏初始绑定，优先使用订阅收到的更新
    void (async () => {
      panelTabRef.current ??= resolvePanelTabId()
      tabId = await panelTabRef.current
      // 存储中的标签页会话绑定
      const views = await conversationPanelViewsStorage.getValue()
      if (!cancelled)
        attachment.update(conversationForTab(latestViews ?? views, tabId))
    })().catch((error) => sentry.captureException(error))
    // 退出时取消监听并断开视图
    return () => {
      cancelled = true
      attachment.dispose()
      if (attachmentRef.current === attachment)
        attachmentRef.current = undefined
      unwatch()
      void detachView()
    }
  }, [detachView, resumeStream, setMessages])

  // 流式响应结束后清理空消息和旧截图，避免渲染进程内存耗尽（#1972）
  useEffect(() => {
    if (status === 'streaming') return
    // 去掉空消息，避免下次发送时校验失败
    const nonEmpty = messages.some((m) => !m.parts?.length)
      ? messages.filter((m) => m.parts?.length > 0)
      : messages
    // 移除旧消息的截图，保留最后一条消息
    const cleaned = stripImageToolOutputs(nonEmpty, { keepLastMessage: true })
    if (cleaned !== messages) setMessages(cleaned)
  }, [messages, status, setMessages])

  // 新标签页保留会话 URL 供刷新和返回使用，侧边栏使用临时参数
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅在路由、加载状态或重试变化时重新恢复
  useEffect(() => {
    if (!conversationIdParam) return
    if (restoredConversationId === conversationIdParam) return

    if (isLoadingProviders || isLoadingAgentUrl || conversationQuery.isPending)
      return
    // 当前恢复请求是否已取消
    let cancelled = false
    setRestoreError(null)
    void restoreServerConversation({
      conversationId: conversationIdParam,
      // 断开旧视图并读取已查询的会话
      fetchConversation: async () => {
        await detachView()
        if (conversationQuery.isError) throw conversationQuery.error
        return conversationQuery.data?.conversation ?? null
      },
      // 检查恢复是否仍有效
      isCancelled: () => cancelled,
      // 恢复历史消息和聊天目标，必要时续接运行
      onRestore: async (conversation) => {
        // 先恢复原智能体，ACP 通过会话和智能体共同识别上下文
        const target = resolveRestoredChatTarget(
          conversation,
          chatTargets,
          selectedChatTargetRef.current,
        )
        if (
          options?.origin === 'newtab' &&
          target &&
          (target.id !== selectedChatTargetRef.current?.id ||
            target.kind !== selectedChatTargetRef.current?.kind)
        ) {
          await selectChatTarget(target)
        }
        if (cancelled) return
        // 恢复出的会话 ID
        const id = conversation.id as ReturnType<typeof crypto.randomUUID>
        conversationIdRef.current = id
        // 加载前清理历史截图，减少渲染和内存开销
        const restoredMessages = stripImageToolOutputs(conversation.messages, {
          keepLastMessage: true,
        })
        messagesRef.current = restoredMessages
        setConversationId(id)
        setMessages(restoredMessages)
        if (options?.origin === 'newtab' && !target)
          setRestoreError(
            'The agent used for this conversation is no longer available. Restore it in Settings to continue.',
          )
        // 历史会话关联的自动化运行
        const run = conversationQuery.data?.run
        if (run?.status === 'running') {
          streamRequestRef.current = resumeStream({
            body: { conversationId: run.conversationId, runId: run.runId },
          })
        } else if (run?.status === 'failed') {
          setRestoreError('自动化任务执行失败。')
        }
      },
      // 新标签页中提示会话不存在
      onMissing: () => {
        if (options?.origin === 'newtab')
          setRestoreError(
            'This conversation is no longer available. Choose another conversation or start a new one.',
          )
      },
      // 提示恢复失败并上报错误
      onError: (error) => {
        if (options?.origin === 'newtab')
          setRestoreError('无法打开此对话，请重试。')
        sentry.captureException(error, {
          extra: { conversationId: conversationIdParam },
        })
      },
      // 标记恢复完成，侧边栏清除路由参数
      onSettled: () => {
        setRestoredConversationId(conversationIdParam)
        if (options?.origin !== 'newtab') setSearchParams({}, { replace: true })
      },
    })
    // 路由变化或卸载时取消本次恢复
    return () => {
      cancelled = true
    }
  }, [
    conversationIdParam,
    isLoadingProviders,
    isLoadingAgentUrl,
    restoreAttempt,
    conversationQuery.isPending,
    conversationQuery.data,
    conversationQuery.error,
  ])

  // 同步最新消息和执行历史
  useEffect(() => {
    messagesRef.current = messages
    syncExecutionHistory(messages, status)
  }, [messages, status, syncExecutionHistory])

  // 上一次的聊天状态，用于识别本轮结束
  const previousStatusRef = useRef(status)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅在聊天状态变化时判断本轮是否结束
  useEffect(() => {
    // 是否刚从本轮发送或流式状态退出
    const justFinished = didStreamingTurnFinish(
      previousStatusRef.current,
      status,
    )
    previousStatusRef.current = status

    if (!justFinished) return

    // 本轮发送过选区的标签页键，成功后清除该选区
    const tabKey = pendingSelectionTabKeyRef.current
    if (status === 'ready' && tabKey) {
      pendingSelectionTabKeyRef.current = null
      delete selectionMapRef.current[tabKey]
      // 从存储中移除该标签页的选区
      selectedTextStorage.getValue().then((map) => {
        if (map[tabKey]) {
          // 被移除的选区及其余标签页的选区
          const { [tabKey]: _, ...rest } = map
          selectedTextStorage.setValue(rest)
        }
      })
    }

    // 筛出的可持久化消息
    const messagesToSave = getPersistableMessages(messages)
    if (messagesToSave.length === 0) return

    // 服务端保存历史，客户端只刷新历史会话列表
    if (persistHistory)
      void queryClient.invalidateQueries({
        queryKey: [SERVER_CONVERSATIONS_QUERY_KEY],
      })
  }, [status])

  // 等待服务地址就绪的一条消息
  const pendingMessageRef = useRef<{
    text: string
    action?: ChatAction
    files?: FileUIPart[]
    skillMentions?: SkillMention[]
  } | null>(null)

  // 上报发送时所用的聊天目标和模式
  const trackMessageSent = useCallback(() => {
    // 发送时选中的聊天目标
    const target = selectedChatTargetRef.current
    // 聊天目标对应的模型提供商配置
    const llmTargetProvider = toLlmProviderConfig(target)
    // 聊天目标对应的 ACP 智能体
    const agentTarget = target?.kind === 'acp' ? target : undefined
    track(MESSAGE_SENT_EVENT, {
      mode,
      provider_id:
        agentTarget?.agentId ??
        llmTargetProvider?.id ??
        selectedLlmProvider?.id,
      provider_type: agentTarget ? 'acp' : llmTargetProvider?.type,
      agent_id: agentTarget?.agentId,
      adapter: agentTarget?.agentType,
      model:
        agentTarget?.modelId ??
        llmTargetProvider?.modelId ??
        selectedLlmProvider?.modelId,
    })
  }, [mode, selectedChatTargetRef, selectedLlmProvider])

  // 统一管理本地发送和重试的流，便于侧边栏识别本地运行
  const runLocalRequest = useCallback((request: () => Promise<void>) => {
    // 发起请求时的会话 ID
    const id = conversationIdRef.current
    // 视图切换完成后才为原会话发起请求
    return viewTransitionRef.current.then(async () => {
      if (conversationIdRef.current !== id) return
      localStreamConversationRef.current = id
      localStreamRunRef.current = undefined
      attachmentRef.current?.beginLocalTurn(id)
      // 本次发送或重试的请求 Promise
      const pending = request()
      streamRequestRef.current = pending
      try {
        await pending
      } finally {
        if (streamRequestRef.current === pending)
          localStreamConversationRef.current = undefined
      }
    })
  }, [])

  // 发送消息，同时上报埋点并开始记录执行
  const dispatchMessage = useCallback(
    (text: string, files?: FileUIPart[], skillMentions?: SkillMention[]) => {
      void runLocalRequest(() => {
        trackMessageSent()
        startExecutionTask({
          conversationId: conversationIdRef.current,
          promptText: text,
        })
        return baseSendMessage({
          text,
          files,
          ...(skillMentions?.length ? { metadata: { skillMentions } } : {}),
        })
      }).catch((error) => sentry.captureException(error))
    },
    [baseSendMessage, runLocalRequest, startExecutionTask, trackMessageSent],
  )

  // 服务地址可用后补发暂存消息
  useEffect(() => {
    if (agentServerUrl && pendingMessageRef.current) {
      // 准备补发的消息
      const pending = pendingMessageRef.current
      pendingMessageRef.current = null
      // 补发消息关联的操作
      const { action } = pending
      if (action) {
        setTextToAction((prev) => {
          // 更新后用于补发的消息操作映射
          const next = new Map(prev)
          next.set(pending.text, action)
          return next
        })
      }
      dispatchMessage(pending.text, pending.files, pending.skillMentions)
    }
  }, [agentServerUrl, dispatchMessage])

  // 发送消息，服务地址未就绪时先暂存
  const sendMessage = async (params: {
    text: string
    action?: ChatAction
    files?: FileUIPart[]
    skillMentions?: SkillMention[]
  }) => {
    if (isRestoringConversation || restoreError) return
    if (selectedChatTargetRef.current?.kind !== 'acp') {
      if (containsRetiredFinanceCredentials(params.text)) {
        toast.error(retiredFinanceCredentialsNotice)
        return
      }
      if (params.action?.type === 'browseros') {
        params = {
          ...params,
          action: { ...params.action, message: params.text },
        }
      }
    }
    if (!agentUrlRef.current) {
      pendingMessageRef.current = params
      return
    }

    if (params.action) {
      // 本条消息关联的聊天操作
      const action = params.action
      setTextToAction((prev) => {
        // 加入本条消息后的操作映射
        const next = new Map(prev)
        next.set(params.text, action)
        return next
      })
    }
    dispatchMessage(params.text, params.files, params.skillMentions)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: 交接监听只在挂载时注册
  useEffect(() => {
    if (optionsRef.current?.origin !== 'sidepanel') return
    // 侧边栏交接监听是否仍有效
    let active = true
    // 最近处理过的附件令牌
    let lastAttachmentToken: string | undefined

    // 接收发给当前侧边栏的操作和附件
    const deliver = async (
      // 待接收的消息交接数据
      action: SearchActionStorage,
      // 附件读取失败时是否提示
      reportFailure: boolean,
    ) => {
      if (action.tabId !== undefined && action.tabId !== (await owningTab()))
        return
      if (!active) return

      // 通过令牌取回的附件列表
      let files: FileUIPart[] | undefined
      if (action.attachmentToken) {
        if (action.attachmentToken === lastAttachmentToken) return
        lastAttachmentToken = action.attachmentToken
        files = await takePendingPanelFiles(action.attachmentToken).catch(
          () => undefined,
        )
        if (!files?.length) {
          if (reportFailure && active)
            toast.error('附件未能送达，请重新选择文件后发送。')
          return
        }
      }
      if (!active) return
      await sendMessage({
        text: action.query,
        action: action.action,
        skillMentions: action.skillMentions,
        files,
      })
    }

    // 订阅新交接消息并保存取消订阅函数
    const unwatch = searchActionsStorage.watch((action) => {
      if (action)
        void deliver(action, true).catch(() => {
          if (active) toast.error('无法接收侧边栏消息，请重试。')
        })
    })
    // 补读侧边栏打开前已发布的附件交接
    void searchActionsStorage
      .getValue()
      .then((action) => {
        if (action?.attachmentToken) return deliver(action, false)
      })
      .catch(() => {})
    // 卸载时让待处理的交接失效并取消监听
    return () => {
      active = false
      unwatch()
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 停止信号监听只在挂载时注册
  useEffect(() => {
    // 订阅停止信号并保存取消订阅函数
    const unwatch = stopAgentStorage.watch((signal) => {
      if (signal && signal.conversationId === conversationIdRef.current) {
        stop()
        track(GLOW_STOP_CLICKED_EVENT)
        stopAgentStorage.setValue(null)
      }
    })
    return () => unwatch()
  }, [])

  // 请求服务端清理指定会话
  const discardServerSession = useCallback((conversationId: string) => {
    // 清理请求使用的 Agent 服务地址
    const serverUrl = agentUrlRef.current
    if (!serverUrl) return
    void fetch(`${serverUrl}/chat/${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
      keepalive: true,
    })
      // 检查清理结果，会话已不存在也视为成功
      .then((response) => {
        if (!response.ok && response.status !== 404) {
          throw new Error(`Session cleanup failed (${response.status})`)
        }
      })
      // 记录清理会话失败的原因
      .catch((error) => {
        sentry.captureException(error, {
          extra: { conversationId },
        })
      })
  }, [])

  // 清理旧会话并初始化空白会话
  const resetConversationState = () => {
    // 需要清理的旧会话 ID
    const previousConversationId = conversationIdRef.current
    attachmentRef.current?.retire(previousConversationId)
    pendingMessageRef.current = null
    localStreamConversationRef.current = undefined
    discardServerSession(previousConversationId)
    // 为新会话生成的 ID
    const nextId = crypto.randomUUID()
    conversationIdRef.current = nextId
    // 旧流退出后安装空白会话
    viewTransitionRef.current = detachView().then(() => {
      if (conversationIdRef.current !== nextId) return
      messagesRef.current = []
      setConversationId(nextId)
      setMessages([])
    })
    setTextToAction(new Map())
    setLiked({})
    setDisliked({})
    setRestoredConversationId(null)
    setRestoreError(null)
    // 清除恢复参数，避免旧请求覆盖新会话
    setSearchParams({}, { replace: true })
  }

  // 切换聊天目标，已有消息时按需重置会话
  const handleSelectProvider = (provider: Provider) => {
    // 界面选项对应的实际聊天目标
    const target = chatTargets.find(
      (candidate) =>
        candidate.id === provider.id && candidate.kind === provider.kind,
    )
    if (!target) return

    // 切换前的聊天目标
    const previousTarget = selectedChatTargetRef.current
    track(PROVIDER_SELECTED_EVENT, {
      provider_id: target.id,
      provider_type: target.kind === 'acp' ? 'acp' : target.type,
      model_id:
        target.kind === 'acp' ? target.modelId : target.provider.modelId,
      agent_id: target.kind === 'acp' ? target.agentId : undefined,
      adapter: target.kind === 'acp' ? target.agentType : undefined,
    })

    // 应用选择并记录保存失败的原因
    void selectChatTarget(target).catch((error) => {
      sentry.captureException(error, {
        extra: {
          message: 'Failed to persist sidepanel chat target selection',
          targetId: target.id,
          targetKind: target.kind,
        },
      })
    })

    if (
      previousTarget &&
      (previousTarget.kind !== target.kind ||
        previousTarget.id !== target.id) &&
      messagesRef.current.length > 0
    ) {
      resetConversationState()
    }
  }

  // 按用户消息文本查找关联操作
  const getActionForMessage = (message: UIMessage) => {
    if (message.role !== 'user') return undefined
    // 从用户消息中提取的文本
    const text = message.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('')
    return textToAction.get(text)
  }

  // 上报重置操作并开启新会话
  const resetConversation = () => {
    track(CONVERSATION_RESET_EVENT, { message_count: messages.length })
    resetConversationState()
  }

  return {
    mode,
    setMode,
    messages,
    sendMessage,
    status,
    stop,
    providers,
    selectedProvider,
    // 聊天目标列表或服务地址是否仍在加载
    isLoading: isLoadingProviders || isLoadingAgentUrl,
    canSend,
    // 保留给调用方的同步状态
    isSyncing: false,
    isIncognito,
    isRestoringConversation,
    restoreError,
    // 重新发起历史会话恢复
    retryRestoreConversation: () => {
      setRestoredConversationId(null)
      setRestoreAttempt((value) => value + 1)
    },
    agentUrlError,
    chatError,
    // 重新生成最近一轮回答
    retryLastTurn: () => runLocalRequest(() => regenerate()),
    handleSelectProvider,
    getActionForMessage,
    resetConversation,
    liked,
    onClickLike,
    disliked,
    onClickDislike,
    conversationId,
  }
}
