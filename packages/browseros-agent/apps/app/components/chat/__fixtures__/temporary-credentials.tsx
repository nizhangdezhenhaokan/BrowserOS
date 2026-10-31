import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TemporaryCredentialsPrompt } from '../TemporaryCredentialsPrompt'

const conversationId = new URLSearchParams(location.search).get(
  'conversationId',
)
const container = document.getElementById('root')
if (!conversationId || !container) throw new Error('Invalid test fixture')
function Fixture({ conversationId }: { conversationId: string }) {
  const [visibleConversation, setVisibleConversation] = useState(conversationId)
  const [otherConversation] = useState(() => crypto.randomUUID())
  return (
    <div className="flex h-dvh flex-col bg-background p-4 text-foreground">
      <main className="min-h-0 flex-1 overflow-auto">
        <h1 className="mb-4 font-semibold">GensideAI</h1>
        <p className="mb-4 text-sm">
          任务正在等待输入账号和密码，仍可查看对话内容。
        </p>
        <button
          id="fixture-transcript"
          type="button"
          onClick={(event) => {
            event.currentTarget.dataset.clicked = 'true'
          }}
        >
          查看对话记录
        </button>
        <button
          id="fixture-switch"
          type="button"
          className="ml-4"
          onClick={() =>
            setVisibleConversation((current) =>
              current === conversationId ? otherConversation : conversationId,
            )
          }
        >
          切换对话
        </button>
      </main>
      <footer>
        <div className="p-3">
          <div className="@container" data-fixture-composer>
            <TemporaryCredentialsPrompt
              conversationId={visibleConversation}
              active
            />
            <form data-chat-input onSubmit={(event) => event.preventDefault()}>
              <textarea
                id="fixture-chat-input"
                aria-label="聊天输入框"
                placeholder="输入任务指令…"
                className="w-full rounded-xl border p-3 text-sm"
                rows={1}
              />
            </form>
          </div>
        </div>
      </footer>
    </div>
  )
}

createRoot(container).render(<Fixture conversationId={conversationId} />)
