/**
 * 在底层聊天会话能力的基础上，封装输入框管理、标签页选择、消息发送、模式切换、停止生成等用户交互操作。
 */

import { useEffect, useState } from 'react'
import { createBrowserOSAction } from '@/lib/chat-actions/types'
import { track } from '@/lib/metrics/track'
import { useChatSessionContext } from '@/modules/chat/chat-session-context'
import type { ChatMode } from '@/modules/chat/chat-types'

export interface ChatActionsConfig {
  /** 配置接口 */
  events: {
    modeChanged: string
    stopClicked: string
    tabToggled: string
    tabRemoved: string
    aiTriggered: string
  }
  /** 控制是否在初始化时自动关联当前浏览器标签页 */
  autoAttachActiveTab?: boolean
}

export function useChatActions(config: ChatActionsConfig) {
  // 获取 session
  const session = useChatSessionContext()
  // 解构 session
  const { mode, setMode, sendMessage, stop, messages } = session

  // 初始化局部状态
  const [input, setInput] = useState('')
  const [attachedTabs, setAttachedTabs] = useState<chrome.tabs.Tab[]>([])
  const [mounted, setMounted] = useState(false)

  // 初始化挂载状态
  useEffect(() => {
    setMounted(true)
  }, [])

  // 自动关联当前标签页
  useEffect(() => {
    if (!config.autoAttachActiveTab) return
    ;(async () => {
      const currentTab = (
        await chrome.tabs.query({ active: true, currentWindow: true })
      ).filter((tab) => tab.url?.startsWith('http'))
      setAttachedTabs(currentTab)
    })()
  }, [config.autoAttachActiveTab])

  // 切换聊天模式
  const handleModeChange = (newMode: ChatMode) => {
    track(config.events.modeChanged, { from: mode, to: newMode })
    setMode(newMode)
  }

  // 停止生成
  const handleStop = () => {
    track(config.events.stopClicked)
    stop()
  }

  // 切换标签页选中状态
  const toggleTabSelection = (tab: chrome.tabs.Tab) => {
    setAttachedTabs((prev) => {
      const isSelected = prev.some((t) => t.id === tab.id)
      track(config.events.tabToggled, {
        action: isSelected ? 'removed' : 'added',
      })
      if (isSelected) {
        return prev.filter((t) => t.id !== tab.id)
      }
      return [...prev, tab]
    })
  }

  // 移除标签页
  const removeTab = (tabId?: number) => {
    track(config.events.tabRemoved)
    setAttachedTabs((prev) => prev.filter((t) => t.id !== tabId))
  }

  // 构造并发送消息
  const executeMessage = (customMessageText?: string) => {
    const messageText = customMessageText ? customMessageText : input.trim()
    if (!messageText) return

    if (attachedTabs.length) {
      const action = createBrowserOSAction({
        mode,
        message: messageText,
        tabs: attachedTabs,
      })
      sendMessage({ text: messageText, action })
    } else {
      sendMessage({ text: messageText })
    }
    setInput('')
    setAttachedTabs([])
  }

  // 处理表单提交
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (messages.length === 0) {
      track(config.events.aiTriggered, {
        mode,
        tabs_count: attachedTabs.length,
      })
    }
    executeMessage()
  }

  const { stop: _stop, ...restSession } = session

  // 对外提供状态和操作方法
  return {
    ...restSession,
    input,
    setInput,
    attachedTabs,
    setAttachedTabs,
    mounted,
    handleModeChange,
    handleStop,
    toggleTabSelection,
    removeTab,
    executeMessage,
    handleSubmit,
  }
}
