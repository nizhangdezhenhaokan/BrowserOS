import type {
  AgentExpertConfigCandidate,
  AgentExpertConfigChangeParams,
} from '@browseros/harness-protocol/app/agent'
import type {
  ExpertMutationStatus,
  PendingExpertMutation,
} from './expert-mutation'

export type PendingExpertConfigChange =
  PendingExpertMutation<AgentExpertConfigChangeParams>

export type ExpertConfigChangeStatus =
  | { state: 'changed'; expert: AgentExpertConfigCandidate; current: boolean }
  | ExpertMutationStatus<AgentExpertConfigChangeParams>

export interface ExpertConfigChangeTarget {
  readonly scope: string
  readonly afterDiscoveryId: string
  readonly configChange:
    | {
        readonly kind: 'change'
        readonly registration: AgentExpertConfigCandidate
        readonly expectedRevision: number
      }
    | {
        readonly kind: 'check' | 'release'
        readonly original: PendingExpertConfigChange
      }
}
