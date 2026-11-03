/** 录制器启动属于本地应用操作，沿用可信来源校验，不接受任意命令或路径。 */

import path from 'node:path'
import { Hono } from 'hono'
import {
  RecorderLaunchError,
  type RecorderLaunchResult,
  SkillRecorderLauncher,
} from '../services/skill-recorder-launcher'
import type { Env } from '../types'
import { requireTrustedAppOrigin } from '../utils/request-auth'

export function createSkillRecorderRoutes(
  options: {
    resourcesDir?: string
    executionDir?: string
    launch?: () => Promise<RecorderLaunchResult>
  } = {},
) {
  const launcher = new SkillRecorderLauncher({
    resourcesDir: options.resourcesDir,
    logDirectory: options.executionDir
      ? path.join(options.executionDir, 'skill-recorder', 'log')
      : undefined,
  })
  const launch = options.launch ?? (() => launcher.launch())
  return new Hono<Env>()
    .use('/*', requireTrustedAppOrigin())
    .post('/launch', async (c) => {
      try {
        return c.json(await launch())
      } catch (error) {
        return c.json(
          {
            error: {
              code: 'RECORDER_LAUNCH_FAILED',
              message:
                error instanceof RecorderLaunchError
                  ? error.message
                  : '无法打开技能记录器，请检查本地服务日志。',
            },
          },
          503,
        )
      }
    })
}
