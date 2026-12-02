/// <reference path="./sql-assets.d.ts" />

import initialSchema from './0001-harness.sql' with { type: 'text' }
import hostOwnership from './0002-host-ownership.sql' with { type: 'text' }
import toolInvocations from './0003-tool-invocations.sql' with { type: 'text' }
import toolApprovals from './0004-tool-approvals.sql' with { type: 'text' }
import toolDispatchBudgetIndex from './0005-tool-dispatch-budget-index.sql' with {
  type: 'text',
}
import modelAttempts from './0006-model-attempts.sql' with { type: 'text' }
import contextCompactions from './0007-context-compactions.sql' with {
  type: 'text',
}
import modelAttemptBudget from './0008-model-attempt-budget.sql' with {
  type: 'text',
}

import projectionIndexes from './0009-projection-indexes.sql' with {
  type: 'text',
}

import externalAudit from './0010-external-mcp-audit.sql' with { type: 'text' }
import localDelegations from './0011-local-delegations.sql' with {
  type: 'text',
}

import expertTasks from './0012-expert-tasks.sql' with { type: 'text' }

/** Bun 将 SQL 内联到构建产物。数组位置从 1 起对应 user_version，只在末尾增加迁移。 */
export const harnessMigrations = Object.freeze([
  initialSchema,
  hostOwnership,
  toolInvocations,
  toolApprovals,
  toolDispatchBudgetIndex,
  modelAttempts,
  contextCompactions,
  modelAttemptBudget,
  projectionIndexes,
  externalAudit,
  localDelegations,
  expertTasks,
])
