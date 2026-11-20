import { Menu } from 'lucide-react'
import type { FC } from 'react'
import { useCallback, useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { AppSidebar } from '@/components/sidebar/AppSidebar'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { useIsMobile } from '@/hooks/use-mobile'
import { RpcClientProvider } from '@/lib/rpc/RpcClientProvider'
import { getPageShortcut } from '@/lib/shortcuts/page-shortcuts'
import { cn } from '@/lib/utils'
import { ActiveConversationProvider } from '@/modules/conversations/active-conversation-context'

const SidebarLayoutContent: FC = () => {
  const location = useLocation()
  const navigate = useNavigate()
  // 首页和聊天页都自行安排输入区，不能再叠加通用页面的上下内边距。
  const isFullHeightPage =
    location.pathname === '/home' || location.pathname === '/home/chat'
  const isMobile = useIsMobile()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [newConversationKey, setNewConversationKey] = useState(0)
  const [historyFocusRequest, setHistoryFocusRequest] = useState(0)

  // 按钮与快捷键共用新建入口；重置挂载键，确保首页已有草稿也能清空。
  const handleNewConversation = useCallback(() => {
    setMobileOpen(false)
    setNewConversationKey((value) => value + 1)
    navigate('/home')
  }, [navigate])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const action = getPageShortcut(event)
      if (
        !action ||
        document.querySelector(
          '[role="dialog"][data-state="open"]:not([data-app-navigation]), [role="alertdialog"][data-state="open"]',
        )
      ) {
        return
      }
      event.preventDefault()
      if (event.repeat) return
      if (action === 'new-conversation') {
        handleNewConversation()
      } else if (action === 'search-history') {
        if (isMobile) setMobileOpen(true)
        setHistoryFocusRequest((value) => value + 1)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isMobile, handleNewConversation])

  useEffect(() => {
    if (location.state?.expandSidebar !== true) return
    // 兼容设置页传入的旧展开请求；侧栏已固定展开，只需消费一次性状态。
    const { expandSidebar: _expandSidebar, ...state } = location.state
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state,
    })
  }, [location, navigate])

  useEffect(() => {
    setMobileOpen(false)
  }, [])

  if (isMobile) {
    return (
      <RpcClientProvider>
        <div
          className={cn(
            'flex flex-col bg-background',
            isFullHeightPage ? 'h-dvh' : 'min-h-screen',
          )}
        >
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
            <Button
              variant="ghost"
              size="icon"
              className="-ml-1 size-7"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="size-4" />
            </Button>
            <span className="font-semibold">GensideAI</span>
          </header>
          <main
            className={
              isFullHeightPage
                ? 'relative min-h-0 flex-1 overflow-hidden'
                : 'flex-1 overflow-y-auto'
            }
          >
            <div
              className={
                isFullHeightPage
                  ? 'relative h-full'
                  : 'mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8'
              }
            >
              <Outlet key={newConversationKey} />
            </div>
          </main>
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent side="left" className="w-72 p-0" data-app-navigation>
              <AppSidebar
                onNavigate={() => setMobileOpen(false)}
                onNewConversation={handleNewConversation}
                historyFocusRequest={historyFocusRequest}
              />
            </SheetContent>
          </Sheet>
        </div>
      </RpcClientProvider>
    )
  }

  return (
    <RpcClientProvider>
      <div className="relative min-h-screen bg-background pl-64">
        <aside
          id="app-sidebar"
          aria-label="导航侧边栏"
          className="fixed inset-y-0 left-0 z-40"
        >
          <AppSidebar
            onNewConversation={handleNewConversation}
            historyFocusRequest={historyFocusRequest}
          />
        </aside>

        {/* 切换路由只调整容器样式，保持 Outlet 层级稳定，避免额外重建布局。 */}
        <main
          className={
            isFullHeightPage
              ? 'relative h-dvh overflow-hidden'
              : 'min-h-screen overflow-y-auto'
          }
        >
          <div
            className={
              isFullHeightPage
                ? 'relative h-full'
                : 'mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8'
            }
          >
            <Outlet key={newConversationKey} />
          </div>
        </main>
      </div>
    </RpcClientProvider>
  )
}

export const SidebarLayout: FC = () => (
  <ActiveConversationProvider>
    <SidebarLayoutContent />
  </ActiveConversationProvider>
)
