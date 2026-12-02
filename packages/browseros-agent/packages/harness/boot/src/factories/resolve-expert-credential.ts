import { EXPERT_TASK_PURPOSE } from '@browseros/harness-core-api/ports/expert-task'
import { EXPERT_DISCOVERY_PURPOSE } from '@browseros/harness-credentials/api'
import type { createCredentialResolver } from '@browseros/harness-credentials/service'
import type { ExpertTaskClientOptions } from '@browseros/harness-experts/a2a-client/task'
import type { ExpertDiscoveryOptions } from '@browseros/harness-experts/registry/catalog'

/** 只给精确专家配置授予 Card 发现权限，留存原登记的有效性检查。 */
export function createExpertDiscoveryCredential(
  hostEpoch: string,
  credentials: Pick<
    ReturnType<typeof createCredentialResolver>,
    'captureExpertDiscoveryGrant' | 'resolveExpertDiscovery'
  >,
): NonNullable<ExpertDiscoveryOptions['credential']> {
  return (access, { expertId, configRevision }) => {
    const expert = { expertId, configRevision }
    const isCurrent = credentials.captureExpertDiscoveryGrant({
      ...access,
      expert,
      purpose: EXPERT_DISCOVERY_PURPOSE,
    })
    if (!isCurrent) return
    return {
      isCurrent,
      resolve: (signal) =>
        credentials.resolveExpertDiscovery(
          { ...access, hostEpoch, signal },
          expert,
          signal,
        ),
    }
  }
}

export function createExpertTaskCredential(
  hostEpoch: string,
  credentials: Pick<
    ReturnType<typeof createCredentialResolver>,
    'resolveExpertTask'
  >,
): NonNullable<ExpertTaskClientOptions['credential']> {
  return (access, { expertId, configRevision }, action, signal) =>
    credentials.resolveExpertTask(
      { ...access, hostEpoch, signal },
      { expertId, configRevision },
      EXPERT_TASK_PURPOSE[action],
      signal,
    )
}
