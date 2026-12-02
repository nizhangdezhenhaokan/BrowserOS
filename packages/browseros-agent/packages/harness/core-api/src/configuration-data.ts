import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type {
  TurnExpertBinding,
  TurnMcpBinding,
  TurnSkillBinding,
} from './configuration'
import { modelCount, modelFields, modelRecord } from './ports/model-data'

export const MAX_TURN_SKILLS = 32
export const MAX_TURN_EXPERTS = 16
export const EXPERT_ID = /^[A-Za-z0-9_-]{1,64}$/u
export const EXPERT_REVISION =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u

/** 仅接受有界精确引用，禁止重复专家身份。 */
function parseExpertBinding(input: JsonValue | undefined): TurnExpertBinding {
  const { catalogRevision, entries } = modelFields(input, [
    'catalogRevision',
    'entries',
  ])
  const revision = modelCount(catalogRevision, 1)
  if (
    !Array.isArray(entries) ||
    entries.length === 0 ||
    entries.length > MAX_TURN_EXPERTS
  )
    throw new Error('专家接纳目录超出容量')
  const ids = new Set<string>()
  return Object.freeze({
    catalogRevision: revision,
    entries: Object.freeze(
      entries.map((entry) => {
        const { expertId, expertRevision } = modelFields(entry, [
          'expertId',
          'expertRevision',
        ])
        if (
          typeof expertId !== 'string' ||
          !EXPERT_ID.test(expertId) ||
          ids.has(expertId) ||
          typeof expertRevision !== 'string' ||
          !EXPERT_REVISION.test(expertRevision)
        )
          throw new Error('专家接纳身份或版本无效')
        ids.add(expertId)
        return Object.freeze({ expertId, expertRevision })
      }),
    ),
  })
}
export const MAX_TURN_MCP_TOOLS = 32
export const MCP_SERVER_ID = /^[A-Za-z0-9-]{1,48}$/u
export const MCP_TOOL_NAME = /^mcp__[A-Za-z0-9_-]{1,59}$/u
export const MCP_REVISION = /^[A-Za-z0-9_.-]{1,128}$/u

/** 限制持久绑定并检查重复 Server、名称及注册身份。 */
function parseMcpBindings(
  input: JsonValue | undefined,
): readonly TurnMcpBinding[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > MAX_TURN_MCP_TOOLS
  )
    throw new Error('MCP 接纳目录无效')
  const servers = new Set<string>()
  const names = new Set<string>()
  const registrations = new Set<string>()
  return Object.freeze(
    input.map((item) => {
      const { serverId, serverRevision, connectionId, catalogRevision, tools } =
        modelFields(item, [
          'serverId',
          'serverRevision',
          'connectionId',
          'catalogRevision',
          'tools',
        ])
      if (
        typeof serverId !== 'string' ||
        !MCP_SERVER_ID.test(serverId) ||
        servers.has(serverId) ||
        typeof serverRevision !== 'string' ||
        !MCP_REVISION.test(serverRevision) ||
        typeof connectionId !== 'string' ||
        !MCP_REVISION.test(connectionId) ||
        typeof catalogRevision !== 'string' ||
        !MCP_REVISION.test(catalogRevision) ||
        !Array.isArray(tools) ||
        !tools.length ||
        tools.length > MAX_TURN_MCP_TOOLS - names.size
      )
        throw new Error('MCP 接纳版本无效')
      servers.add(serverId)
      return Object.freeze({
        serverId,
        serverRevision,
        connectionId,
        catalogRevision,
        tools: Object.freeze(
          tools.map((entry) => {
            const { toolName, registrationId, revision } = modelFields(entry, [
              'toolName',
              'registrationId',
              'revision',
            ])
            if (
              typeof toolName !== 'string' ||
              !MCP_TOOL_NAME.test(toolName) ||
              names.has(toolName) ||
              typeof registrationId !== 'string' ||
              !MCP_REVISION.test(registrationId) ||
              registrations.has(registrationId) ||
              revision !== catalogRevision
            )
              throw new Error('MCP 接纳工具引用无效')
            names.add(toolName)
            registrations.add(registrationId)
            return Object.freeze({ toolName, registrationId, revision })
          }),
        ),
      })
    }),
  )
}
/** 目录身份沿用 DeepSeek 的稳定小写名称规则，并限制长度。 */
export const SKILL_ID_PATTERN = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
const sha256 = /^[a-f0-9]{64}$/

/** Core、Storage 与 Context 共用可选绑定校验，旧接纳记录保留原字段形状。 */
export function parseNativeDriverData(input: JsonValue | undefined) {
  const raw = modelRecord(input)
  const driver = modelFields(raw, [
    'kind',
    'capabilities',
    'model',
    ...(Object.hasOwn(raw, 'skills') ? ['skills' as const] : []),
    ...(Object.hasOwn(raw, 'mcp') ? ['mcp' as const] : []),
    ...(Object.hasOwn(raw, 'experts') ? ['experts' as const] : []),
  ])
  const mcp = Object.hasOwn(raw, 'mcp') ? parseMcpBindings(raw.mcp) : undefined
  const experts = Object.hasOwn(raw, 'experts')
    ? parseExpertBinding(raw.experts)
    : undefined
  if (!Object.hasOwn(raw, 'skills'))
    return { ...driver, skills: undefined, mcp, experts }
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
  return { ...driver, skills, mcp, experts }
}
