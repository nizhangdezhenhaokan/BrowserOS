import { Sparkles } from 'lucide-react'
import type { FC } from 'react'
import { cn } from '@/lib/utils'
import type { ChatMode } from '@/modules/chat/chat-types'

export interface ChatEmptyStateProps {
  mode: ChatMode
  mounted: boolean
}

export const ChatEmptyState: FC<ChatEmptyStateProps> = ({ mode, mounted }) => (
  <div
    className={cn(
      'm-0! flex min-h-full w-full shrink-0 flex-col items-center justify-center gap-4 py-4 text-center opacity-0 transition-all duration-700',
      mounted ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0',
    )}
  >
    <div className="mb-2 flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/50">
      <Sparkles className="h-7 w-7 text-[var(--accent-orange)]" />
    </div>
    <div>
      <h2 className="mb-1 font-semibold text-lg">
        {mode === 'chat' ? '与当前页面对话' : '智能体为你服务'}
      </h2>
      <p className="max-w-[230px] text-muted-foreground text-xs">
        {mode === 'chat'
          ? '你可以询问当前页面内容，也可以咨询其他问题'
          : '让 AI 帮你浏览网页并自动执行任务'}
      </p>
    </div>
  </div>
)
