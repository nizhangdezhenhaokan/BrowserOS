/** 录制器启动属于本地应用操作，沿用可信来源校验，不接受任意命令或路径。 */

import path from 'node:path'
import {
  recorderPanelActionSchema,
  recordingWindowIdSchema,
  recordingWindowSchema,
  replayEventSchema,
} from '@browseros/shared/schemas/recorded-replay'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  RecorderLaunchError,
  type RecorderLaunchResult,
  SkillRecorderLauncher,
} from '../services/skill-recorder-launcher'
import type { Env } from '../types'
import { isAllowedOrigin } from '../utils/cors'
import { requireTrustedAppOrigin } from '../utils/request-auth'

const panelCommandSchema = z
  .object({
    action: recorderPanelActionSchema,
    panelId: z.string().uuid(),
    window: recordingWindowSchema.optional(),
    privacyAcknowledged: z.boolean().optional(),
  })
  .strict()

const replayRequest = z.object({
  session: z.string().max(128),
  windowId: recordingWindowIdSchema.optional(),
  event: replayEventSchema,
})

/** 登录地址只保留回放所需的导航信息，常见凭据参数不进入技能包。 */
function recordedUrl(url: string): string {
  const address = new URL(url)
  for (const name of [...address.searchParams.keys()]) {
    if (
      /token|password|secret|credential|session|^(code|key|auth)$/i.test(name)
    ) {
      address.searchParams.delete(name)
    }
  }
  if (
    /[?&#](?:[^=&#]*)(?:token|secret|password|session|code)=/i.test(
      address.hash,
    )
  )
    address.hash = ''
  return address.href
}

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
    .get('/replay', (c) => {
      c.header('Cache-Control', 'no-store')
      const value = c.req.query('windowId')
      const windowId = value === undefined ? undefined : Number(value)
      if (
        value !== undefined &&
        (!/^\d+$/.test(value) ||
          !recordingWindowIdSchema.safeParse(windowId).success)
      ) {
        return c.json({ session: null })
      }
      return c.json({ session: launcher.activeReplaySessionFor(windowId) })
    })
    .post('/replay', bodyLimit({ maxSize: 24_000 }), async (c) => {
      const origin = c.req.header('origin') ?? ''
      if (!origin.startsWith('chrome-extension://') || !isAllowedOrigin(origin))
        return c.json({ error: '仅浏览器扩展可以提交录制动作' }, 403)
      const request = replayRequest.safeParse(
        await c.req.json().catch(() => null),
      )
      if (!request.success) return c.json({ error: '录制动作无效' }, 400)
      const { session, event, windowId } = request.data
      const accepted = await launcher.recordReplayAction(
        session,
        {
          ...event,
          url: recordedUrl(event.url),
          ...(event.frame && { frame: recordedUrl(event.frame) }),
        },
        windowId,
      )
      return c.json({ accepted }, accepted ? 200 : 409)
    })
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
    .post('/panel', async (c) => {
      const command = panelCommandSchema.safeParse(
        await c.req.json().catch(() => null),
      )
      if (
        !command.success ||
        (command.data.action === 'start' && !command.data.window)
      )
        return c.json({ ok: false, error: '录制面板请求无效。' }, 400)
      try {
        return c.json(await launcher.commandPanel(command.data))
      } catch (error) {
        return c.json(
          {
            ok: false,
            error:
              error instanceof RecorderLaunchError
                ? error.message
                : '无法连接录制器，请检查本地服务后重试。',
          },
          503,
        )
      }
    })
}
