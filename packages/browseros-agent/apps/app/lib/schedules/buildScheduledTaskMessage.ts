import type { Skill } from '@/modules/skills/skills.api'

type TaskSkill = Pick<Skill, 'id' | 'name' | 'enabled'>

/** Resolve current names and availability without changing the saved instruction. */
export function buildScheduledTaskMessage(
  query: string,
  skillIds: readonly string[] = [],
  skills: readonly TaskSkill[] = [],
): string {
  const ids = [...new Set(skillIds)]
  if (!ids.length) return query

  const byId = new Map(skills.map((skill) => [skill.id, skill]))
  const unavailable = ids.filter((id) => !byId.get(id)?.enabled)
  if (unavailable.length) {
    throw new Error(
      `指定技能不可用（已停用或删除）：${unavailable
        .map((id) => {
          const skill = byId.get(id)
          return skill ? `${skill.name}（${id}）` : id
        })
        .join('、')}。请编辑定时任务重新选择技能。`,
    )
  }

  const selected = ids.map(
    (id) =>
      `- ${JSON.stringify(byId.get(id)?.name)}（id: ${JSON.stringify(id)}）`,
  )
  const instruction = query.trim() ? query : '请按说明执行本任务指定的技能。'
  return `${instruction}\n\n【本任务指定的技能】\n${selected.join('\n')}\n\n请优先使用上述指定技能完成任务。执行相关流程前，先调用 load_skill 加载对应技能，再按技能说明执行。选择了多个技能时，请根据任务需要组合使用。`
}
