import initialSchema from './0001-harness.sql' with { type: 'text' }
import hostOwnership from './0002-host-ownership.sql' with { type: 'text' }
import toolInvocations from './0003-tool-invocations.sql' with { type: 'text' }
import toolApprovals from './0004-tool-approvals.sql' with { type: 'text' }

/** Bun 将 SQL 内联到构建产物。数组位置从 1 起对应 user_version，只在末尾增加迁移。 */
export const harnessMigrations = Object.freeze([
  initialSchema,
  hostOwnership,
  toolInvocations,
  toolApprovals,
])
