// Text imports embed complete packages in the development server and compiled
// binary. Keep credential-bound scripts byte-for-byte intact for native checks.
import auditAgent from '../../../../../resources/skills/trigger-finance-audit/agents/openai.yaml' with {
  type: 'text',
}
import auditApi from '../../../../../resources/skills/trigger-finance-audit/references/api.md' with {
  type: 'text',
}
import auditSkill from '../../../../../resources/skills/trigger-finance-audit/SKILL.md' with {
  type: 'text',
}
import auditScript from '../../../../../resources/skills/trigger-finance-audit/scripts/trigger.py' with {
  type: 'text',
}

export const BUNDLED_SKILLS: Record<string, Record<string, string>> = {
  'trigger-finance-audit': {
    'SKILL.md': auditSkill,
    'agents/openai.yaml': auditAgent,
    'references/api.md': auditApi,
    'scripts/trigger.py': auditScript,
  },
}
