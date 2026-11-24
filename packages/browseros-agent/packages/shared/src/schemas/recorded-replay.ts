/** 录制和回放共享有限的动作协议，技能包不携带可执行的浏览器表达式。 */
import { z } from 'zod'

export const recordingWindowIdSchema = z.number().int().nonnegative()
export const recordingWindowSchema = z.object({
  id: recordingWindowIdSchema,
  title: z.string().trim().min(1).max(4096),
})
export type RecordingWindow = z.infer<typeof recordingWindowSchema>

export const recorderPanelActionSchema = z.enum([
  'connect',
  'status',
  'start',
  'pause',
  'resume',
  'stop',
  'review',
  'close',
])
export type RecorderPanelAction = z.infer<typeof recorderPanelActionSchema>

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

const selector = z.string().min(1).max(2048)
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
