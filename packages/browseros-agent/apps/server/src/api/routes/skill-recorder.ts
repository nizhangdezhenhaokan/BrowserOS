/** 录制器启动属于本地应用操作，沿用可信来源校验，不接受任意命令或路径。 */

import path from 'node:path'
import type { BrowserSession } from '@browseros/browser-core'
import {
  type BrowserOperationInput,
  browserOperationInputSchema,
  recordedReplayEventSchema,
  recorderPanelActionSchema,
  recordingAnalysisCommandSchema,
  recordingWindowIdSchema,
  recordingWindowSchema,
} from '@browseros/shared/schemas/recorded-replay'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { RecorderPageObserver } from '../services/recorder-page-observer'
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
  embeddedId: z.string().uuid().optional(),
  event: z.union([recordedReplayEventSchema, browserOperationInputSchema]),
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

async function recordedOperation(
  event: BrowserOperationInput,
  windowId: number,
  observer?: RecorderPageObserver,
) {
  const sanitized = {
    ...event,
    ...(event.url && { url: recordedUrl(event.url) }),
  }
  if (observer) return observer.classify(windowId, sanitized)
  return {
    ...sanitized,
    operation:
      sanitized.operation === 'history_traverse'
        ? ('navigate' as const)
        : sanitized.operation,
  }
}

export function createSkillRecorderRoutes(
  options: {
    resourcesDir?: string
    executionDir?: string
    browser?: BrowserSession
    launch?: () => Promise<RecorderLaunchResult>
    launcher?: SkillRecorderLauncher
  } = {},
) {
  const launcher =
    options.launcher ??
    new SkillRecorderLauncher({
      resourcesDir: options.resourcesDir,
      logDirectory: options.executionDir
        ? path.join(options.executionDir, 'skill-recorder', 'log')
        : undefined,
    })
  const launch = options.launch ?? (() => launcher.launch())
  const observer =
    options.browser && new RecorderPageObserver(options.browser, launcher)
  let observedPanelId: string | undefined
  return new Hono<Env>()
    .use('/*', requireTrustedAppOrigin())
    .get('/replay', (c) => {
      c.header('Cache-Control', 'no-store')
      const value = c.req.query('windowId')
      const embeddedId = z
        .string()
        .uuid()
        .optional()
        .safeParse(c.req.query('embeddedId'))
      const windowId = value === undefined ? undefined : Number(value)
      if (
        value !== undefined &&
        (!/^\d+$/.test(value) ||
          !recordingWindowIdSchema.safeParse(windowId).success)
      ) {
        return c.json({ session: null })
      }
      return c.json({
        session: embeddedId.success
          ? launcher.activeReplaySessionFor(windowId, embeddedId.data)
          : null,
      })
    })
    .post('/replay', bodyLimit({ maxSize: 24_000 }), async (c) => {
      const origin = c.req.header('origin') ?? ''
      if (!origin.startsWith('chrome-extension://') || !isAllowedOrigin(origin))
        return c.json({ error: '仅浏览器扩展可以提交录制动作' }, 403)
      const request = replayRequest.safeParse(
        await c.req.json().catch(() => null),
      )
      if (!request.success) return c.json({ error: '录制动作无效' }, 400)
      const { session, event, windowId, embeddedId } = request.data
      if ('operation' in event) {
        if (
          windowId === undefined ||
          launcher.activeReplaySessionFor(windowId, embeddedId) !== session
        )
          return c.json({ accepted: false }, 409)
        const pageObserver = embeddedId ? undefined : observer
        const operation = await recordedOperation(event, windowId, pageObserver)
        const accepted = await launcher.recordReplayAction(
          session,
          operation,
          windowId,
          embeddedId,
        )
        if (accepted && event.operation === 'switch_tab')
          void pageObserver?.watch(windowId, event.tab)
        return c.json({ accepted }, accepted ? 200 : 409)
      }
      const accepted = await launcher.recordReplayAction(
        session,
        {
          ...event,
          url: recordedUrl(event.url),
          ...(event.frame && { frame: recordedUrl(event.frame) }),
        },
        windowId,
        embeddedId,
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
    .post('/analysis', bodyLimit({ maxSize: 2_048 }), async (c) => {
      const command = recordingAnalysisCommandSchema.safeParse(
        await c.req.json().catch(() => null),
      )
      if (!command.success) {
        return c.json({ ok: false, error: '录制分析请求无效。' }, 400)
      }
      try {
        return c.json(await launcher.commandAnalysis(command.data))
      } catch (error) {
        return c.json(
          {
            ok: false,
            error:
              error instanceof RecorderLaunchError
                ? error.message
                : '无法连接录制分析服务，请重试。',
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
        (command.data.action === 'start' && !command.data.window) ||
        (command.data.window?.embeddedId !== undefined &&
          command.data.window.embeddedId !== command.data.panelId)
      )
        return c.json({ ok: false, error: '录制面板请求无效。' }, 400)
      try {
        const input = command.data
        const window = input.window
        if (window?.initialUrl)
          window.initialUrl = recordedUrl(window.initialUrl)
        const result = await launcher.commandPanel(input)
        if (
          result.ok &&
          input.action === 'start' &&
          !window?.embeddedId &&
          window?.tabId !== undefined &&
          launcher.activeReplaySessionFor(window.id)
        ) {
          observedPanelId = input.panelId
          void observer?.watch(window.id, window.tabId)
        }
        if (
          result.ok &&
          (input.action === 'stop' || input.action === 'close') &&
          input.panelId === observedPanelId
        ) {
          observer?.clear()
          observedPanelId = undefined
        }
        return c.json(result)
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
