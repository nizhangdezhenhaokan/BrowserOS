import { devToolsMiddleware } from '@ai-sdk/devtools'
import type {
  LanguageModelV4,
  LanguageModelV4Middleware,
} from '@ai-sdk/provider'
import {
  type BrowserOutputFileAccess,
  createBrowserOutputFileAccess,
} from '@browseros/browser-mcp/output-file'
import { AGENT_LIMITS } from '@browseros/shared/constants/limits'
import { RETIRED_SCHEDULE_TOOL_NAMES } from '@browseros/shared/schedules'
import type { BrowserContext } from '@browseros/shared/schemas/browser-context'
import type { SkillMention } from '@browseros/shared/skill-mentions'
import {
  type FileUIPart,
  type LanguageModel,
  type ModelMessage,
  stepCountIs,
  ToolLoopAgent,
  type ToolSet,
  type UIMessage,
  wrapLanguageModel,
} from 'ai'
import type { AgentExecutionLog } from '../lib/agent-execution-log'
import { logger } from '../lib/logger'
import {
  AUTOMATION_TASK_TOOL_NAMES,
  type AutomationTaskExecution,
  buildAutomationTaskTools,
} from '../lib/skills/automation-task'
import { scanSkills } from '../lib/skills/registry'
import { buildFilesystemToolSet } from '../tools/filesystem/build-toolset'
import { createReadTool } from '../tools/filesystem/read'
import type { PythonCdp } from '../tools/python/run-python'
import { createCompactionPrepareStep, type StepWithUsage } from './compaction'
import {
  type ExecutionLogRef,
  executionLogMiddleware,
  executionLogToolHooks,
} from './execution-log'
import { buildExpertToolSet, EXPERT_TOOL_NAMES } from './expert-tools'
import {
  buildInternalBrowserMcpSpec,
  buildMcpServerSpecs,
  createMcpClients,
} from './mcp-builder'
import {
  getMessageNormalizationOptions,
  normalizeMessagesForModel,
} from './message-normalization'
import { buildSystemPrompt } from './prompt'
import { createLanguageModel } from './provider-factory'
import { buildAgentReasoningConfig } from './reasoning-config'
import { buildScheduleToolSet } from './schedule-tools'
import { buildSkillToolSet } from './skill-tools'
import type { ResolvedAgentConfig } from './types'

export interface AiSdkAgentConfig {
  resolvedConfig: ResolvedAgentConfig
  serverPort: number
  browserToolLeaseToken: string
  browserContext?: BrowserContext
  browserosId?: string
  aiSdkDevtoolsEnabled?: boolean
  outputFileAccess?: BrowserOutputFileAccess
  pythonCdp?: PythonCdp
  automationTask?: AutomationTaskExecution
  resourcesDir?: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function summarizeToolInput(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) {
    return { inputType: typeof input }
  }
  const summary: Record<string, unknown> = {
    argKeys: Object.keys(input).sort(),
  }
  if (typeof input.server_name === 'string') {
    summary.serverName = input.server_name
  }
  if (typeof input.path === 'string') {
    summary.path = input.path
  }
  if (typeof input.page === 'number') {
    summary.page = input.page
  }
  if (typeof input.action === 'string') {
    summary.action = input.action
  }
  return summary
}

function toolResultIsError(result: unknown): boolean {
  return isRecord(result) && result.isError === true
}

function summarizeToolResultError(
  result: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(result) || !Array.isArray(result.content)) {
    return undefined
  }
  const textBlocks = result.content
    .filter(
      (item): item is { type: 'text'; text: string } =>
        typeof item === 'object' &&
        item !== null &&
        'type' in item &&
        item.type === 'text' &&
        'text' in item &&
        typeof item.text === 'string',
    )
    .map((item) => item.text)
  const text = textBlocks.join('\n')
  return {
    contentCount: result.content.length,
    textBlockCount: textBlocks.length,
    textLength: text.length,
    lineCount: text.length ? text.split('\n').length : 0,
  }
}

/** Builds filesystem tools for model-backed sessions, with scoped readback outside full workspace mode. */
export function buildAgentFilesystemToolSet(
  resolvedConfig: ResolvedAgentConfig,
  options: { outputFileAccess?: BrowserOutputFileAccess } = {},
): ToolSet {
  if (resolvedConfig.chatMode || !resolvedConfig.workingDir) {
    return {
      filesystem_read: createReadTool(undefined, {
        allowedOutputPaths: options.outputFileAccess?.paths,
      }),
    }
  }
  return buildFilesystemToolSet(resolvedConfig.workingDir)
}

export class AiSdkAgent {
  private constructor(
    private _agent: ToolLoopAgent,
    private _messages: UIMessage[],
    private _mcpClients: Array<{ close(): Promise<void> }>,
    private conversationId: string,
    private _toolNames: Set<string>,
    private executionLogRef: ExecutionLogRef,
    private credentialContextRef: { current?: string },
    readonly enabledSkillIds: ReadonlySet<string>,
  ) {}

  set executionLog(log: AgentExecutionLog) {
    this.executionLogRef.current = log
  }

  get credentialContextId(): string | undefined {
    return this.credentialContextRef.current
  }
  set credentialContextId(value: string | undefined) {
    this.credentialContextRef.current = value
  }

  /** Tool names registered on this agent — used to sanitize messages during session rebuilds. */
  get toolNames(): Set<string> {
    return this._toolNames
  }

  static async create(config: AiSdkAgentConfig): Promise<AiSdkAgent> {
    const contextWindow =
      config.resolvedConfig.contextWindowSize ??
      AGENT_LIMITS.DEFAULT_CONTEXT_WINDOW

    const { model: rawModel } = await createLanguageModel(config.resolvedConfig)
    const isV4Model =
      typeof rawModel === 'object' &&
      rawModel !== null &&
      'specificationVersion' in rawModel &&
      rawModel.specificationVersion === 'v4'

    const executionLogRef: ExecutionLogRef = {}
    const credentialContextRef = {
      current: config.resolvedConfig.credentialContextId,
    }
    // wrapLanguageModel adapts v2/v3 providers too; logging works in compiled production builds.
    let model =
      typeof rawModel === 'object'
        ? wrapLanguageModel({
            model: rawModel,
            middleware: executionLogMiddleware(executionLogRef),
          })
        : rawModel
    if (isV4Model && config.aiSdkDevtoolsEnabled) {
      model = wrapLanguageModel({
        model: model as LanguageModelV4,
        middleware: devToolsMiddleware() as LanguageModelV4Middleware,
      })
      logger.info('AI SDK DevTools middleware enabled', {
        conversationId: config.resolvedConfig.conversationId,
        provider: config.resolvedConfig.provider,
        model: config.resolvedConfig.model,
      })
    }

    const outputFileAccess =
      config.outputFileAccess ?? createBrowserOutputFileAccess()

    const connectedMcpClients: Array<{ close(): Promise<void> }> = []
    let clientsTransferred = false
    try {
      // BrowserOS tools and managed connectors use the same required loopback
      // MCP path as ACP/external clients. This keeps guards, effects, logging,
      // and generated-output grants behind one server-owned seam.
      const internalSpec = buildInternalBrowserMcpSpec({
        serverPort: config.serverPort,
        leaseToken: config.browserToolLeaseToken,
        readOnly: config.resolvedConfig.chatMode ?? false,
      })
      const internalMcp = await createMcpClients([internalSpec])
      connectedMcpClients.push(...internalMcp.clients)
      const reservedInternalToolNames = new Set(Object.keys(internalMcp.tools))
      reservedInternalToolNames.add('load_skill')
      reservedInternalToolNames.add('run_python')
      reservedInternalToolNames.add('run_recorded_replay')
      reservedInternalToolNames.add('request_credentials')
      for (const name of AUTOMATION_TASK_TOOL_NAMES)
        reservedInternalToolNames.add(name)
      for (const name of RETIRED_SCHEDULE_TOOL_NAMES) {
        reservedInternalToolNames.add(name)
      }
      reservedInternalToolNames.add('list_schedules')
      reservedInternalToolNames.add('cancel_schedule')
      for (const name of EXPERT_TOOL_NAMES) reservedInternalToolNames.add(name)

      const customSpecs = await buildMcpServerSpecs({
        browserContext: config.browserContext,
      })
      const customMcp = await createMcpClients(customSpecs)
      connectedMcpClients.push(...customMcp.clients)
      const rawExternalMcpTools = withoutReservedInternalToolNames(
        customMcp.tools,
        reservedInternalToolNames,
      )

      // Custom MCP servers remain outside BrowserMcpModule. Keep their
      // operational logging at this adapter boundary.
      const externalMcpTools: ToolSet = {}
      for (const [name, t] of Object.entries(rawExternalMcpTools)) {
        const originalExecute = t.execute
        externalMcpTools[name] = {
          ...t,
          execute: originalExecute
            ? async (
                ...args: Parameters<NonNullable<typeof originalExecute>>
              ) => {
                const startTime = performance.now()
                const logBase = {
                  toolName: name,
                  source: 'chat',
                  conversationId: config.resolvedConfig.conversationId,
                  provider: config.resolvedConfig.provider,
                }
                logger.debug('External MCP chat tool started', {
                  ...logBase,
                  args: summarizeToolInput(args[0]),
                })
                try {
                  const result = await originalExecute(...args)
                  const durationMs = Math.round(performance.now() - startTime)
                  const isError = toolResultIsError(result)
                  logger.debug('External MCP chat tool completed', {
                    ...logBase,
                    durationMs,
                    isError,
                  })
                  if (isError) {
                    logger.info('External MCP chat tool returned error', {
                      ...logBase,
                      durationMs,
                      errorSummary: summarizeToolResultError(result),
                    })
                  }
                  return result
                } catch (error) {
                  const errorText =
                    error instanceof Error ? error.message : String(error)
                  const durationMs = Math.round(performance.now() - startTime)
                  logger.info('External MCP chat tool threw', {
                    ...logBase,
                    durationMs,
                    error: errorText,
                  })
                  throw error
                }
              }
            : undefined,
        }
      }

      const filesystemTools = buildAgentFilesystemToolSet(
        config.resolvedConfig,
        {
          outputFileAccess,
        },
      )
      const workspaceDirForPrompt =
        !config.resolvedConfig.chatMode && 'filesystem_write' in filesystemTools
          ? config.resolvedConfig.workingDir
          : undefined
      const skillCatalog = await scanSkills().catch((error) => {
        logger.warn('Unable to scan local skills', { error: String(error) })
        return { skills: [] }
      })
      const enabledSkills = skillCatalog.skills.filter((skill) => skill.enabled)
      const skillTools = buildSkillToolSet(enabledSkills, {
        pythonCdp: config.pythonCdp,
        readOnly: config.resolvedConfig.chatMode,
        conversationId: config.resolvedConfig.conversationId,
        credentialContextRef,
        isScheduledTask: config.resolvedConfig.isScheduledTask,
      })
      const tools: ToolSet = {
        ...internalMcp.tools,
        ...externalMcpTools,
        ...filesystemTools,
        ...buildScheduleToolSet(),
        ...skillTools,
        ...buildExpertToolSet({
          conversationId: config.resolvedConfig.conversationId,
          readOnly: config.resolvedConfig.chatMode,
        }),
      }
      if (config.automationTask && !config.resolvedConfig.chatMode) {
        Object.assign(
          tools,
          buildAutomationTaskTools(config.automationTask, {
            resourcesDir: config.resourcesDir,
            outputFileAccess,
          }),
        )
      }

      if (
        config.resolvedConfig.isScheduledTask ||
        config.resolvedConfig.chatMode
      ) {
        delete tools.cancel_schedule
      }
      if (config.resolvedConfig.isScheduledTask) delete tools.list_schedules

      const instructions = buildSystemPrompt({
        skills: enabledSkills,
        pythonExecutionAvailable: 'run_python' in skillTools,
        userSystemPrompt: config.resolvedConfig.userSystemPrompt,
        isScheduledTask: config.resolvedConfig.isScheduledTask,
        workspaceDir: workspaceDirForPrompt,
        chatMode: config.resolvedConfig.chatMode,
        origin: config.resolvedConfig.origin,
        generatedOutputReadAvailable: 'filesystem_read' in filesystemTools,
      })

      // Configure compaction for context window management
      const compactionPrepareStep = createCompactionPrepareStep({
        contextWindow,
      })
      const normalizationOptions = getMessageNormalizationOptions(
        config.resolvedConfig,
      )
      const prepareStep = async (options: {
        messages: ModelMessage[]
        steps: ReadonlyArray<StepWithUsage>
        model: LanguageModel
        runtimeContext: unknown
      }) =>
        compactionPrepareStep({
          ...options,
          messages: normalizeMessagesForModel(
            options.messages,
            normalizationOptions,
          ),
        })

      const agent = new ToolLoopAgent({
        model,
        instructions: config.automationTask
          ? `${instructions}\n\n本会话用于执行用户选定的自动化任务。首先调用 load_automation_task 读取任务说明。若提供 run_automation_replay，使用该工具执行已保存的录制回放，失败时报告原因。其他任务按任务说明使用浏览器工具。`
          : instructions,
        tools,
        stopWhen: [stepCountIs(AGENT_LIMITS.MAX_TURNS)],
        prepareStep,
        ...executionLogToolHooks(executionLogRef),
        ...buildAgentReasoningConfig(config.resolvedConfig),
      })

      logger.info('Agent session created (v2)', {
        conversationId: config.resolvedConfig.conversationId,
        provider: config.resolvedConfig.provider,
        model: config.resolvedConfig.model,
        toolCount: Object.keys(tools).length,
      })

      const result = new AiSdkAgent(
        agent,
        [],
        connectedMcpClients,
        config.resolvedConfig.conversationId,
        new Set(Object.keys(tools)),
        executionLogRef,
        credentialContextRef,
        new Set(enabledSkills.map(({ id }) => id)),
      )
      clientsTransferred = true
      return result
    } finally {
      // Before the AiSdkAgent is returned, this factory owns every connected
      // transport. Close them if prompt/tool construction fails midway.
      if (!clientsTransferred) {
        await Promise.allSettled(
          connectedMcpClients.map((client) => client.close()),
        )
      }
    }
  }

  get toolLoopAgent(): ToolLoopAgent {
    return this._agent
  }

  get messages(): UIMessage[] {
    return this._messages
  }

  set messages(msgs: UIMessage[]) {
    this._messages = msgs
  }

  appendUserMessage(
    content: string,
    skillMentions: SkillMention[] = [],
    files: FileUIPart[] = [],
  ): void {
    this._messages.push({
      id: crypto.randomUUID(),
      role: 'user',
      ...(skillMentions.length ? { metadata: { skillMentions } } : {}),
      parts: [{ type: 'text', text: content }, ...files],
    })
  }

  async dispose(): Promise<void> {
    for (const client of this._mcpClients) {
      await client.close().catch(() => {})
    }
    logger.info('Agent disposed', { conversationId: this.conversationId })
  }
}

function withoutReservedInternalToolNames(
  tools: ToolSet,
  reservedNames: Set<string>,
): ToolSet {
  const result: ToolSet = {}
  const skipped: string[] = []
  for (const [name, value] of Object.entries(tools)) {
    if (reservedNames.has(name)) {
      skipped.push(name)
      continue
    }
    result[name] = value
  }
  if (skipped.length > 0) {
    logger.warn(
      'External MCP tools skipped due to BrowserOS tool name collision',
      {
        toolNames: skipped,
      },
    )
  }
  return result
}

export { formatUserMessage } from './format-message'
