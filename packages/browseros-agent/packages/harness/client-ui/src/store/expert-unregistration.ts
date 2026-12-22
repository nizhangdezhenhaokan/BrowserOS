import type {
  AgentExpertCandidate,
  AgentExpertRegistration,
  AgentExpertUnregistrationParams,
} from '@browseros/harness-protocol/app/agent'

import type {
  ExpertMutationStatus,
  PendingExpertMutation,
} from './expert-mutation'
export type PendingExpertRemoval =
  PendingExpertMutation<AgentExpertUnregistrationParams>

export type ExpertRemovalStatus =
  | { state: 'removed'; expert: AgentExpertCandidate }
  | ExpertMutationStatus<AgentExpertUnregistrationParams>

export interface ExpertRemovalTarget {
  readonly scope: string
  readonly afterDiscoveryId: string
  readonly removal:
    | {
        readonly kind: 'remove'
        readonly registration: AgentExpertRegistration
        readonly expectedRevision: number
      }
    | {
        readonly kind: 'check' | 'release'
        readonly original: PendingExpertRemoval
      }
}
