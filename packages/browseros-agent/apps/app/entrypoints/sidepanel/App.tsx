import type { FC } from 'react'
import { HashRouter, Route, Routes } from 'react-router'
import { ChatLayout } from '@/components/layout/ChatLayout'
import { PageContextDebug } from '@/modules/page-context/PageContextDebug'
import { PageContextProvider } from '@/modules/page-context/PageContextProvider'
import { Chat } from '@/screens/sidepanel/index/Chat'

export const App: FC = () => {
  return (
    <PageContextProvider>
      <PageContextDebug />
      <HashRouter>
        <Routes>
          <Route element={<ChatLayout />}>
            <Route index element={<Chat />} />
          </Route>
        </Routes>
      </HashRouter>
    </PageContextProvider>
  )
}
