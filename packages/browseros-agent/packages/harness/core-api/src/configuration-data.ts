import {
  EXPERT_ID,
  EXPERT_REVISION,
  MAX_TURN_EXPERTS,
} from '@browseros/harness-protocol/app/agent'
import { BrowserReadSelectionSchema } from '@browseros/harness-protocol/app/browser-turn'
import {
  MAX_TURN_MCP_TOOLS,
  MCP_REVISION,
  MCP_SERVER_ID,
  MCP_TOOL_NAME,
} from '@browseros/harness-protocol/app/mcp'
import { SKILL_ID_PATTERN } from '@browseros/harness-protocol/app/skill'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type {
  TurnBrowserRead,
  TurnExpertBinding,
  TurnMcpBinding,
  TurnSkillBinding,
} from './configuration'
import { modelCount, modelFields, modelRecord } from './ports/model-data'

export const MAX_TURN_SKILLS = 32
export { EXPERT_ID, EXPERT_REVISION, MAX_TURN_EXPERTS }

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

export { MAX_TURN_MCP_TOOLS, MCP_REVISION, MCP_SERVER_ID, MCP_TOOL_NAME }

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
export { SKILL_ID_PATTERN } from '@browseros/harness-protocol/app/skill'

const sha256 = /^[a-f0-9]{64}$/

function parseBrowserRead(input: JsonValue | undefined): TurnBrowserRead {
  const { selection, tool, delegate, resourceDigest } = modelFields(input, [
    'selection',
    'tool',
    'delegate',
    'resourceDigest',
  ])
  if (typeof resourceDigest !== 'string' || !sha256.test(resourceDigest))
    throw new Error('原浏览器资源摘要无效')
  function capture(raw: JsonValue | undefined) {
    const { registrationId, revision, toolName } = modelFields(raw, [
      'registrationId',
      'revision',
      'toolName',
    ])
    if (
      typeof registrationId !== 'string' ||
      !/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|stable-tool:[a-f0-9]{64})$/u.test(
        registrationId,
      ) ||
      typeof revision !== 'string' ||
      typeof toolName !== 'string' ||
      !/^[-a-zA-Z0-9_.:]{1,96}$/u.test(revision) ||
      !/^[-a-zA-Z0-9_.:]{1,96}$/u.test(toolName)
    )
      throw new Error('固定的浏览器工具引用无效')
    return Object.freeze({ registrationId, revision, toolName })
  }
  return Object.freeze({
    selection: Object.freeze(BrowserReadSelectionSchema.parse(selection)),
    tool: capture(tool),
    delegate: capture(delegate),
    resourceDigest,
  })
}

/** Core、Storage 与 Context 共用可选绑定校验，旧接纳记录保留原字段形状。 */
export function parseNativeDriverData(input: JsonValue | undefined) {
  const raw = modelRecord(input)
  const driver = modelFields(raw, [
    'kind',
    'capabilities',
    'model',
    ...(Object.hasOwn(raw, 'skills') ? ['skills' as const] : []),
    ...(Object.hasOwn(raw, 'mcp') ? ['mcp' as const] : []),
    ...(Object.hasOwn(raw, 'browserRead') ? ['browserRead' as const] : []),
    ...(Object.hasOwn(raw, 'experts') ? ['experts' as const] : []),
  ])
  const browserRead = Object.hasOwn(raw, 'browserRead')
    ? parseBrowserRead(raw.browserRead)
    : undefined
  const mcp = Object.hasOwn(raw, 'mcp') ? parseMcpBindings(raw.mcp) : undefined
  const experts = Object.hasOwn(raw, 'experts')
    ? parseExpertBinding(raw.experts)
    : undefined
  if (!Object.hasOwn(raw, 'skills'))
    return { ...driver, skills: undefined, mcp, experts, browserRead }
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
  return { ...driver, skills, mcp, experts, browserRead }
}
