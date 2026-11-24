import { dirname } from 'node:path'
import { type ToolSet, tool } from 'ai'
import { z } from 'zod/v4'
import { logger } from '../lib/logger'
import { createRecordedReplayTool } from '../lib/skills/recorded-replay'
import { readSkill } from '../lib/skills/registry'
import { recordSkillUsage } from '../lib/skills/usage'
import {
  createRequestCredentialsTool,
  type SkillCredentialContext,
} from '../tools/python/request-credentials'
import { createRunPythonTool, type PythonCdp } from '../tools/python/run-python'

export function buildSkillToolSet(
  skills: { id: string; enabled: boolean }[],
  options: {
    pythonCdp?: PythonCdp
    readOnly?: boolean
  } & SkillCredentialContext = {},
): ToolSet {
  const enabledSkillIds = new Set(
    skills.filter((skill) => skill.enabled).map((skill) => skill.id),
  )
  if (!enabledSkillIds.size) return {}
  const loadedSkillIds = new Set<string>()
  const tools: ToolSet = {
    load_skill: tool({
      description:
        '根据技能 id 读取用户配置的本地技能，执行其流程前应先调用此工具。返回 SKILL.md 内容及技能目录；引用的相对路径以该目录为基准。',
      inputSchema: z.object({ id: z.string() }),
      execute: async ({ id }) => {
        if (!enabledSkillIds.has(id)) throw new Error('Skill is unavailable')
        const skill = await readSkill(id)
        if (!skill.enabled) throw new Error('Skill is disabled')
        loadedSkillIds.add(id)
        await recordSkillUsage(skill.path, !!options.isScheduledTask).catch(
          () => logger.warn('Could not record skill usage', { id }),
        )
        return {
          id,
          path: skill.path,
          directory: dirname(skill.path),
          content: skill.content,
        }
      },
    }),
  }
  if (options.pythonCdp && !options.readOnly) {
    tools.run_recorded_replay = createRecordedReplayTool(loadedSkillIds)
    tools.run_python = createRunPythonTool({
      cdp: options.pythonCdp,
      enabledSkillIds,
      loadedSkillIds,
      conversationId: options.conversationId,
      credentialContextRef: options.credentialContextRef,
    })
    if (enabledSkillIds.has('trigger-finance-audit'))
      tools.request_credentials = createRequestCredentialsTool({
        cdp: options.pythonCdp,
        enabledSkillIds,
        loadedSkillIds,
        conversationId: options.conversationId,
        credentialContextRef: options.credentialContextRef,
        isScheduledTask: options.isScheduledTask,
      })
  }
  return tools
}
