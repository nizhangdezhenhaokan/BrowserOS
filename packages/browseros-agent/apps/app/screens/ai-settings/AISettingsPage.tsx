import { SlotErrorBoundary } from '@browseros/harness-client-ui/slots'
import { PresetSettingsPanel } from '@browseros/harness-client-ui/thread-history'
import type { FC } from 'react'
import { readSettingsPresets } from '@/lib/browseros/harness-preset'
import { BrowserOsAiPane } from './BrowserOsAiPane'

/**
 * AI & Agents settings. A single BrowserOS AI pane that manages LLM providers,
 * the default model, and coding agents (Claude Code / Codex). Coding agents are
 * created from cards in the provider-templates grid and managed inline at the
 * bottom of the pane — there are no longer per-adapter tabs.
 */
export const AISettingsPage: FC = () => {
  return (
    <BrowserOsAiPane
      nativePanel={
        <SlotErrorBoundary
          fallback={<p role="alert">原生对话配置暂时无法显示。</p>}
        >
          <PresetSettingsPanel read={readSettingsPresets} />
        </SlotErrorBoundary>
      }
    />
  )
}
