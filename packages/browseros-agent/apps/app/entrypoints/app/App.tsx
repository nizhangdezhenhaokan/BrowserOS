import { DiagnosticsPage } from '@browseros/diagnostics/view'
import type { FC } from 'react'
import { HashRouter, Navigate, Route, Routes, useParams } from 'react-router'
import { SettingsSidebarLayout } from '@/components/layout/SettingsSidebarLayout'
import { SidebarLayout } from '@/components/layout/SidebarLayout'
import { StandalonePageLayout } from '@/components/layout/StandalonePageLayout'
import { AgentCommandHome } from '@/screens/agent-command/AgentCommandHome'
import { AISettingsPage } from '@/screens/ai-settings/AISettingsPage'
import { ConnectMCP } from '@/screens/connect-mcp/ConnectMCP'
import { CustomizationPage } from '@/screens/customization/CustomizationPage'
import { FeaturesPage } from '@/screens/features/Features'
import { MCPSettingsPage } from '@/screens/mcp-settings/MCPSettingsPage'
import { NewTabChat } from '@/screens/newtab/index/NewTabChat'
import { NewTabLayout } from '@/screens/newtab/layout/NewTabLayout'
import { Personalize } from '@/screens/newtab/personalize/Personalize'
import { OnboardingAiPage } from '@/screens/onboarding-ai/OnboardingAiPage'
import { ScheduledTasksPage } from '@/screens/scheduled-tasks/ScheduledTasksPage'
import { SkillCenterPage } from '@/screens/skill-center/SkillCenterPage'
import { SkillRecorderPage } from '@/screens/skill-recorder/SkillRecorderPage'

const OptionsRedirect: FC = () => {
  const params = useParams()
  const path = params['*'] || ''

  const routeMap: Record<string, string> = {
    ai: '/settings/ai',
    'connect-mcp': '/connect-apps',
    mcp: '/settings/mcp',
    customization: '/settings/customization',
    search: '/settings/ai',
    scheduled: '/scheduled',
  }

  const newPath = routeMap[path] || '/settings/ai'
  return <Navigate to={newPath} replace />
}

export const App: FC = () => {
  return (
    <HashRouter>
      <Routes>
        <Route path="login" element={<Navigate to="/home" replace />} />
        <Route path="logout" element={<Navigate to="/home" replace />} />
        <Route path="profile" element={<Navigate to="/home" replace />} />

        <Route element={<SidebarLayout />}>
          <Route path="home" element={<NewTabLayout />}>
            <Route index element={<AgentCommandHome />} />
            <Route path="chat" element={<NewTabChat />} />
            <Route path="personalize" element={<Personalize />} />
          </Route>
        </Route>

        <Route element={<StandalonePageLayout />}>
          <Route path="skills" element={<SkillCenterPage />} />
          <Route path="connect-apps" element={<ConnectMCP />} />
          <Route path="scheduled" element={<ScheduledTasksPage />} />
          <Route path="skill-recorder" element={<SkillRecorderPage />} />
        </Route>

        <Route element={<SettingsSidebarLayout />}>
          <Route path="settings">
            <Route index element={<Navigate to="/settings/ai" replace />} />
            <Route path="ai" element={<AISettingsPage key="ai" />} />
            <Route path="mcp" element={<MCPSettingsPage />} />
            <Route path="customization" element={<CustomizationPage />} />
            <Route path="diagnostics" element={<DiagnosticsPage />} />
            <Route
              path="search"
              element={<Navigate to="/settings/ai" replace />}
            />
            <Route path="*" element={<Navigate to="/settings/ai" replace />} />
          </Route>
        </Route>

        <Route path="features" element={<FeaturesPage />} />

        {/* First-run setup, opened by the native onboarding on completion.
            Outside every layout route on purpose: no sidebar, no chrome. */}
        <Route path="onboarding">
          <Route path="ai" element={<OnboardingAiPage />} />
          <Route index element={<Navigate to="/onboarding/ai" replace />} />
        </Route>

        <Route path="/" element={<Navigate to="/home" replace />} />
        <Route
          path="/personalize"
          element={<Navigate to="/home/personalize" replace />}
        />
        <Route
          path="/settings/connect-mcp"
          element={<Navigate to="/connect-apps" replace />}
        />
        <Route path="/audit" element={<Navigate to="/home" replace />} />
        <Route
          path="/observability"
          element={<Navigate to="/home" replace />}
        />
        <Route path="/executions" element={<Navigate to="/home" replace />} />
        <Route
          path="/agents"
          element={<Navigate to="/settings/ai" replace />}
        />
        <Route
          path="/agents/:agentId"
          element={<Navigate to="/settings/ai" replace />}
        />
        <Route path="/options/*" element={<OptionsRedirect />} />

        <Route path="*" element={<Navigate to="/home" replace />} />
      </Routes>
    </HashRouter>
  )
}
