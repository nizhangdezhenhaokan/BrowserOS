import { createContext, type FC, type ReactNode, useContext } from 'react'
import { type ChatSessionOptions, useChatSession } from './chat-session.hooks'

// 定义上下文数据类型
type ChatSessionContextValue = ReturnType<typeof useChatSession>

// 创建上下文对象
const ChatSessionContext = createContext<ChatSessionContextValue | null>(null)

// 聊天会话提供者提供聊天会话上下文
export const ChatSessionProvider: FC<
  { children: ReactNode } & ChatSessionOptions
> = ({ children, ...options }) => {
  const session = useChatSession(options)
  return (
    <ChatSessionContext.Provider value={session}>
      {children}
    </ChatSessionContext.Provider>
  )
}

// 获取聊天会话上下文
export const useChatSessionContext = () => {
  const context = useContext(ChatSessionContext)
  if (!context) {
    throw new Error(
      'useChatSessionContext must be used within a ChatSessionProvider',
    )
  }
  return context
}
