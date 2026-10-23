/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Server 应用的生命周期管理模块。
 *
 * 调用关系：src/index.ts 读取并校验启动配置，再创建 Application 并调用 start()；
 * index.ts 同时将 SIGINT、SIGTERM 信号转交给 stop()。
 * 本文件负责组织初始化过程，具体 HTTP 路由、数据库操作和浏览器控制由各模块实现。
 *
 * 启动顺序：技能目录 → 日志与本地数据 → 数据库与身份 → CDP → HTTP → 服务发现文件。
 * 核心初始化失败会阻止启动；技能目录、持久身份或服务发现文件的部分失败允许降级运行。
 */

// Node 兼容 API：同步创建日志目录，以及解析绝对路径和相对路径。
import fs from 'node:fs'
import path from 'node:path'
// 浏览器控制分为两层：CdpBackend 负责协议连接，Browser 提供上层操作与共享会话。
import { CdpBackend } from '@browseros/browser-core/backends/cdp'
import { Browser } from '@browseros/browser-core/browser'
// 退出码同时是向 Chromium 宿主进程传递运行状态的约定。
import { EXIT_CODES } from '@browseros/shared/constants/exit-codes'
import { createHttpServer } from './api/server'
import type { ServerConfig } from './config'
import {
  cleanOldSessions,
  ensureBrowserosDir,
  getBrowserosDir,
  getDbPath,
  removeServerConfigSync,
  writeServerConfig,
} from './lib/browseros-dir'
import { initializeDb } from './lib/db'
import { identity } from './lib/identity'
import { loadOrCreateInstallationId } from './lib/installation-id'
import { logger } from './lib/logger'
import { isPortInUseError } from './lib/port-binding'
import { removeRetiredAutoConfiguredProvider } from './lib/providers/retired-provider-cleanup'
import {
  configureSkillsDirectory,
  ensureSkillsDirectory,
} from './lib/skills/registry'
import { VERSION } from './version'

export class Application {
  /** 已经由配置加载器校验过的启动参数，包括端口、资源目录和执行目录。 */
  private config: ServerConfig

  /** 构造函数只保存配置；文件读写、数据库连接等操作统一在 start() 中执行。 */
  constructor(config: ServerConfig) {
    this.config = config
  }

  /**
   * 按依赖顺序启动服务。
   *
   * HTTP 路由依赖数据库、身份信息和浏览器会话，因此必须在这些服务就绪后创建。
   * 此方法完成表示服务已启动，不表示进程结束；HTTP 监听和 CDP 连接继续维持运行。
   */
  async start(): Promise<void> {
    // 优先将技能根目录设为安装目录下的 .skills；没有安装目录配置时，使用资源目录。
    // configureSkillsDirectory 只设置路径，ensureSkillsDirectory 才创建并验证目录。
    const skillsDirectory = configureSkillsDirectory(
      this.config.installationDir ?? this.config.resourcesDir,
    )
    try {
      await ensureSkillsDirectory()
      logger.info('Local skills directory ready', { skillsDirectory })
    } catch (error) {
      // 技能功能初始化失败只记录警告，让浏览器操作和聊天等其他能力继续启动。
      logger.warn('Unable to initialize local skills directory', {
        skillsDirectory,
        error: String(error),
      })
    }
    logger.info(`Starting BrowserOS Server v${VERSION}`)
    // 将路径转成绝对路径打印，方便排查启动工作目录不同造成的资源或日志定位问题。
    logger.debug('Directory config', {
      executionDir: path.resolve(this.config.executionDir),
      resourcesDir: path.resolve(this.config.resourcesDir),
    })

    // 先准备日志、本地目录、数据库和安装身份，供后续 HTTP 服务及认证模块使用。
    await this.initCoreServices()

    // 配置加载阶段已有端口校验；这里再防御性检查，避免缺少 CDP 端口时继续启动。
    if (!this.config.cdpPort) {
      logger.error('CDP port is required in the sidecar config')
      process.exit(EXIT_CODES.GENERAL_ERROR)
    }

    // Server 作为 CDP 客户端连接已经运行的 Chromium；此处不会启动浏览器进程。
    const cdp = new CdpBackend({ port: this.config.cdpPort })
    try {
      logger.debug(`Connecting to CDP on port ${this.config.cdpPort}`)
      await cdp.connect()
      logger.info(`Connected to CDP on port ${this.config.cdpPort}`)
    } catch (error) {
      // 浏览器连接是核心依赖，连接失败时按错误类型输出诊断并终止当前进程。
      return this.handleStartupError('CDP', this.config.cdpPort, error)
    }

    // 将底层协议连接包装成浏览器操作对象；HTTP 业务与 MCP 工具共享同一浏览器会话。
    const browser = new Browser(cdp)
    const browserSession = browser.session

    try {
      // 创建 Hono 路由及 Bun HTTP 服务，对外提供聊天、MCP、A2A、配置管理等接口。
      await createHttpServer({
        // HTTP 服务端口与 CDP 端口职责不同，前者供调用方访问，后者用于连接 Chromium。
        port: this.config.serverPort,
        // 实际监听所有 IPv4 网卡；请求是否获准访问，还由 API 层的来源和权限校验决定。
        host: '0.0.0.0',
        version: VERSION,
        browser,
        browserSession,
        // 身份已在 initCoreServices() 中初始化，此时可以安全读取。
        browserosId: identity.getBrowserOSId(),
        // executionDir 用于执行相关输出；resourcesDir 用于查找打包资源和数据库迁移等。
        executionDir: this.config.executionDir,
        resourcesDir: this.config.resourcesDir,
        aiSdkDevtoolsEnabled: this.config.aiSdkDevtoolsEnabled,
        // HTTP 关闭接口最终复用同一退出流程，reason 用于日志记录和退出码选择。
        onShutdown: () => this.stop('shutdown-endpoint'),
      })
    } catch (error) {
      // handleStartupError 的返回类型为 never，调用后会退出，不会继续写入服务发现文件。
      this.handleStartupError('HTTP server', this.config.serverPort, error)
    }

    try {
      // HTTP 已成功监听后再发布服务发现文件，供需要自动发现本地服务的调用方读取。
      // 发布的是本机访问地址；它不改变上面 host 配置所决定的实际监听范围。
      await writeServerConfig({
        server_port: this.config.serverPort,
        cdp_port: this.config.cdpPort ?? undefined,
        url: `http://127.0.0.1:${this.config.serverPort}`,
        server_version: VERSION,
        // 宿主传入的浏览器版本信息可为空，不影响 Server 自身的运行。
        browseros_version: this.config.instanceBrowserosVersion,
        chromium_version: this.config.instanceChromiumVersion,
        browseros_id: identity.getBrowserOSId(),
      })
    } catch (error) {
      // 写文件失败会影响自动发现，但已经启动的 HTTP 服务仍可通过已知地址访问。
      logger.warn('Failed to write server config for auto-discovery', {
        error: error instanceof Error ? error.message : String(error),
      })
    }

    logger.info(
      `HTTP server listening on http://127.0.0.1:${this.config.serverPort}`,
    )
    logger.info(
      `Health endpoint: http://127.0.0.1:${this.config.serverPort}/system/health`,
    )

    // 将可访问的服务地址集中输出，便于开发和安装版日志排查。
    this.logStartupSummary()
  }

  /**
   * 删除服务发现信息后，立即退出当前 Server 进程。
   *
   * 这是进程级退出，并非逐个等待 HTTP 请求结束、关闭 CDP 或关闭数据库的异步流程；
   * 进程终止后，其套接字和文件句柄由操作系统回收。
   * @param reason 退出来源，例如操作系统信号或 HTTP 关闭接口。
   */
  stop(reason?: string): void {
    logger.info('Shutting down server...', { reason })
    // 必须同步删除，避免在异步删除完成之前 process.exit() 已终止进程，留下失效地址。
    removeServerConfigSync()

    // 立即退出以释放端口。按宿主约定，信号退出使用非零状态，提示 Chromium 重启服务；
    // HTTP 主动关闭等其他来源返回成功状态，表示正常退出。
    const code =
      reason === 'SIGTERM' || reason === 'SIGINT'
        ? EXIT_CODES.SIGNAL_KILL
        : EXIT_CODES.SUCCESS
    process.exit(code)
  }

  /**
   * 初始化无需浏览器连接即可准备的进程级服务。
   * 数据库或本地基础目录无法准备时，异常交给 index.ts 的启动错误处理逻辑。
   */
  private async initCoreServices(): Promise<void> {
    // 尽早配置文件日志，让后续初始化过程也能记录到执行目录下的日志文件。
    this.configureLogDirectory()
    // 创建产品数据目录中的会话目录和工具输出目录；不等同于 installationDir。
    await ensureBrowserosDir()
    // 按保留策略清理过期的会话文件夹，此处不是删除数据库中的聊天历史。
    await cleanOldSessions()

    // 打开进程共享的 SQLite 数据库，并应用可用的迁移。
    // 数据库文件路径由产品数据目录决定；资源目录用于定位安装包中携带的迁移文件。
    initializeDb({
      dbPath: getDbPath(),
      resourcesDir: this.config.resourcesDir,
    })
    // 清理精确匹配旧自动配置的退役模型提供商，保留不匹配该旧配置的用户记录。
    // 此操作需要读取数据库，因此安排在 initializeDb() 之后。
    await removeRetiredAutoConfiguredProvider()

    let installationId: string | undefined
    try {
      // 从产品数据目录的 installation.json 读取稳定安装 ID；文件不存在时创建。
      // 该 ID 应跨 Server 重启保持一致，因此不能每次启动都重新生成。
      installationId = await loadOrCreateInstallationId(getBrowserosDir())
    } catch (error) {
      // 保留损坏的身份文件，避免静默覆盖造成安装身份变化。
      // 此时 installationId 保持 undefined，下面的身份服务会生成仅本进程使用的临时 ID。
      logger.error('Installation identity unavailable', {
        error: error instanceof Error ? error.message : String(error),
      })
    }

    // 优先使用持久安装 ID；读取失败时降级为临时 ID，使其他服务仍可初始化。
    identity.initialize({
      installId: installationId,
    })

    const browserosId = identity.getBrowserOSId()
    logger.info('BrowserOS ID initialized', {
      // 日志仅显示前 12 个字符；durable 表示是否成功获得持久安装 ID。
      browserosId: browserosId.slice(0, 12),
      durable: !!installationId,
    })
  }

  /** 配置日志输出目录；写文件日志不可用时保留控制台日志，不阻止服务启动。 */
  private configureLogDirectory(): void {
    const logDir = this.config.executionDir
    // 相对目录以进程工作目录为基准，不是以 main.ts 文件所在位置为基准。
    const resolvedDir = path.isAbsolute(logDir)
      ? logDir
      : path.resolve(process.cwd(), logDir)

    try {
      // 同步创建目录，确保设置日志文件目标前，父目录已经存在。
      fs.mkdirSync(resolvedDir, { recursive: true })
      // 日志模块负责文件名、异步写入及启动时的日志轮换。
      logger.setLogFile(resolvedDir)
    } catch (error) {
      // 文件日志尚未可靠建立，直接使用控制台报告目录或权限问题。
      console.warn(
        `Failed to configure log directory ${resolvedDir}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  /**
   * 统一处理 CDP 和 HTTP 的致命启动错误。
   * 返回 never 表示该方法始终终止进程，调用方不应期待它返回正常结果。
   */
  private handleStartupError(
    serverName: string,
    port: number,
    error: unknown,
  ): never {
    // catch 接收的值可能不是 Error，统一转成可记录的字符串。
    const errorMsg = error instanceof Error ? error.message : String(error)
    logger.error(`Failed to start ${serverName}`, { port, error: errorMsg })
    // 同时写入标准错误输出，即使文件日志不可用，宿主也能获取启动失败原因。
    console.error(
      `[FATAL] Failed to start ${serverName} on port ${port}: ${errorMsg}`,
    )

    if (isPortInUseError(error)) {
      // 单独的端口冲突退出码让 Chromium 宿主知道应尝试其他端口。
      console.error(
        `[FATAL] Port ${port} is already in use. Chromium should try a different port.`,
      )
      process.exit(EXIT_CODES.PORT_CONFLICT)
    }

    // 其他启动错误使用通用失败退出码，交由宿主的重启策略处理。
    process.exit(EXIT_CODES.GENERAL_ERROR)
  }

  /** 打印简洁的启动摘要，显示供本机调用方使用的 HTTP 地址。 */
  private logStartupSummary(): void {
    logger.info('')
    logger.info('Services running:')
    logger.info(`  HTTP Server: http://127.0.0.1:${this.config.serverPort}`)
    logger.info('')
  }
}
