import { type FC, useCallback, useEffect, useState } from 'react'
import { getMcpServerUrl } from '@/lib/browseros/helpers'
import { HarnessBrowserTurnCard } from './HarnessBrowserTurnCard'
import { HarnessWorkspaceReadCard } from './HarnessWorkspaceReadCard'
import { IntegrationsSection } from './IntegrationsSection'
import { MCPServerHeader } from './MCPServerHeader'
import { MCPToolsSection } from './MCPToolsSection'
import { NativeServices } from './NativeServices'
import { SkillsSection } from './SkillsSection'

/** @public */
export const MCPSettingsPage: FC = () => {
  const [serverUrl, setServerUrl] = useState<string | null>(null)
  const [urlLoading, setUrlLoading] = useState(true)
  const [urlError, setUrlError] = useState<string | null>(null)

  const loadServerUrl = useCallback(async () => {
    setUrlLoading(true)
    setUrlError(null)
    try {
      setServerUrl(await getMcpServerUrl())
    } catch (err) {
      // 端口发现失败后，撤下上一轮发布的旧地址。
      setServerUrl(null)
      setUrlError(err instanceof Error ? err.message : '加载失败')
    } finally {
      setUrlLoading(false)
    }
  }, [])

  useEffect(() => {
    loadServerUrl()
  }, [loadServerUrl])

  return (
    <div className="fade-in slide-in-from-bottom-5 animate-in space-y-6 duration-500">
      <MCPServerHeader
        serverUrl={serverUrl}
        isLoading={urlLoading}
        error={urlError}
        onServerRestart={loadServerUrl}
      />

      <IntegrationsSection
        resolvingEndpoint={urlLoading}
        legacyReady={!!serverUrl && !urlLoading && !urlError}
      />

      <HarnessWorkspaceReadCard />
      <HarnessBrowserTurnCard />
      <NativeServices />
      <MCPToolsSection />
      <SkillsSection />
    </div>
  )
}
