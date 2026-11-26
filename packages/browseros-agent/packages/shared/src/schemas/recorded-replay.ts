/** 录制和回放共享有限的动作协议，技能包不携带可执行的浏览器表达式。 */
import { z } from 'zod'

export const recordingWindowIdSchema = z.number().int().nonnegative()

export const recorderPanelActionSchema = z.enum([
  'connect',
  'status',
  'start',
  'pause',
  'resume',
  'stop',
  'review',
  'result',
  'close',
])
export type RecorderPanelAction = z.infer<typeof recorderPanelActionSchema>

export const recordingAnalysisCommandSchema = z
  .object({
    action: z.enum(['start', 'status', 'cancel']),
    sessionId: z.string().min(1).max(128),
  })
  .strict()
export type RecordingAnalysisCommand = z.infer<
  typeof recordingAnalysisCommandSchema
>

const browserSkillToolSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    description: z.string().min(1),
    inputSchema: z.record(z.string(), z.unknown()),
  })
  .strict()
export type BrowserSkillTool = z.infer<typeof browserSkillToolSchema>

const browserSkillCapabilitiesSchema = z
  .object({
    tools: z.array(browserSkillToolSchema).min(1),
    replay: browserSkillToolSchema.optional(),
  })
  .strict()
export type BrowserSkillCapabilities = z.infer<
  typeof browserSkillCapabilitiesSchema
>

export const recordingAnalysisIpcCommandSchema =
  recordingAnalysisCommandSchema.extend({
    action: recordingAnalysisCommandSchema.shape.action.or(
      z.literal('artifact'),
    ),
    browserCapabilities: browserSkillCapabilitiesSchema.optional(),
  })
export type RecordingAnalysisIpcCommand = z.infer<
  typeof recordingAnalysisIpcCommandSchema
>

export const recordingAnalysisStatusSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.enum(['idle', 'analyzing', 'building', 'canceling']) }),
  z.object({
    phase: z.literal('ready'),
    markdown: z.string().min(1),
    replayAvailable: z.boolean().optional(),
    replayError: z.string().optional(),
  }),
  z.object({ phase: z.literal('failed'), error: z.string() }),
])
export type RecordingAnalysisStatus = z.infer<
  typeof recordingAnalysisStatusSchema
>

export const automationTaskArtifactSchema = z.object({
  directory: z.string().min(1),
  replayAvailable: z.boolean(),
})
export type AutomationTaskArtifact = z.infer<
  typeof automationTaskArtifactSchema
>

export const automationTaskExecutionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    taskName: z.string().trim().min(1).max(120),
    historyMode: z.enum(['local', 'cloud']).default('local'),
  })
  .strict()

const address = z
  .string()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password
      )
    } catch {
      return false
    }
  })

export const recordingWindowSchema = z.object({
  id: recordingWindowIdSchema,
  title: z.string().trim().min(1).max(4096),
  tabId: recordingWindowIdSchema.optional(),
  initialUrl: address.optional(),
})
export type RecordingWindow = z.infer<typeof recordingWindowSchema>

const selector = z.string().min(1).max(2048)
export const browserOperationNameSchema = z.enum([
  'navigate',
  'go_back',
  'go_forward',
  'reload',
  'click',
  'double_click',
  'right_click',
  'hover',
  'scroll',
  'drag_and_drop',
  'select_text',
  'fill',
  'clear',
  'press_key',
  'select_option',
  'check',
  'uncheck',
  'copy',
  'cut',
  'paste',
  'create_tab',
  'close_tab',
  'switch_tab',
  'accept_dialog',
  'dismiss_dialog',
  'upload_file',
  'download_file',
])
export type BrowserOperationName = z.infer<typeof browserOperationNameSchema>

export const browserOperationDetailsSchema = z.object({
  label: z.string().min(1).max(160).optional(),
  destinationLabel: z.string().min(1).max(160).optional(),
  optionLabel: z.string().min(1).max(160).optional(),
  input: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('text'), value: z.string().max(2048) }),
      z.object({ kind: z.literal('protected') }),
    ])
    .optional(),
  files: z.array(z.string().min(1).max(255)).max(10).optional(),
  scroll: z.object({ x: z.number(), y: z.number() }).optional(),
  selection: z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .optional(),
  dialog: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']).optional(),
})
export type BrowserOperationDetails = z.infer<
  typeof browserOperationDetailsSchema
>

export function recordedFileName(name: string): string | undefined {
  const base = name.split(/[\\/]/).at(-1)?.trim()
  if (!base) return
  return (
    Array.from(base)
      .filter((char) => {
        const code = char.charCodeAt(0)
        return code >= 32 && code !== 127
      })
      .join('')
      .slice(0, 255) || undefined
  )
}

export const browserOperationSchema = z.object({
  operation: browserOperationNameSchema,
  tab: recordingWindowIdSchema.optional(),
  url: address.optional(),
  selector: selector.optional(),
  destination: selector.optional(),
  key: z.string().min(1).max(64).optional(),
  details: browserOperationDetailsSchema.optional(),
})
export type BrowserOperation = z.infer<typeof browserOperationSchema>

export const recorderPanelEventSchema = z.object({
  seq: z.number().int().nonnegative(),
  t: z.number().nonnegative(),
  type: z.string(),
  operation: browserOperationSchema
    .omit({ operation: true })
    .extend({
      action: browserOperationNameSchema.or(z.literal('mark')),
      initial: z.boolean().optional(),
      kind: z.enum(['list', 'detail']).optional(),
    })
    .optional(),
})
export type RecorderPanelEvent = z.infer<typeof recorderPanelEventSchema>

export const automationRecordingResultSchema = z.object({
  sessionId: z.string().min(1),
  recordedAt: z.number().nonnegative(),
  events: z.array(recorderPanelEventSchema),
})
export type AutomationRecordingResult = z.infer<
  typeof automationRecordingResultSchema
>

// The browser reports a traversal before the service resolves its direction.
export const browserOperationInputSchema = browserOperationSchema.extend({
  operation: browserOperationNameSchema.or(z.literal('history_traverse')),
  tab: recordingWindowIdSchema,
})
export type BrowserOperationInput = z.infer<typeof browserOperationInputSchema>
const location = {
  url: address,
  frame: address.optional(),
  tab: z.number().int().nonnegative(),
}
const list = z.object({
  root: selector,
  row: selector,
  open: selector.optional(),
})

export const replayEventSchema = z.discriminatedUnion('action', [
  z.object({
    ...location,
    action: z.literal('click'),
    selector,
    list: list.optional(),
  }),
  z.object({ ...location, action: z.literal('fill'), selector }),
  z.object({
    ...location,
    action: z.literal('select'),
    selector,
    value: z.string().max(512),
  }),
  z.object({
    ...location,
    action: z.literal('press'),
    selector,
    key: z.enum(['Enter', 'Tab', 'Escape', 'Space', 'ArrowDown', 'ArrowUp']),
  }),
  z.object({
    ...location,
    action: z.literal('mark'),
    kind: z.enum(['list', 'detail']),
    list: list.optional(),
  }),
])

export const replayPlanSchema = z.object({
  version: z.literal(1),
  events: z
    .array(replayEventSchema)
    .min(1)
    .max(1000)
    .refine(
      (events) => events.some((event) => event.action === 'mark'),
      '录制至少需要一个列表或详情标记',
    ),
})
export type ReplayEvent = z.infer<typeof replayEventSchema>
export type ReplayPlan = z.infer<typeof replayPlanSchema>
export const recordedReplayEventSchema = replayEventSchema.and(
  z.object({ details: browserOperationDetailsSchema.optional() }),
)
export type RecordedReplayEvent = z.infer<typeof recordedReplayEventSchema>
export const recordedBrowserEventSchema = z.union([
  recordedReplayEventSchema,
  browserOperationSchema,
])
export type RecordedBrowserEvent = z.infer<typeof recordedBrowserEventSchema>
