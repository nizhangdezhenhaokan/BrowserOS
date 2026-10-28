// Text imports embed the complete packages in both the development server and
// the compiled binary, without depending on an external skills directory.

import caiwuApi from '../../../../../resources/skills/caiwu-rag/references/api.md' with {
  type: 'text',
}
import caiwuSkill from '../../../../../resources/skills/caiwu-rag/SKILL.md' with {
  type: 'text',
}
import caiwuScript from '../../../../../resources/skills/caiwu-rag/scripts/caiwu_rag.py' with {
  type: 'text',
}
import caiwuTests from '../../../../../resources/skills/caiwu-rag/tests/test_caiwu_rag.py' with {
  type: 'text',
}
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
  'caiwu-rag': {
    'SKILL.md': caiwuSkill,
    'references/api.md': caiwuApi,
    'scripts/caiwu_rag.py': caiwuScript,
    'tests/test_caiwu_rag.py': caiwuTests,
  },
  'trigger-finance-audit': {
    'SKILL.md': auditSkill,
    'agents/openai.yaml': auditAgent,
    'references/api.md': auditApi,
    'scripts/trigger.py': auditScript,
  },
}
