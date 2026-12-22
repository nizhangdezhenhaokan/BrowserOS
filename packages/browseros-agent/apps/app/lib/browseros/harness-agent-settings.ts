import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { AgentSettingTarget } from '@browseros/harness-client-ui/agent-list'
import type {
  AgentExpertEnabledReceipt,
  AgentExpertSetting,
} from '@browseros/harness-protocol/app/agent'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { createAgentOperation } from './harness-agent-refresh'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { unsupportedHarnessCapability } from './harness-subscription'

/** 只在用户展开管理时借用原签名连接。旧 Host 或管理未获授权仍可使用目录。 */
export async function readAgentSettings(
  client: ReturnType<typeof createBrowserOSHarnessClient>,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  try {
    const result = await client.request(
      'agent/expert/settings/read',
      {},
      { signal },
    )
    signal.throwIfAborted()
    return result
  } catch (error) {
    if (
      unsupportedHarnessCapability(error) ||
      (error instanceof JsonRpcResponseError &&
        HarnessErrorDataSchema.safeParse(error.data).data?.code ===
          HARNESS_ERROR_CODES.PERMISSION_DENIED)
    )
      return
    throw error
  }
}

/** 写回执与只读核对都必须指向同一个配置的直接后继，不能仅凭当前开关判定。 */
export function createAgentSettingChange(target: AgentSettingTarget) {
  const {
    expertId,
    configRevision,
    enabled: previous,
    revision: expectedRevision,
  } = target.setting
  const enabled = !previous
  const params = {
    afterDiscoveryId: target.afterDiscoveryId,
    expertId,
    configRevision,
    expectedRevision,
    enabled,
  }
  const matches = (row: AgentExpertSetting) =>
    row.expertId === expertId &&
    row.configRevision === configRevision &&
    row.enabled === enabled &&
    row.revision === expectedRevision + 1
  return createAgentOperation<AgentExpertEnabledReceipt>(
    target,
    (client, signal) =>
      client.request('agent/expert/enabled/set', params, { signal }),
    {
      matches,
      confirm(state, snapshot, confirmed) {
        if (!snapshot.settings) return 'setting-unconfirmed'
        const current = snapshot.settings.items.find(
          (item) => item.expertId === expertId,
        )
        if (!current || !matches(current)) {
          if (confirmed) throw new Error('启停回执与原设置不符')
          return 'superseded'
        }
        if (!enabled) return 'disabled'
        return state.status === 'ready' &&
          snapshot.directory.experts.some((item) => item.expertId === expertId)
          ? 'enabled'
          : 'enable-failed'
      },
    },
  )
}
