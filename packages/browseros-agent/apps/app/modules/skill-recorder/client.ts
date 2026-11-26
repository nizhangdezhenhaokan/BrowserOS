import {
  automationRecordingResultSchema,
  type RecorderPanelAction,
  type RecordingAnalysisCommand,
  type RecordingWindow,
  recorderPanelEventSchema,
  recordingAnalysisStatusSchema,
} from '@browseros/shared/schemas/recorded-replay'
import { z } from 'zod'
import { isIncognitoWindow } from '@/lib/browseros/incognito'

const panelStatusSchema = z.object({
  recording: z.boolean(),
  paused: z.boolean().default(false),
  saving: z.boolean().default(false),
  startedAt: z.number().nullable(),
  elapsedMs: z.number().nonnegative().optional(),
  eventCount: z.number().int().nonnegative(),
  processing: z.boolean(),
  canReview: z.boolean(),
  privacyWarningRequired: z.boolean(),
  events: z.array(recorderPanelEventSchema),
  result: automationRecordingResultSchema.optional(),
})

export type RecorderPanelStatus = z.infer<typeof panelStatusSchema>

export type { RecorderPanelAction } from '@browseros/shared/schemas/recorded-replay'

export async function executeAutomationTask(
  baseUrl: string,
  task: { sessionId: string; taskName: string },
) {
  const response = await fetch(
    `${baseUrl.replace(/\/$/, '')}/chat/automation-task`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...task,
        historyMode: (await isIncognitoWindow()) ? 'cloud' : 'local',
      }),
      signal: AbortSignal.timeout(50_000),
    },
  )
  const data: unknown = await response.json().catch(() => null)
  if (response.ok)
    return z.object({ conversationId: z.string().uuid() }).parse(data)
  const failure = z.object({ error: z.string() }).safeParse(data)
  throw new Error(failure.success ? failure.data.error : '无法启动自动化任务。')
}

export async function requestRecordingAnalysis(
  baseUrl: string,
  command: RecordingAnalysisCommand,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(50_000)
  const response = await fetch(
    `${baseUrl.replace(/\/$/, '')}/skill-recorder/analysis`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    },
  )
  if (response.status === 404) {
    throw new Error('当前本地服务不支持录制分析，请更新并重启本地服务。')
  }
  const payload = z
    .discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), status: recordingAnalysisStatusSchema }),
      z.object({ ok: z.literal(false), error: z.string() }),
    ])
    .safeParse(await response.json().catch(() => null))
  if (payload.success) {
    if (!payload.data.ok) throw new Error(payload.data.error)
    if (response.ok) return payload.data.status
  }
  throw new Error('无法读取录制分析，请重试。')
}

export async function commandRecorderPanel(
  baseUrl: string,
  panelId: string,
  action: RecorderPanelAction,
  options?: {
    window?: RecordingWindow
    privacyAcknowledged?: boolean
    signal?: AbortSignal
  },
) {
  const timeout = AbortSignal.timeout(50_000)
  const response = await fetch(
    `${baseUrl.replace(/\/$/, '')}/skill-recorder/panel`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        panelId,
        action,
        window: options?.window,
        privacyAcknowledged: options?.privacyAcknowledged,
      }),
      signal: options?.signal
        ? AbortSignal.any([options.signal, timeout])
        : timeout,
    },
  )
  if (response.status === 404) {
    throw new Error('本地服务尚未提供录制面板，请更新并重启本地服务后重试。')
  }
  const payload = z
    .object({
      ok: z.boolean(),
      error: z.string().optional(),
      status: panelStatusSchema.optional(),
    })
    .safeParse(await response.json().catch(() => null))
  if (!response.ok || !payload.success || !payload.data.ok) {
    throw new Error(
      payload.success && payload.data.error
        ? payload.data.error
        : '录制器响应无效，请重试。',
    )
  }
  return payload.data.status
}
