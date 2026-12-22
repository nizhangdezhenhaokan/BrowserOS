export interface PendingExpertMutation<Request> {
  readonly owner: string
  readonly request: Readonly<Request>
}

export type ExpertMutationStatus<Request> =
  | {
      state: 'pending'
      original: PendingExpertMutation<Request>
      missing: boolean
    }
  | {
      state:
        | 'stale'
        | 'failed'
        | 'unsupported'
        | 'storage-unavailable'
        | 'released'
    }
