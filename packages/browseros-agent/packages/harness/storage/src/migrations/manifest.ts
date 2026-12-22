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
import agentJobs from './0013-agent-jobs.sql' with { type: 'text' }
import agentWorkflows from './0014-agent-workflows.sql' with { type: 'text' }
import sequentialWorkflows from './0015-sequential-workflows.sql' with {
  type: 'text',
}
import toolWorkflows from './0016-tool-workflows.sql' with { type: 'text' }
import mixedWorkflows from './0017-mixed-workflows.sql' with { type: 'text' }
import workflowConditions from './0018-workflow-conditions.sql' with {
  type: 'text',
}
import toolAgentWorkflows from './0019-tool-agent-workflows.sql' with {
  type: 'text',
}
import workflowJobs from './0020-workflow-jobs.sql' with { type: 'text' }

import goals from './0021-goals.sql' with { type: 'text' }
import plans from './0022-plans.sql' with { type: 'text' }
import questions from './0023-questions.sql' with { type: 'text' }
import expertSettings from './0024-expert-settings.sql' with { type: 'text' }
import expertRegistrations from './0025-expert-registrations.sql' with {
  type: 'text',
}

import expertUnregistrations from './0026-expert-unregistrations.sql' with {
  type: 'text',
}

import expertConfigChanges from './0027-expert-config-changes.sql' with {
  type: 'text',
}
import contextEvidence from './0028-context-evidence.sql' with { type: 'text' }
import pluginSettings from './0029-plugin-settings.sql' with { type: 'text' }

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
  agentJobs,
  agentWorkflows,
  sequentialWorkflows,
  toolWorkflows,
  mixedWorkflows,
  workflowConditions,
  toolAgentWorkflows,
  workflowJobs,
  goals,
  plans,
  questions,
  expertSettings,
  expertRegistrations,
  expertUnregistrations,
  expertConfigChanges,
  contextEvidence,
  pluginSettings,
])
