import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type { TurnSkillBinding } from './configuration'
import { modelCount, modelFields, modelRecord } from './ports/model-data'

export const MAX_TURN_SKILLS = 32
/** 目录身份沿用 DeepSeek 的稳定小写名称规则，并限制长度。 */
export const SKILL_ID_PATTERN = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
const sha256 = /^[a-f0-9]{64}$/

/** Core、Storage 与 Context 共用可选绑定校验，旧接纳记录保留原字段形状。 */
export function parseNativeDriverData(input: JsonValue | undefined) {
  const raw = modelRecord(input)
  const driver = modelFields(
    raw,
    Object.hasOwn(raw, 'skills')
      ? ['kind', 'capabilities', 'model', 'skills']
      : ['kind', 'capabilities', 'model'],
  )
  if (!Object.hasOwn(raw, 'skills')) return { ...driver, skills: undefined }
  const binding = modelFields(raw.skills, ['catalogRevision', 'entries'])
  const catalogRevision = modelCount(binding.catalogRevision, 1)
  if (
    !Array.isArray(binding.entries) ||
    binding.entries.length > MAX_TURN_SKILLS
  )
    throw new Error('技能接纳目录超出容量')
  const seen = new Set<string>()
  const entries = binding.entries.map((entry) => {
    const { skillId, revision, digest } = modelFields(entry, [
      'skillId',
      'revision',
      'digest',
    ])
    if (
      typeof skillId !== 'string' ||
      !SKILL_ID_PATTERN.test(skillId) ||
      typeof revision !== 'string' ||
      !sha256.test(revision) ||
      typeof digest !== 'string' ||
      !sha256.test(digest) ||
      seen.has(skillId)
    )
      throw new Error('技能接纳身份、版本或摘要无效')
    seen.add(skillId)
    return Object.freeze({ skillId, revision, digest })
  })
  const skills: TurnSkillBinding = Object.freeze({
    catalogRevision,
    entries: Object.freeze(entries),
  })
  return { ...driver, skills }
}
