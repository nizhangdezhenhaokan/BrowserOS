import type { ExpertConfigChangeTarget } from '@browseros/harness-client-ui/agent-list'
import { AgentExpertConfigChangeParamsSchema } from '@browseros/harness-protocol/app/agent'
import {
  createExpertMutation,
  type ExpertClient,
  optionalExpertRead,
  RegistrationSnapshotChanged,
} from './harness-expert-mutation'

export function readExpertConfigCandidates(
  client: ExpertClient,
  signal: AbortSignal,
) {
  return optionalExpertRead(signal, () =>
    client.request('agent/expert/config/candidates/read', {}, { signal }),
  )
}

/** 成功只确认这次换版。另一个面板可能已经再次换版、移除或重新注册。 */
export function createExpertConfigChange(target?: ExpertConfigChangeTarget) {
  return createExpertMutation({
    action: 'config-change',
    schema: AgentExpertConfigChangeParamsSchema,
    target,
    operation: target?.configChange,
    send: (client, params, signal) =>
      client.request('agent/expert/config/change', params, { signal }),
    read: (client, params, signal) =>
      client.request('agent/expert/config/change/read', params, { signal }),
    confirmed(request, proof, registrations) {
      const { expertId, configRevision, registrationId, targetConfigRevision } =
        request
      const row = registrations.items.find(
        (item) =>
          item.registrationId === registrationId || item.expertId === expertId,
      )
      const original = row?.registrationId === registrationId
      if (
        registrations.discoveryId === request.afterDiscoveryId ||
        (original &&
          (row.expertId !== expertId ||
            row.configRevision === configRevision)) ||
        (row &&
          registrations.discoveryId === proof.discoveryId &&
          (!original || row.configRevision !== targetConfigRevision))
      )
        throw new RegistrationSnapshotChanged(
          '换版回执与当前注册不符，请重新核对',
        )
      return {
        state: 'changed',
        expert: {
          expertId,
          configRevision,
          registrationId,
          targetConfigRevision,
        },
        current: original && row.configRevision === targetConfigRevision,
      }
    },
  })
}
