/** 本地服务只启动随项目提供且通过现有校验的记录器，等待窗口就绪并复用已有进程。 */
import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BROWSER_TOOLS } from '@browseros/browser-mcp/registry'
import {
  type BrowserSkillCapabilities,
  type RecordedBrowserEvent,
  type RecorderPanelAction,
  type RecordingAnalysisCommand,
  type RecordingAnalysisIpcCommand,
  type RecordingWindow,
  recordingAnalysisStatusSchema,
  recordingWindowIdSchema,
} from '@browseros/shared/schemas/recorded-replay'
import { z } from 'zod'
import { logger } from '../../lib/logger'
import { SkillError } from '../../lib/skills/registry'
import {
  BrowserModelConfigError,
  type BrowserModelConfiguration,
  loadBrowserModelConfiguration,
} from './skill-recorder-model'
import { RecorderSkillStore } from './skill-recorder-skills'

type Runtime = { executable: string; env: NodeJS.ProcessEnv }
function browserSkillCapabilities(): BrowserSkillCapabilities {
  return {
    tools: BROWSER_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(tool.input, { io: 'input' }),
    })),
  }
}

export type RecorderLaunchResult = {
  status: 'launched' | 'running'
  pid: number
}

export type RecorderPanelCommand = {
  action: RecorderPanelAction
  panelId: string
  window?: RecordingWindow
  privacyAcknowledged?: boolean
}

interface LauncherOptions {
  resourcesDir?: string
  logDirectory?: string
  projectDirectory?: string
  prepareRuntime?: (root: string) => Promise<Runtime>
  spawnProcess?: typeof spawn
  startupTimeoutMs?: number
  loadModelConfig?: () => Promise<BrowserModelConfiguration>
}

/** 错误保留启动阶段与日志位置，页面可据此提示重试或补齐本地资源。 */
export class RecorderLaunchError extends Error {
  constructor(
    message: string,
    readonly logFile?: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'RecorderLaunchError'
  }
}

/** 只从固定资源目录解析记录器，任何 HTTP 参数都不能改变可执行文件或启动参数。 */
function resolveRecorderProject(options: LauncherOptions): string {
  const sourceRoot = fileURLToPath(
    new URL('../../../../../packages/skill-recorder/', import.meta.url),
  )
  const candidates = options.projectDirectory
    ? [options.projectDirectory]
    : [
        options.resourcesDir &&
          path.join(options.resourcesDir, 'skill-recorder'),
        sourceRoot,
      ]
  for (const candidate of candidates) {
    if (!candidate) continue
    const root = path.resolve(candidate)
    if (
      existsSync(path.join(root, 'package.json')) &&
      existsSync(path.join(root, 'scripts', 'run-reviewed-electron.mjs'))
    ) {
      if (
        !existsSync(path.join(root, 'dist-electron', 'main.js')) ||
        !existsSync(path.join(root, 'dist', 'index.html'))
      ) {
        throw new RecorderLaunchError(
          `技能记录器尚未构建，请先在 ${root} 执行 npm run build。`,
        )
      }
      return root
    }
  }
  throw new RecorderLaunchError(
    '未找到技能记录器，请确认已包含 packages/skill-recorder 及其运行资源。',
  )
}

/** 复用记录器原有运行时完整性校验，不在启动时安装依赖或访问下载站点。 */
async function prepareReviewedRuntime(root: string): Promise<Runtime> {
  const helper = (await import(
    pathToFileURL(path.join(root, 'scripts', 'run-reviewed-electron.mjs')).href
  )) as {
    verifyReviewedRuntime: (directory: string) => Promise<string>
    sanitizeElectronEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
  }
  return {
    executable: await helper.verifyReviewedRuntime(root),
    env: helper.sanitizeElectronEnvironment(process.env),
  }
}

export class SkillRecorderLauncher {
  private child: ChildProcess | null = null
  private childSupportsPanelPause = false
  private childSupportsRecordingAnalysis = false
  private childSupportsBrowserSkillCapabilities = false
  private childSupportsEmbeddedRecording = false
  private replaySession: {
    id: string
    windowId?: number
    embeddedId?: string
  } | null = null
  private pending: Promise<RecorderLaunchResult> | null = null

  constructor(private readonly options: LauncherOptions = {}) {}

  activeReplaySessionFor(
    windowId?: number,
    embeddedId?: string,
  ): string | null {
    const session = this.replaySession
    if (!this.child?.connected || !session || session.embeddedId !== embeddedId)
      return null
    return session.windowId === undefined || session.windowId === windowId
      ? session.id
      : null
  }

  /** 只有当前记录器公开的会话可以接收浏览器动作。 */
  recordReplayAction(
    session: string,
    event: RecordedBrowserEvent,
    windowId?: number,
    embeddedId?: string,
  ): Promise<boolean> {
    const child = this.child
    if (
      !child?.connected ||
      session !== this.activeReplaySessionFor(windowId, embeddedId)
    )
      return Promise.resolve(false)
    return new Promise((resolve) => {
      const action = 'operation' in event ? event.operation : event.action
      const id = action === 'mark' ? randomUUID() : undefined
      const finish = (accepted: boolean) => {
        if (timer) clearTimeout(timer)
        child.off('message', receive)
        resolve(accepted)
      }
      const receive = (input: unknown) => {
        if (!input || typeof input !== 'object') return
        const reply = input as {
          type?: string
          id?: string
          accepted?: boolean
        }
        if (
          reply.type === 'skill-recorder:replay-accepted' &&
          reply.id === id
        ) {
          finish(reply.accepted === true)
        }
      }
      const timer = id ? setTimeout(() => finish(false), 1200) : null
      if (id) child.on('message', receive)
      child.send(
        { type: 'skill-recorder:replay-action', session, event, id },
        (error) => {
          if (error)
            logger.warn('转发技能录制动作失败', {
              function: 'recordReplayAction',
              session,
              action,
              exceptionType: error.name,
              message: error.message,
              stack: error.stack,
            })
          if (error || !id) finish(!error)
        },
      )
    })
  }

  /** 多个页面同时点击也只启动一次；已有窗口通过私有进程通道显示到前台。 */
  launch(
    presentation: 'window' | 'panel' = 'window',
  ): Promise<RecorderLaunchResult> {
    if (this.pending) return this.pending
    const task = this.openWindow(presentation)
    this.pending = task
    void task.then(
      () => {
        if (this.pending === task) this.pending = null
      },
      () => {
        if (this.pending === task) this.pending = null
      },
    )
    return task
  }

  async commandPanel(
    command: RecorderPanelCommand,
  ): Promise<Record<string, unknown>> {
    if (command.action === 'connect') await this.launch('panel')
    const child = this.child
    if (!child?.connected || child.killed || child.exitCode !== null) {
      if (command.action === 'close') return { ok: true }
      throw new RecorderLaunchError('录制器连接已断开，请重新打开录制面板。')
    }
    if (
      (command.action === 'pause' || command.action === 'resume') &&
      !this.childSupportsPanelPause
    ) {
      return {
        ok: false,
        error: '当前录制器版本不支持暂停和继续，请更新录制器后重新打开侧栏。',
      }
    }
    if (command.window?.embeddedId && !this.childSupportsEmbeddedRecording) {
      return { ok: false, error: '请更新并重启本地录制服务以使用内嵌录制。' }
    }

    return this.sendRecorderCommand(child, 'panel', command)
  }

  async readAutomationTaskDocument(sessionId: string) {
    const result = await this.commandAnalysis({ action: 'status', sessionId })
    const status = recordingAnalysisStatusSchema.safeParse(result.status)
    return result.ok === true && status.success && status.data.phase === 'ready'
      ? status.data.markdown
      : undefined
  }

  async commandAnalysis(command: RecordingAnalysisCommand) {
    await this.launch('panel')
    const child = this.child
    if (!child?.connected || child.killed || child.exitCode !== null) {
      throw new RecorderLaunchError('录制器连接已断开，请重试。')
    }
    if (!this.childSupportsRecordingAnalysis) {
      throw new RecorderLaunchError(
        '当前录制器版本不支持分析录制，请更新录制器并重启本地服务。',
      )
    }
    if (command.action === 'start') {
      if (!this.childSupportsBrowserSkillCapabilities) {
        throw new RecorderLaunchError('请更新录制器以读取当前浏览器工具能力。')
      }
      return this.sendRecorderCommand(child, 'analysis', {
        ...command,
        browserCapabilities: browserSkillCapabilities(),
      })
    }
    return this.sendRecorderCommand(child, 'analysis', command)
  }

  private sendRecorderCommand(
    child: ChildProcess,
    channel: 'panel' | 'analysis',
    command: RecorderPanelCommand | RecordingAnalysisIpcCommand,
  ): Promise<Record<string, unknown>> {
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        child.off('message', onMessage)
        child.off('exit', onExit)
      }
      const fail = (error: Error) => {
        cleanup()
        reject(error)
      }
      const onMessage = (input: unknown) => {
        if (!input || typeof input !== 'object') return
        const message = input as {
          type?: unknown
          id?: unknown
          result?: unknown
        }
        if (
          message.type !== `skill-recorder:${channel}-response` ||
          message.id !== id
        )
          return
        if (!message.result || typeof message.result !== 'object') {
          fail(new RecorderLaunchError('录制器返回了无效的面板状态。'))
          return
        }
        cleanup()
        resolve(message.result as Record<string, unknown>)
      }
      const onExit = () => fail(new RecorderLaunchError('录制器进程已退出。'))
      const timer = setTimeout(
        () => fail(new RecorderLaunchError('录制器响应超时。')),
        30_000,
      )
      child.on('message', onMessage)
      child.once('exit', onExit)
      child.send(
        { type: `skill-recorder:${channel}-request`, id, command },
        (error) => {
          if (error) fail(error)
        },
      )
    })
  }

  private async openWindow(
    presentation: 'window' | 'panel',
  ): Promise<RecorderLaunchResult> {
    let stage = '定位记录器资源'
    let root: string | undefined
    let logFile: string | undefined
    try {
      const existing = this.child
      if (existing?.pid && existing.exitCode === null && !existing.killed) {
        stage = '显示已有录制窗口'
        if (presentation === 'window') {
          await new Promise<void>((resolve, reject) => {
            existing.send({ type: 'skill-recorder:show' }, (error) => {
              if (error) reject(error)
              else resolve()
            })
          })
        }
        return { status: 'running', pid: existing.pid }
      }
      root = resolveRecorderProject(this.options)
      stage = '校验本地记录器运行时'
      const runtime = await (
        this.options.prepareRuntime ?? prepareReviewedRuntime
      )(root)
      const logDir = this.options.logDirectory ?? path.join(root, 'log')
      mkdirSync(logDir, { recursive: true })
      logFile = path.join(
        logDir,
        `browser-launch-${new Date().toISOString().replace(/[:.]/g, '-')}.log`,
      )
      const fd = openSync(logFile, 'a')
      let child: ChildProcess
      stage = '启动记录器进程'
      try {
        child = (this.options.spawnProcess ?? spawn)(
          runtime.executable,
          [root],
          {
            cwd: root,
            env: {
              ...runtime.env,
              SKILL_RECORDER_LOG_DIR: logDir,
              SKILL_RECORDER_PANEL: presentation === 'panel' ? '1' : undefined,
            },
            windowsHide: true,
            stdio: ['ignore', fd, fd, 'ipc'],
          },
        )
      } finally {
        closeSync(fd)
      }
      this.child = child
      this.childSupportsPanelPause = false
      this.childSupportsRecordingAnalysis = false
      this.childSupportsBrowserSkillCapabilities = false
      this.childSupportsEmbeddedRecording = false
      const skillStore = new RecorderSkillStore()
      // 密钥不经过浏览器页面或 HTTP 接口；子进程每次执行 AI 任务时按需读取。
      child.on('message', (input: unknown) => {
        if (!input || typeof input !== 'object') return
        const message = input as {
          type?: unknown
          id?: unknown
          saveId?: unknown
          name?: unknown
          markdown?: unknown
          replay?: unknown
          session?: unknown
          windowId?: unknown
          embeddedId?: unknown
          canRecordEmbedded?: unknown
          canPausePanel?: unknown
          canAnalyzeRecording?: unknown
          canUseBrowserSkillCapabilities?: unknown
        }
        if (message.type === 'skill-recorder:ready' && this.child === child) {
          this.childSupportsPanelPause = message.canPausePanel === true
          this.childSupportsRecordingAnalysis =
            message.canAnalyzeRecording === true
          this.childSupportsBrowserSkillCapabilities =
            message.canUseBrowserSkillCapabilities === true
          this.childSupportsEmbeddedRecording =
            message.canRecordEmbedded === true
        }
        if (
          message.type === 'skill-recorder:replay-session' &&
          this.child === child
        ) {
          const windowId = recordingWindowIdSchema
            .optional()
            .safeParse(message.windowId)
          const embeddedId = z
            .string()
            .uuid()
            .optional()
            .safeParse(message.embeddedId)
          this.replaySession =
            typeof message.session === 'string' &&
            windowId.success &&
            embeddedId.success
              ? {
                  id: message.session,
                  windowId: windowId.data,
                  embeddedId: embeddedId.data,
                }
              : null
          return
        }
        if (typeof message.id !== 'string' || message.id.length > 128) return
        if (message.type === 'skill-recorder:config-request') {
          void this.sendModelConfiguration(child, message.id)
        } else if (message.type === 'skill-recorder:save-request') {
          void this.saveRecorderSkill(child, message.id, skillStore, {
            saveId: message.saveId,
            name: message.name,
            markdown: message.markdown,
            ...(message.replay !== undefined && { replay: message.replay }),
          })
        }
      })
      child.on('error', (error) =>
        logger.error('技能记录器进程通信失败', {
          function: 'SkillRecorderLauncher.openWindow',
          pid: child.pid,
          exceptionType: error.name,
          message: error.message,
          stack: error.stack,
          logFile,
        }),
      )
      child.once('exit', (code, signal) => {
        if (this.child === child) {
          this.child = null
          this.replaySession = null
        }
        logger.info('技能记录器进程已退出', {
          function: 'SkillRecorderLauncher.openWindow',
          pid: child.pid,
          code,
          signal,
          logFile,
        })
      })
      stage = '等待录制窗口就绪'
      await this.waitForWindow(child, logFile)
      if (!child.pid) throw new Error('记录器没有有效的进程编号。')
      logger.info('浏览器已打开技能记录器', {
        function: 'SkillRecorderLauncher.openWindow',
        root,
        pid: child.pid,
        logFile,
      })
      return { status: 'launched', pid: child.pid }
    } catch (error) {
      logger.error('打开技能记录器失败', {
        function: 'SkillRecorderLauncher.openWindow',
        stage,
        root,
        logFile,
        exceptionType: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      })
      if (error instanceof RecorderLaunchError) throw error
      throw new RecorderLaunchError(
        `无法打开技能记录器：${error instanceof Error ? error.message : String(error)}${logFile ? `\n启动日志：${logFile}` : ''}`,
        logFile,
        { cause: error },
      )
    }
  }

  /** 保存和目录校验由浏览器负责，只回传文件位置，不回传文档正文。 */
  private async saveRecorderSkill(
    child: ChildProcess,
    id: string,
    store: RecorderSkillStore,
    input: unknown,
  ): Promise<void> {
    let reply: object
    try {
      const result = await store.save(input)
      logger.info('录制器技能已保存到浏览器技能库', {
        function: 'SkillRecorderLauncher.saveRecorderSkill',
        pid: child.pid,
        skillId: result.id,
        path: result.path,
      })
      reply = {
        type: 'skill-recorder:save-response',
        id,
        ok: true,
        path: result.path,
        skillId: result.id,
      }
    } catch (error) {
      logger.error('保存录制器技能失败', {
        function: 'SkillRecorderLauncher.saveRecorderSkill',
        pid: child.pid,
        exceptionType: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      })
      reply = {
        type: 'skill-recorder:save-response',
        id,
        ok: false,
        error:
          error instanceof SkillError
            ? error.message
            : '无法写入浏览器技能库，请检查目录权限和磁盘空间后重试。',
      }
    }
    if (!child.connected || child.killed || child.exitCode !== null) return
    child.send(reply, (error) => {
      if (error)
        logger.error('发送技能保存结果失败', {
          function: 'SkillRecorderLauncher.saveRecorderSkill',
          pid: child.pid,
          exceptionType: error.name,
          message: error.message,
          stack: error.stack,
        })
    })
  }

  /** 浏览器配置读取失败必须明确返回，禁止记录器继续使用自己的旧密钥或模型。 */
  private async sendModelConfiguration(
    child: ChildProcess,
    id: string,
  ): Promise<void> {
    let reply: object
    try {
      const configuration = await (
        this.options.loadModelConfig ?? loadBrowserModelConfiguration
      )()
      reply = {
        type: 'skill-recorder:config-response',
        id,
        ok: true,
        ...configuration,
      }
    } catch (error) {
      const message =
        error instanceof BrowserModelConfigError
          ? error.message
          : '读取 AI 浏览器模型配置失败，请检查浏览器本地服务日志。'
      logger.error('向技能记录器提供模型配置失败', {
        function: 'SkillRecorderLauncher.sendModelConfiguration',
        pid: child.pid,
        exceptionType: error instanceof Error ? error.name : typeof error,
        message,
        stack:
          error instanceof Error
            ? error.stack
                ?.split('\n')
                .filter((line) => /^\s+at\s/.test(line))
                .join('\n')
            : undefined,
      })
      reply = {
        type: 'skill-recorder:config-response',
        id,
        ok: false,
        code:
          error instanceof BrowserModelConfigError
            ? error.code
            : 'CONFIG_READ_FAILED',
        error: message,
      }
    }
    if (!child.connected || child.killed || child.exitCode !== null) return
    child.send(reply, (error) => {
      if (error)
        logger.error('发送浏览器模型配置失败', {
          function: 'SkillRecorderLauncher.sendModelConfiguration',
          pid: child.pid,
          exceptionType: error.name,
          message: error.message,
          stack: error.stack,
        })
    })
  }

  /** 以窗口页面加载完成的握手为准，拒绝仅进程创建成功却没有可用界面的假成功。 */
  private waitForWindow(child: ChildProcess, logFile: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer)
        child.off('message', onMessage)
        child.off('error', onError)
        child.off('exit', onExit)
        if (error) {
          if (this.child === child) this.child = null
          child.kill()
          reject(error)
        } else resolve()
      }
      const onMessage = (value: unknown) => {
        if (
          value &&
          typeof value === 'object' &&
          'type' in value &&
          value.type === 'skill-recorder:ready'
        ) {
          finish()
        }
      }
      const onError = (error: Error) => finish(error)
      const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
        finish(
          new Error(
            `录制器在窗口就绪前退出，退出码 ${code}，信号 ${signal}。请查看 ${logFile}`,
          ),
        )
      const timer = setTimeout(
        () =>
          finish(new Error('等待技能记录器窗口超时，请查看启动日志后重试。')),
        this.options.startupTimeoutMs ?? 20_000,
      )
      child.on('message', onMessage)
      child.once('error', onError)
      child.once('exit', onExit)
    })
  }
}
