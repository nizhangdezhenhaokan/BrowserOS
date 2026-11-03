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
import { ShortcutsDialog } from '@/screens/newtab/index/ShortcutsDialog'

const SidebarLayoutContent: FC = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const isChatPage = location.pathname === '/home/chat'
  const isMobile = useIsMobile()
  const [sidebarOpen, setSidebarOpen] = useState(
    () =>
      location.pathname === '/home' || location.state?.expandSidebar === true,
  )
  const [mobileOpen, setMobileOpen] = useState(false)
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false)
  const [newConversationKey, setNewConversationKey] = useState(0)
  const [historyFocusRequest, setHistoryFocusRequest] = useState(0)

  useEffect(() => {
    if (location.pathname === '/home') setSidebarOpen(true)
  }, [location.pathname])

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
        setMobileOpen(false)
        setNewConversationKey((value) => value + 1)
        navigate('/home')
      } else if (action === 'search-history') {
        if (isMobile) setMobileOpen(true)
        else setSidebarOpen(true)
        setHistoryFocusRequest((value) => value + 1)
      } else if (isMobile) {
        setMobileOpen((value) => !value)
      } else {
        setSidebarOpen((value) => !value)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isMobile, navigate])

  useEffect(() => {
    if (location.state?.expandSidebar !== true) return
    setSidebarOpen(true)
    // Consume the one-time handoff so refreshing this page doesn't reopen a
    // sidebar that the user has subsequently collapsed with the toggle.
    const { expandSidebar: _expandSidebar, ...state } = location.state
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state,
    })
  }, [location, navigate])

  const openShortcuts = useCallback(() => {
    setShortcutsDialogOpen(true)
  }, [])

  useEffect(() => {
    setMobileOpen(false)
  }, [])

  if (isMobile) {
    return (
      <RpcClientProvider>
        <div
          className={cn(
            'flex flex-col bg-background',
            isChatPage ? 'h-dvh' : 'min-h-screen',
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
          {isChatPage ? (
            <main className="relative min-h-0 flex-1 overflow-hidden">
              <Outlet key={newConversationKey} />
            </main>
          ) : (
            <main className="flex-1 overflow-y-auto">
              <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
                <Outlet key={newConversationKey} />
              </div>
            </main>
          )}
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent side="left" className="w-72 p-0" data-app-navigation>
              <AppSidebar
                expanded
                onOpenShortcuts={openShortcuts}
                onNavigate={() => setMobileOpen(false)}
                historyFocusRequest={historyFocusRequest}
              />
            </SheetContent>
          </Sheet>
          <ShortcutsDialog
            open={shortcutsDialogOpen}
            onOpenChange={setShortcutsDialogOpen}
          />
        </div>
      </RpcClientProvider>
    )
  }

  return (
    <RpcClientProvider>
      <div
        className={cn(
          'relative min-h-screen bg-background transition-[padding] duration-200',
          sidebarOpen ? 'pl-64' : 'pl-14',
        )}
      >
        <aside
          id="app-sidebar"
          aria-label="导航侧边栏"
          className="fixed inset-y-0 left-0 z-40"
        >
          <AppSidebar
            expanded={sidebarOpen}
            onOpenShortcuts={openShortcuts}
            onToggle={() => setSidebarOpen((open) => !open)}
            historyFocusRequest={historyFocusRequest}
          />
        </aside>

        {isChatPage ? (
          <main className="relative h-dvh overflow-hidden">
            <Outlet key={newConversationKey} />
          </main>
        ) : (
          <main className="min-h-screen overflow-y-auto">
            <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
              <Outlet key={newConversationKey} />
            </div>
          </main>
        )}
      </div>
      <ShortcutsDialog
        open={shortcutsDialogOpen}
        onOpenChange={setShortcutsDialogOpen}
      />
    </RpcClientProvider>
  )
}

export const SidebarLayout: FC = () => (
  <ActiveConversationProvider>
    <SidebarLayoutContent />
  </ActiveConversationProvider>
)
