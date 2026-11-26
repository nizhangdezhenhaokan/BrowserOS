import { z } from 'zod'

export const AutomationSessionIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,128}$/u)

export const SkillMentionsSchema = z.array(
  z.object({
    skillId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/u),
    automationSessionId: AutomationSessionIdSchema.optional(),
    name: z.string().min(1).max(1024),
    start: z.number().int().nonnegative(),
  }),
)

export type SkillMention = z.infer<typeof SkillMentionsSchema>[number]

/** Offsets use UTF-16 code units, the same indexing as JavaScript strings. */
export function readSkillMentions(
  text: string,
  input: unknown,
): SkillMention[] {
  const parsed = SkillMentionsSchema.safeParse(input)
  if (!parsed.success) return []
  let end = 0
  return parsed.data
    .sort((a, b) => a.start - b.start)
    .filter((mention) => {
      if (mention.start < end || !text.startsWith(mention.name, mention.start))
        return false
      end = mention.start + mention.name.length
      return true
    })
}

export function readMessageSkillMentions(text: string, metadata: unknown) {
  return metadata && typeof metadata === 'object' && 'skillMentions' in metadata
    ? readSkillMentions(text, metadata.skillMentions)
    : []
}
