import { createStaticHostLifecycle } from '@browseros/harness-boot/lifecycle/static-host-lifecycle'
import { runNativeHost } from './native-host'
import { parseNativeLaunchConfig } from './native-launch-config'
import { createNativeProductOptions } from './native-product-bootstrap'
import {
  readNativeProductBrowserOptions,
  readNativeProductExpertModelOptions,
} from './native-product-browser-config'
import {
  type NativeProductChatOptions,
  readNativeProductChatOptions,
} from './native-product-chat-config'
import { readNativeInspection } from './native-product-diagnostics'
import {
  type NativeProductExpertOptions,
  readNativeProductExpertOptions,
} from './native-product-expert-config'
import { readNativeProductJobs } from './native-product-jobs-config'
import { readNativeProductMcp } from './native-product-mcp-config'
import { resolveNativePluginPolicy } from './native-product-plugin-config'
import { readNativeProductSkills } from './native-product-skill-config'

try {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Native Host requires Windows x64')
  const config = parseNativeLaunchConfig(process.argv.slice(2))
  // 可选模型路由在 Boot 获取 SQLite 写入资格前完成启动检查。
  let chat: NativeProductChatOptions | undefined
  try {
    chat = await readNativeProductChatOptions(
      process.env,
      config.identity.profileBinding,
    )
  } catch {
    console.warn('Native Host 文本对话配置无效，已禁用本次文本发送')
  }
  let experts: NativeProductExpertOptions | undefined
  try {
    experts = await readNativeProductExpertOptions(
      process.env,
      config.identity.profileBinding,
    )
  } catch {
    console.warn('Native Host 专家启动配置无效，已禁用本次专家发现')
  }
  const taskEnabled = !!experts?.taskGrants.length
  const browser = await readNativeProductBrowserOptions(
    process.env,
    taskEnabled,
  )
  let expertModel: typeof browser
  if (taskEnabled && !browser) {
    try {
      expertModel = await readNativeProductExpertModelOptions(process.env)
    } catch {
      console.warn('Native Host 专家模型配置无效，已禁用本次任务发送')
    }
  }
  const inspection = await readNativeInspection(
    process.env,
    config.identity.profileBinding,
  ).catch(() => {
    console.warn('Native Host 诊断授权不可用')
    return undefined
  })
  const jobs = await readNativeProductJobs(
    process.env,
    config.identity.profileBinding,
  ).catch(() => {
    console.warn('Native Host 后台任务授权不可用')
    return undefined
  })
  const skills = await readNativeProductSkills(
    process.env,
    config.identity.profileBinding,
  ).catch(() => {
    console.warn('Native Host 技能授权不可用')
    return undefined
  })
  const mcp = await readNativeProductMcp(
    process.env,
    config.identity.profileBinding,
  ).catch(() => {
    console.warn('Native Host MCP 授权不可用')
    return undefined
  })
  const policy = await resolveNativePluginPolicy(
    process.env,
    config.identity.profileBinding,
  )
  if (policy.plugins === null) console.warn('Native Host 插件配置不可用')
  await runNativeHost({
    identity: config.identity,
    ...createNativeProductOptions(config, browser, experts, expertModel, chat, {
      ...policy,
      ...(inspection && { inspection }),
      ...(jobs && { jobs }),
      ...(skills && { skills }),
      ...(mcp && { mcp }),
    }),
    createHost: createStaticHostLifecycle,
  })
} catch (error) {
  // stdout 专用于私有 IPC，启动或收尾错误发往 stderr。
  console.error(error instanceof Error ? error.message : 'Native Host failed')
  process.exitCode = 1
}
