import { z } from 'zod'
import { serviceRequest, serviceResponse } from './service-catalog'

export const SKILL_ID_PATTERN = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u
const digest = z.string().regex(/^[0-9a-f]{64}$/u)
export const SkillReferenceSchema = z.strictObject({
  skillId: z.string().regex(SKILL_ID_PATTERN),
  revision: digest,
  digest,
})
export type SkillReference = z.infer<typeof SkillReferenceSchema>
const item = SkillReferenceSchema.extend({
  name: z.string().min(1).max(80),
  description: z.string().max(160),
  readable: z.boolean(),
  modelDisabled: z.boolean(),
})
export type SkillListItem = z.infer<typeof item>
const offset = z.int().min(1).max(31)
const catalogRevision = z.int().positive()
export const SkillListParamsSchema = z
  .strictObject({
    catalogRevision: catalogRevision.exactOptional(),
    offset: offset.exactOptional(),
  })
  .refine(
    (item) =>
      (item.offset === undefined) === (item.catalogRevision === undefined),
  )
export type SkillListParams = z.infer<typeof SkillListParamsSchema>
export const SkillListResultSchema = z
  .strictObject({
    catalogRevision,
    offset: z.int().min(0).max(31),
    items: z.array(item).max(3),
    nextOffset: offset.nullable(),
  })
  .refine(
    (page) =>
      page.offset + page.items.length <= 32 &&
      new Set(page.items.map((row) => row.skillId)).size ===
        page.items.length &&
      (page.nextOffset === null ||
        (page.items.length > 0 &&
          page.nextOffset === page.offset + page.items.length)),
  )
export type SkillListResult = z.infer<typeof SkillListResultSchema>

export const SkillReadParamsSchema = SkillReferenceSchema.extend({
  catalogRevision,
})
export type SkillReadParams = z.infer<typeof SkillReadParamsSchema>
const encoder = new TextEncoder()
/** 限制转义后的实际 JSON 字节，给定位和协议帧保留空间。 */
export const SKILL_PREVIEW_BYTES = 5600
export const SkillReadResultSchema = SkillReadParamsSchema.extend({
  body: z
    .string()
    .max(SKILL_PREVIEW_BYTES)
    .refine(
      (s) =>
        !/\p{Cs}/u.test(s) &&
        encoder.encode(JSON.stringify(s)).length <= SKILL_PREVIEW_BYTES,
    ),
  truncated: z.boolean(),
})
export type SkillReadResult = z.infer<typeof SkillReadResultSchema>

export const SkillListRequestSchema = serviceRequest(
  'skill/list',
  SkillListParamsSchema,
)
export const SkillListSuccessResponseSchema = serviceResponse(
  SkillListResultSchema,
)
export const SkillReadRequestSchema = serviceRequest(
  'skill/read',
  SkillReadParamsSchema,
)
export const SkillReadSuccessResponseSchema = serviceResponse(
  SkillReadResultSchema,
)
