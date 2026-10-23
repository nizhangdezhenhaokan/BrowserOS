/**
 * Server 启动配置的加载入口，由 src/index.ts 在创建 Application 前调用。
 *
 * 处理顺序：解析 --config 参数 → 读取 Sidecar JSON → 转成 Server 配置并校验
 * → 检查生产构建必需的内联环境变量 → 返回可供 Application 使用的配置。
 *
 * Sidecar 是宿主 Chromium 或开发工具为随浏览器运行的后端进程提供的配置文件。
 * 端口和目录从该文件读取；本模块另外读取 AI SDK DevTools 的运行时开关。
 */
import {
  parseSidecarConfigFile,
  type SidecarConfig,
} from '@browseros/shared/schemas/sidecar-config'
import { Command } from 'commander'
import { z } from 'zod'
import { INLINED_ENV, REQUIRED_FOR_PRODUCTION } from './env'
import { VERSION } from './version'

// 端口必须是 1～65535 的整数。共享配置解析器已负责把纯数字字符串转换为数字。
// 不接受 0，因此当前配置不能通过端口 0 请求操作系统随机分配监听端口。
const portSchema = z.number().int().min(1).max(65535)

/** Server 内部使用的配置结构；既用于运行时校验，也用于推导 TypeScript 类型。 */
const ServerConfigSchema = z.object({
  // Server 连接 Chromium 的 CDP 端口，不是提供 HTTP 接口的监听端口。
  cdpPort: portSchema,
  // 本地 HTTP 服务端口，聊天、MCP、A2A 等接口通过这个服务提供。
  serverPort: portSchema,
  // 内部智能体服务端口字段，目前与 serverPort 相同，共用一个 HTTP 服务。
  agentPort: portSchema,
  // 保留的扩展端口字段允许为 null；当前转换逻辑固定传入 null。
  extensionPort: portSchema.nullable(),
  // 打包资源根目录，例如数据库迁移和其他随程序分发的资源。
  resourcesDir: z.string().min(1),
  // 可选的安装目录；上层应用可用它定位安装目录下的技能文件夹。
  installationDir: z.string().min(1).optional(),
  // 日志等执行输出所在的目录。目录字符串不能为空。
  executionDir: z.string().min(1),
  // Sidecar 中声明的 MCP 远程访问开关；缺省值在配置转换时设为 false。
  mcpAllowRemote: z.boolean(),
  // 宿主可选提供的实例元数据，不作为启动必需条件。
  instanceClientId: z.string().optional(),
  instanceInstallId: z.string().optional(),
  instanceBrowserosVersion: z.string().optional(),
  instanceChromiumVersion: z.string().optional(),
  // 是否启用 AI SDK DevTools，由运行时环境变量显式控制。
  aiSdkDevtoolsEnabled: z.boolean(),
})

// 从上面的校验结构推导静态类型，避免类型声明和实际校验规则分别维护。
export type ServerConfig = z.infer<typeof ServerConfigSchema>

/**
 * 带判别字段的结果类型：ok 为 true 时读取 value，为 false 时读取 error。
 * 调用方通过 if (!result.ok) 即可区分失败，配置错误由此逐层返回给启动入口。
 */
export type ConfigResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string }

/** 命令行解析后的最小结果；具体端口和目录留给配置文件提供。 */
interface ParsedCliArgs {
  configPath: string
}

/**
 * 加载并校验完整配置；默认读取真实进程参数，也允许测试传入自定义参数数组。
 * 普通配置错误通过 ConfigResult 返回，由 index.ts 决定日志输出和退出码。
 * --help、--version 属于命令行的正常退出分支，会在解析阶段直接结束进程。
 */
export function loadServerConfig(
  argv: string[] = process.argv,
): ConfigResult<ServerConfig> {
  // 第一步：找到 --config 指定的 JSON 文件路径。
  const cli = parseCliArgs(argv)
  if (!cli.ok) return cli

  // 第二步：共享解析器负责读取 JSON、校验基础结构和规范化字段。
  // 配置文件路径相对于进程工作目录解析；文件内的相对目录则相对于配置文件所在目录解析。
  const sidecar = parseSidecarConfigFile(cli.value.configPath)
  if (!sidecar.ok) return sidecar

  // 第三步：将宿主配置的分组字段转换成 Server 使用的扁平字段，并检查必填项。
  const projected = projectServerConfig(sidecar.value)
  if (!projected.ok) return projected

  // 第四步：生产模式下检查 env.ts 声明的构建必需配置。
  const inlinedValidation = validateInlinedEnv()
  if (!inlinedValidation.ok) return inlinedValidation

  return projected
}

/** 使用 Commander 解析命令行，只接受本程序声明的选项。 */
function parseCliArgs(argv: string[]): ConfigResult<ParsedCliArgs> {
  const program = new Command()

  try {
    program
      .name('browseros-server')
      .description('BrowserOS Unified Server - MCP + Agent')
      // 注册 --version；--help 由 Commander 默认提供。
      .version(VERSION)
      // <path> 表示选项出现时必须带值；是否必须出现 --config，由下面的代码检查。
      .option('--config <path>', 'Path to sidecar JSON configuration file')
      // 禁止 Commander 重复打印错误，普通解析错误统一通过返回值交给启动入口处理。
      .configureOutput({ writeErr: () => {} })
      .exitOverride((err) => {
        // 帮助和版本信息正常输出后以 0 退出；解析错误抛出，交给下面的 catch 转换。
        if (err.exitCode === 0) process.exit(0)
        throw err
      })
      // toUserArgs 去掉运行时和脚本路径；from: 'user' 表示剩余数组直接作为用户参数解析。
      .parse(toUserArgs(argv), { from: 'user' })
  } catch (error: unknown) {
    // JavaScript 可以抛出任意值，因此同时处理 Error 和其他类型。
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: message }
  }

  // 取出解析结果并去除首尾空白，避免把全空格的路径当成有效配置。
  const opts = program.opts<{ config?: string }>()
  const configPath = cleanString(opts.config)
  if (program.getOptionValueSource('config') === 'cli' && !configPath) {
    // 用户显式传入了该选项，但规范化后没有有效路径。
    return { ok: false, error: '--config requires a path' }
  }
  if (!configPath) {
    // 未提供 --config 时不自行猜测文件路径，也不回退到固定端口。
    return { ok: false, error: '--config is required' }
  }

  return { ok: true, value: { configPath } }
}

/** 将共享 Sidecar 结构转换为此 Bun Server 实际需要的配置。 */
function projectServerConfig(
  sidecar: SidecarConfig,
): ConfigResult<ServerConfig> {
  // 共享结构允许多个产品按需提供字段；这里先集中报告本 Server 缺少的必填字段。
  const missing = requiredSidecarFields(sidecar)
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Invalid server sidecar configuration:\n${missing
        .map((field) => `  - ${field}: Required`)
        .join('\n')}`,
    }
  }

  // safeParse 返回成功或失败对象，不会因为校验失败而抛出异常。
  // 这里同时完成 snake_case → camelCase 的字段映射以及可选值的默认处理。
  const result = ServerConfigSchema.safeParse({
    cdpPort: sidecar.ports.cdp,
    serverPort: sidecar.ports.server,
    agentPort: sidecar.ports.server,
    extensionPort: null,
    resourcesDir: sidecar.directories.resources,
    installationDir: sidecar.directories.installation,
    executionDir: sidecar.directories.execution,
    mcpAllowRemote: sidecar.flags.allow_remote_in_mcp ?? false,
    instanceClientId: sidecar.instance.client_id,
    instanceInstallId: sidecar.instance.install_id,
    instanceBrowserosVersion: sidecar.instance.browseros_version,
    instanceChromiumVersion: sidecar.instance.chromium_version,
    // 只有字符串 'true' 才开启；未设置、'false'、'1' 等其他值均视为关闭。
    aiSdkDevtoolsEnabled: process.env.BROWSEROS_AI_SDK_DEVTOOLS === 'true',
  })
  if (!result.success) {
    // 将字段路径和校验原因整理成多行文本，供启动日志直接展示。
    return {
      ok: false,
      error: `Invalid server sidecar configuration:\n${formatZodIssues(
        result.error.issues,
      )}`,
    }
  }

  // 返回的是校验后的数据，而不是未经校验的原始 JSON。
  return { ok: true, value: result.data }
}

/** 收集缺失的必填字段名称；字段值是否有效由共享解析器和 ServerConfigSchema 检查。 */
function requiredSidecarFields(sidecar: SidecarConfig): string[] {
  const fields: Array<[string, unknown]> = [
    ['ports.server', sidecar.ports.server],
    ['ports.cdp', sidecar.ports.cdp],
    ['directories.resources', sidecar.directories.resources],
    ['directories.execution', sidecar.directories.execution],
  ]
  return (
    fields
      // 只把 undefined 视为缺失，避免与值的类型、范围校验混在一起。
      .filter(([, value]) => value === undefined)
      .map(([field]) => field)
  )
}

/**
 * 校验 env.ts 列出的生产构建必需内联值；开发和测试模式直接跳过。
 * 当前 REQUIRED_FOR_PRODUCTION 为空，因此暂时没有此类必填项；保留流程供后续扩展。
 * 这不是对所有环境变量的统一校验，A2A 等功能的配置在各自模块读取和处理。
 */
function validateInlinedEnv(): ConfigResult<void> {
  if (process.env.NODE_ENV !== 'production') {
    return { ok: true, value: undefined }
  }

  const missing: string[] = []
  for (const varName of REQUIRED_FOR_PRODUCTION) {
    // 从构建内联值表读取，而不是检查启动环境中是否存在同名变量。
    if (!INLINED_ENV[varName]) {
      missing.push(varName)
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing required environment variables for production:\n${missing.map((v) => `  - ${v}`).join('\n')}`,
    }
  }

  return { ok: true, value: undefined }
}

/**
 * 兼容三种参数形式，统一得到交给 Commander 的用户参数：
 * 1. ['--config', 'config.json']：已经是用户参数，直接返回。
 * 2. ['server.exe', '--config', 'config.json']：独立可执行程序，去掉第一个元素。
 * 3. ['bun', 'src/index.ts', '--config', 'config.json']：源码运行，去掉前两个元素。
 * 该函数根据前两项是否以 '-' 开头判断，不依赖可执行程序的具体名称。
 */
function toUserArgs(argv: string[]): string[] {
  if (argv.length === 0 || argv[0]?.startsWith('-')) return argv
  return argv[1]?.startsWith('-') ? argv.slice(1) : argv.slice(2)
}

/** 去除字符串首尾空白；空字符串或未传值统一返回 undefined。 */
function cleanString(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/** 将 Zod 校验问题转换成逐行说明，例如 "  - serverPort: ..."。 */
function formatZodIssues(issues: z.ZodIssue[]): string {
  return issues
    .map((issue) => {
      // 嵌套字段路径用点连接；没有具体字段路径时，以 config 表示整个配置对象。
      const path = issue.path.map(String).join('.') || 'config'
      return `  - ${path}: ${issue.message}`
    })
    .join('\n')
}
