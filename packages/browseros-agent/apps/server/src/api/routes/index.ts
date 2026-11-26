import { createDiagnosticsRoute } from './diagnostics'

/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { join } from 'node:path'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { A2AClientService } from '../../a2a'
import { createExpertRegistry } from '../../a2a/experts/runtime'
import { AcpAgentRuntime } from '../../lib/agents/acp/acp-agent-runtime'
import type { OAuthTokenManager } from '../../lib/clients/oauth/token-manager'
import { requireTrustedOrigin } from '../middleware/require-trusted-origin'
import { ConversationRuns } from '../services/conversation-runs'
import { BrowserMcpModule } from '../services/mcp/browser-mcp-module'
import { SkillRecorderLauncher } from '../services/skill-recorder-launcher'
import type { Env, HttpServerConfig } from '../types'
import { defaultCorsConfig } from '../utils/cors'
import { requireTrustedAppOrigin } from '../utils/request-auth'
import { createA2ARoutes } from './a2a'
import { createA2AExpertRoutes } from './a2a-experts'
import { createAcpxProbeRoutes } from './acpx-probe'
import { createAgentRoutes } from './agents'
import { createAttachmentPickerRoutes } from './attachment-picker'
import { createChatRoutes } from './chat'
import { createConversationRoutes } from './conversations'
import { createHealthRoute } from './health'
import { createMcpRoutes } from './mcp'
import { createMcpManagerRoutes } from './mcp-manager'
import { createOAuthRoutes } from './oauth'
import { createProviderRoutes } from './provider'
import { createProvidersRoutes } from './providers'
import { createRefinePromptRoutes } from './refine-prompt'
import { createScheduledJobRunRoutes } from './scheduled-job-runs'
import { createScheduledJobRoutes } from './scheduled-jobs'
import { createShutdownRoute } from './shutdown'
import { createSkillRecorderRoutes } from './skill-recorder'
import { createSkillsRoutes } from './skills'
import { createStatusRoute } from './status'

interface CreateApiRoutesDeps {
  a2aService?: A2AClientService
  agentRoutes?: Hono<Env>
  config: HttpServerConfig
  onShutdown: () => void
  tokenManager: OAuthTokenManager | null
}

/** Composes the BrowserOS HTTP API from the existing route factories. */
export function createApiRoutes(deps: CreateApiRoutesDeps): Hono<Env> {
  const { agentRoutes, config, onShutdown, tokenManager } = deps
  const { browser, browserosId, browserSession, port, resourcesDir, version } =
    config
  const { activity } = config
  const acpRuntime = new AcpAgentRuntime({ serverPort: port, resourcesDir })
  const conversationRuns = new ConversationRuns({ activity })
  const recorder = new SkillRecorderLauncher({
    resourcesDir,
    logDirectory: config.executionDir
      ? join(config.executionDir, 'skill-recorder', 'log')
      : undefined,
  })
  // One deep module owns every browser-tool lease and execution effect;
  // both /chat and /mcp must share it for loopback calls to recover context.
  const browserMcp = new BrowserMcpModule({
    version,
    browserSession,
    conversationRuns,
    activity,
  })
  const resolvedAgentRoutes =
    agentRoutes ??
    createAgentRoutes({
      onDelete: (agentId) =>
        acpRuntime.closeAllForAgent(agentId, {
          discardPersistentState: true,
        }),
      onUpdate: (agentId) =>
        acpRuntime.closeAllForAgent(agentId, {
          discardPersistentState: true,
        }),
    })

  return (
    new Hono<Env>()
      .use('/*', cors(defaultCorsConfig))
      .use('/*', requireTrustedOrigin())
      .route('/system/health', createHealthRoute({ browser }))
      .route('/system/diagnostics', createDiagnosticsRoute(version))
      .route('/system/shutdown', createShutdownRoute({ onShutdown }))
      // Compatibility aliases for shipped browsers that still probe root paths
      // while the server binary can update independently during OTA.
      .route('/health', createHealthRoute({ browser }))
      .route('/shutdown', createShutdownRoute({ onShutdown }))
      .route('/status', createStatusRoute({ browser, activity }))
      .route('/attachment-picker', createAttachmentPickerRoutes())
      .route('/skills', createSkillsRoutes())
      .route(
        '/skill-recorder',
        createSkillRecorderRoutes({
          resourcesDir,
          executionDir: config.executionDir,
          browser: browserSession,
          launcher: recorder,
        }),
      )
      .route('/oauth', oauthRoutes(tokenManager))
      .route(
        '/mcp',
        createMcpRoutes({
          browserMcp,
        }),
      )
      .route('/mcp-manager', createMcpManagerRoutes())
      .route(
        '/chat',
        createChatRoutes({
          browser,
          browserMcp,
          browserosId,
          aiSdkDevtoolsEnabled: config.aiSdkDevtoolsEnabled,
          serverPort: port,
          resourcesDir,
          activity,
          acpRuntime,
          conversationRuns,
          readAutomationTaskDocument: (sessionId) =>
            recorder.readAutomationTaskDocument(sessionId),
        }),
      )
      // Protected routes. The extension-origin auth middleware is applied per
      // path prefix (Hono's `/prefix/*` also matches the bare list route), so
      // unregistered paths stay 404 and public routes are untouched. Routes are
      // mounted directly; the typed client derives per-route types from the
      // factories (see rpc.ts), not from this composition.
      .use('/acpx/probe/*', requireTrustedAppOrigin())
      .use('/a2a/*', requireTrustedAppOrigin())
      .use('/agents/*', requireTrustedAppOrigin())
      .use('/conversations/*', requireTrustedAppOrigin())
      // These carry provider credentials in the clear, so they need the
      // localhost + extension-origin check. The blanket requireTrustedOrigin
      // above only rejects a request that carries a disallowed Origin header;
      // one with no Origin at all passes it. /test-provider reuses a saved
      // credential server-side and /refine-prompt drives an outbound LLM call,
      // so they belong here too.
      .use('/providers/*', requireTrustedAppOrigin())
      .use('/test-provider/*', requireTrustedAppOrigin())
      .use('/refine-prompt/*', requireTrustedAppOrigin())
      .use('/scheduled-jobs/*', requireTrustedAppOrigin())
      .use('/scheduled-job-runs/*', requireTrustedAppOrigin())
      .route('/acpx/probe', createAcpxProbeRoutes({ resourcesDir }))
      .route('/a2a', createA2ARoutes(deps.a2aService))
      .route(
        '/a2a/agents',
        createA2AExpertRoutes(createExpertRegistry(deps.a2aService)),
      )
      .route('/agents', resolvedAgentRoutes)
      .route(
        '/conversations',
        createConversationRoutes({
          browserosId,
          // Stop any live run before removing its row so its final save cannot
          // recreate the deleted conversation. Route types live in rpc.ts.
          beforeDelete: async (id) => {
            await conversationRuns.delete(id)
          },
        }) as Hono<Env>,
      )
      .route('/providers', createProvidersRoutes())
      .route('/test-provider', createProviderRoutes({ browserosId }))
      .route('/refine-prompt', createRefinePromptRoutes({ browserosId }))
      .route('/scheduled-jobs', createScheduledJobRoutes())
      .route('/scheduled-job-runs', createScheduledJobRunRoutes())
  )
}

function oauthRoutes(tokenManager: OAuthTokenManager | null) {
  const app = new Hono<Env>()
  if (tokenManager) return app.route('/', createOAuthRoutes({ tokenManager }))

  return app.all('/*', (c) => c.json({ error: 'OAuth not available' }, 503))
}
