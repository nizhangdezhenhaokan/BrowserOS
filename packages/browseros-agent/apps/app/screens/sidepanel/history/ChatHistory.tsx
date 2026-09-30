import type { FC } from 'react'
import { LocalChatHistory } from './local/LocalChatHistory'

export const ChatHistory: FC = () => {
  return (
    <main className="mt-4 flex h-full flex-1 flex-col overflow-y-auto">
      <LocalChatHistory />
    </main>
  )
}
