import { ExpertTabsShell } from '@browseros/harness-client-ui/agent-list'
import { SlotOutlet, SlotRegistry } from '@browseros/harness-client-ui/slots'
import { StrictMode, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  type AgentShortcutMap,
  AgentShortcuts,
} from '@/components/layout/AgentShortcuts'
import { BrowserTurnShell } from '@/components/layout/BrowserTurnShell'
import { ExpertTurnShell } from '@/components/layout/ExpertTurnShell'
import { WorkspaceTaskShell } from '@/components/layout/WorkspaceTaskShell'
import { createBrowserOSHarnessClient } from '@/lib/browseros/harness-connection'
import { HarnessExpertRegistrationDialog } from '@/screens/mcp-settings/HarnessExpertRegistrationDialog'
import { NativeServices } from '@/screens/mcp-settings/NativeServices'
import { registerAgentList } from '@/screens/sidepanel/index/AgentListContribution'
import { registerBrowserTurnProgress } from '@/screens/sidepanel/index/BrowserTurnProgressContribution'
import { registerBrowserTurnSubmit } from '@/screens/sidepanel/index/BrowserTurnSubmitContribution'
import { expertTabBindings } from '@/screens/sidepanel/index/ExpertSkillsContribution'
import { registerExpertTaskProgress } from '@/screens/sidepanel/index/ExpertTaskProgressContribution'
import { HarnessThreadHistory } from '@/screens/sidepanel/index/HarnessThreadHistory'
import { registerMorePlugins } from '@/screens/sidepanel/index/MorePlugins'
import { registerWorkspaceProgress } from '@/screens/sidepanel/index/WorkspaceProgressContribution'
import { registerWorkspaceReadSubmit } from '@/screens/sidepanel/index/WorkspaceReadSubmitContribution'
import './workspace-socket.probe'

function onConflict(error: unknown): never {
  throw error
}

// 仅由签名验收触发，验证业务实例抛错时 Shell 控制仍可用。
type ProbeState = 'broken' | 'recovered' | undefined
function BrokenContribution(): never {
  throw new Error('controlled slot failure')
}
function RecoveredContribution() {
  return <span data-recovered-contribution="" />
}

/** 在已签名扩展的原生侧栏中独立挂载本轮贡献。鉴权、取票和请求全部走正式路径。 */
function ProgressProbe({
  conversationId,
  showProgress,
  probe,
}: {
  conversationId: number
  showProgress: boolean
  probe: ProbeState
}) {
  const [registry] = useState(() => new SlotRegistry())
  const [shortcuts] = useState<AgentShortcutMap>(() => new Map())
  useLayoutEffect(
    () =>
      registry.declare(
        'sidebar.header',
        'sidebar.agent-list',
        'sidebar.expert-tabs',
        'sidebar.expert-result',
        'sidebar.task-progress',
        'sidebar.footer',
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.tools-and-skills', (slots) =>
        registerMorePlugins(slots, onConflict),
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.agent-list', (slots) =>
        registerAgentList(slots, (error) => {
          throw error
        }),
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.expert-task', (slots) =>
        registerExpertTaskProgress(slots, onConflict),
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.workspace-progress', (slots) =>
        registerWorkspaceProgress(slots, (error) => {
          throw error
        }),
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.browser-summary', (slots) =>
        registerBrowserTurnProgress(slots, (error) => {
          throw error
        }),
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.browser-submit', (slots) =>
        registerBrowserTurnSubmit(slots, (error) => {
          throw error
        }),
      ),
    [registry],
  )
  useLayoutEffect(
    () =>
      registry.activate('browseros.workspace-submit', (slots) =>
        registerWorkspaceReadSubmit(slots, (error) => {
          throw error
        }),
      ),
    [registry],
  )
  useLayoutEffect(() => {
    if (!probe) return
    return registry.activate('probe.progress', (slots) => {
      slots.register({
        name: 'sidebar.task-progress',
        id: 'probe.progress',
        component:
          probe === 'broken' ? BrokenContribution : RecoveredContribution,
      })
    })
  }, [registry, probe])
  return (
    <AgentShortcuts.Provider value={shortcuts}>
      <SlotOutlet
        registry={registry}
        name="sidebar.header"
        ownerProps={{
          openToolsAndSkills: () =>
            window.open(
              '/app.html#/settings/mcp',
              '_blank',
              'noopener,noreferrer',
            ),
        }}
      />
      <BrowserTurnShell key={conversationId}>
        <WorkspaceTaskShell>
          <ExpertTurnShell
            registry={registry}
            onConflict={onConflict}
            progress={
              showProgress && (
                <SlotOutlet
                  name="sidebar.task-progress"
                  registry={registry}
                  fallback={probe && <span data-failed-contribution="" />}
                />
              )
            }
          >
            <ExpertTabsShell
              value={{ registry, bindings: expertTabBindings, onConflict }}
            >
              <SlotOutlet name="sidebar.agent-list" registry={registry} />
            </ExpertTabsShell>
          </ExpertTurnShell>
        </WorkspaceTaskShell>
        <SlotOutlet name="sidebar.footer" registry={registry} />
      </BrowserTurnShell>
    </AgentShortcuts.Provider>
  )
}

// 观察实际调用和原生答复，不替代 Chromium 的手势、文档及 Profile 检查。
const grants: { tabId: number; grantId?: string }[] = []
const api = chrome.browserOS
if (api?.grantHarnessBrowserSnapshot) {
  const grant = api.grantHarnessBrowserSnapshot.bind(api)
  api.grantHarnessBrowserSnapshot = (tabId, callback) => {
    const request: (typeof grants)[number] = { tabId }
    grants.push(request)
    grant(tabId, (value) => {
      if (value) request.grantId = value.grantId
      callback(value)
    })
  }
}
const container = document.createElement('div')
container.id = 'harness-sidebar-progress-probe'
document.body.prepend(container)
const root = createRoot(container)
let conversationId = 0
function showContributions(showProgress: boolean, probe?: ProbeState) {
  root.render(
    <StrictMode>
      <ProgressProbe
        conversationId={conversationId}
        showProgress={showProgress}
        probe={probe}
      />
    </StrictMode>,
  )
}
function changeConversation() {
  conversationId++
  showContributions(true)
}
changeConversation()
let settings: ReturnType<typeof createRoot> | undefined
Object.assign(globalThis, {
  showSignedServices: () =>
    root.render(
      <StrictMode>
        <NativeServices />
      </StrictMode>,
    ),
  showSignedHistory: () =>
    root.render(
      <StrictMode>
        <HarnessThreadHistory onOpenChange={changeConversation}>
          <p>旧版独立入口</p>
        </HarnessThreadHistory>
      </StrictMode>,
    ),
  mountExpertRegistration() {
    if (settings) return
    const aside = document.createElement('aside')
    aside.id = 'harness-registration-probe'
    document.body.append(aside)
    settings = createRoot(aside)
    settings.render(
      <StrictMode>
        <HarnessExpertRegistrationDialog />
      </StrictMode>,
    )
  },
  // 占住产品允许的另一条连接，验证观察期间的 Shell 操作不请求第三条。
  async harnessWatchWorkspaceGrant() {
    const client = createBrowserOSHarnessClient()
    await client.connect()
    return client.request('workspace/read/grant/watch', undefined)
  },
  harnessSidebarGrants: grants,
  toggleBrowserExecution() {
    const row = container.querySelector<HTMLElement>(
      '.browser-turn-progress .agent-execution [data-disclosure-row]',
    )
    if (!row) throw new Error('找不到网页摘要原执行配置入口')
    row.click()
  },
  changeHarnessConversation: changeConversation,
  showHarnessContributions: showContributions,
  unmountHarnessProgress: () => {
    settings?.unmount()
    root.unmount()
  },
})
