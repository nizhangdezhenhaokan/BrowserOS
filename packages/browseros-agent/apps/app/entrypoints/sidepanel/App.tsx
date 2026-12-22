import { SlotRegistry } from '@browseros/harness-client-ui/slots'
import { type FC, useLayoutEffect, useState } from 'react'
import { HashRouter, Route, Routes } from 'react-router'
import { ChatLayout } from '@/components/layout/ChatLayout'
import { sentry } from '@/lib/sentry/sentry'
import { registerAgentList } from '@/screens/sidepanel/index/AgentListContribution'
import { registerBrowserTurnProgress } from '@/screens/sidepanel/index/BrowserTurnProgressContribution'
import { registerBrowserTurnSubmit } from '@/screens/sidepanel/index/BrowserTurnSubmitContribution'
import { Chat } from '@/screens/sidepanel/index/Chat'
import { expertTabBindings } from '@/screens/sidepanel/index/ExpertSkillsContribution'
import { registerExpertTaskProgress } from '@/screens/sidepanel/index/ExpertTaskProgressContribution'
import { registerMorePlugins } from '@/screens/sidepanel/index/MorePlugins'
import { registerWorkspaceProgress } from '@/screens/sidepanel/index/WorkspaceProgressContribution'
import { registerWorkspaceReadSubmit } from '@/screens/sidepanel/index/WorkspaceReadSubmitContribution'

const contributions = [
  ['browseros.tools-and-skills', registerMorePlugins],
  ['browseros.agent-list', registerAgentList],
  ['browseros.workspace-progress', registerWorkspaceProgress],
  ['browseros.browser-summary', registerBrowserTurnProgress],
  ['browseros.expert-task', registerExpertTaskProgress],
  ['browseros.browser-submit', registerBrowserTurnSubmit],
  ['browseros.workspace-submit', registerWorkspaceReadSubmit],
] as const

export const App: FC = () => {
  const [slots] = useState(() => new SlotRegistry())
  useLayoutEffect(() => {
    const releases: (() => void)[] = []
    const report = (error: unknown) => sentry.captureException(error)
    for (const [owner, register] of contributions) {
      try {
        releases.push(slots.activate(owner, (api) => register(api, report)))
      } catch (error) {
        // 每项独立激活，单个贡献失败时仍保留对话、控制及其他入口。
        report(error)
      }
    }
    return () => {
      for (const release of releases) release()
    }
  }, [slots])

  return (
    <HashRouter>
      <Routes>
        <Route
          element={<ChatLayout slots={slots} expertTabs={expertTabBindings} />}
        >
          <Route index element={<Chat slots={slots} />} />
        </Route>
      </Routes>
    </HashRouter>
  )
}
