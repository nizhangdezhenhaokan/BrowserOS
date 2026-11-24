import { z } from 'zod'

const panelStatusSchema = z.object({
  recording: z.boolean(),
  startedAt: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
  processing: z.boolean(),
  canReview: z.boolean(),
  privacyWarningRequired: z.boolean(),
  events: z.array(
    z.object({ seq: z.number(), t: z.number(), type: z.string() }),
  ),
  screens: z.array(z.object({ id: z.string(), label: z.string() })),
  selectedScreen: z.string(),
})

export type RecorderPanelStatus = z.infer<typeof panelStatusSchema>

export type RecorderPanelAction =
  | 'connect'
  | 'status'
  | 'select-screen'
  | 'start'
  | 'stop'
  | 'review'
  | 'close'

export async function commandRecorderPanel(
  baseUrl: string,
  panelId: string,
  action: RecorderPanelAction,
  options?: {
    sourceId?: string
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
        sourceId: options?.sourceId,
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
