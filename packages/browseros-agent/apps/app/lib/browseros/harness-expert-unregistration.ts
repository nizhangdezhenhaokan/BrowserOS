import type { ExpertRemovalTarget } from '@browseros/harness-client-ui/agent-list'
import { AgentExpertUnregistrationParamsSchema } from '@browseros/harness-protocol/app/agent'
import {
  createExpertMutation,
  type ExpertClient,
  optionalExpertRead,
  RegistrationSnapshotChanged,
} from './harness-expert-mutation'

/** 只借用展开管理的签名连接。旧 Host 仍保留原有启停操作。 */
export function readExpertRegistrations(
  client: ExpertClient,
  signal: AbortSignal,
) {
  return optionalExpertRead(signal, () =>
    client.request('agent/expert/registration/list', {}, { signal }),
  )
}

export function createExpertRemoval(target?: ExpertRemovalTarget) {
  return createExpertMutation({
    action: 'unregistration',
    schema: AgentExpertUnregistrationParamsSchema,
    target,
    operation: target?.removal,
    send: (client, params, signal) =>
      client.request('agent/expert/unregister', params, { signal }),
    read: (client, params, signal) =>
      client.request('agent/expert/unregistration/read', params, { signal }),
    confirmed(request, proof, registrations) {
      // 不能让旧列表覆盖已确认的移除。同 ID 的新注册必须保留。
      if (
        registrations.discoveryId === request.afterDiscoveryId ||
        registrations.items.some(
          (item) =>
            item.registrationId === request.registrationId ||
            (registrations.discoveryId === proof.discoveryId &&
              item.expertId === request.expertId),
        )
      )
        throw new RegistrationSnapshotChanged('原注册仍在目录，请重新核对')
      const { expertId, configRevision } = request
      return { state: 'removed', expert: { expertId, configRevision } }
    },
  })
}
