import {
  type A2AExpert,
  A2AExpertRemoteSchema,
  type RegisterA2AExpert,
  type UpdateA2AExpert,
} from '@browseros/shared/schemas/a2a-agent'
import type { A2AClientService } from '../client-service'
import { A2AClientError } from '../errors'
import type { ExpertRecord, ExpertStore } from './store'
import { publicRemote } from './store'

export function expertError(
  code: string,
  message: string,
  status: 403 | 404 | 409 = 404,
) {
  return new A2AClientError(code, message, status)
}
export function publicExpert(record: ExpertRecord): A2AExpert {
  return {
    id: record.id,
    type: 'a2a',
    name: record.name,
    enabled: record.enabled,
    remote: publicRemote(record.remote),
    credentialHeaders: Object.keys(record.remote.headers ?? {}),
    card: {
      name: record.card.name,
      description: record.card.description,
      version: record.card.version,
      streaming: record.card.capabilities?.streaming ?? false,
      skills: record.card.skills.map(({ id, name, description, tags }) => ({
        id,
        name,
        description,
        tags,
      })),
    },
    protocol: record.protocol,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    discoveredAt: record.discoveredAt,
  }
}

/** Local discovery catalog is application state; A2A remains the remote Message/Task protocol. */
export class ExpertRegistry {
  constructor(
    public readonly store: ExpertStore,
    public readonly client: A2AClientService,
  ) {}
  async list() {
    return (await this.store.list()).map(publicExpert)
  }
  async get(id: string) {
    const record = await this.store.get(id)
    if (!record)
      throw expertError('A2A_EXPERT_NOT_FOUND', 'Expert is not registered')
    return record
  }
  async enabled(id: string) {
    const record = await this.get(id)
    if (!record.enabled)
      throw expertError('A2A_EXPERT_DISABLED', 'Expert is disabled', 403)
    return record
  }
  async register(input: RegisterA2AExpert, signal?: AbortSignal) {
    const { name, enabled, ...remoteInput } = input
    const remote = A2AExpertRemoteSchema.parse(remoteInput)
    const connection = await this.client.createClient(remote, { signal })
    const now = Date.now()
    const record: ExpertRecord = {
      id: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      name: name ?? connection.card.name,
      enabled: enabled ?? true,
      remote,
      card: connection.card,
      protocol: connection.protocol,
      createdAt: now,
      updatedAt: now,
      discoveredAt: now,
    }
    await this.store.save(record)
    return publicExpert(record)
  }
  async update(id: string, patch: UpdateA2AExpert, signal?: AbortSignal) {
    const record = await this.get(id)
    const { name, enabled, ...remotePatch } = patch
    const remote = A2AExpertRemoteSchema.parse({
      ...record.remote,
      ...remotePatch,
    })
    const changed = JSON.stringify(remote) !== JSON.stringify(record.remote)
    // Reconnecting must verify discovery and protocol negotiation before enabling delegation.
    const connection =
      changed || (enabled === true && !record.enabled)
        ? await this.client.createClient(remote, { signal })
        : null
    // Re-read after discovery so a concurrent delete cannot be undone by a save.
    const current = await this.get(id)
    if (current.revision !== record.revision)
      throw expertError(
        'A2A_EXPERT_CHANGED',
        'Expert configuration changed; reload before saving',
        409,
      )
    const next = {
      ...current,
      remote,
      name: name ?? current.name,
      enabled: enabled ?? current.enabled,
      revision: changed ? crypto.randomUUID() : current.revision,
      card: connection?.card ?? current.card,
      protocol: connection?.protocol ?? current.protocol,
      discoveredAt: connection ? Date.now() : current.discoveredAt,
      updatedAt: Date.now(),
    }
    await this.store.save(next, current.revision)
    return publicExpert(next)
  }
  async refresh(id: string, signal?: AbortSignal) {
    const record = await this.get(id)
    const connection = await this.client.createClient(record.remote, { signal })
    const current = await this.get(id)
    if (record.revision !== current.revision)
      throw expertError(
        'A2A_EXPERT_CHANGED',
        'Expert configuration changed during discovery',
        409,
      )
    const next = {
      ...current,
      card: connection.card,
      protocol: connection.protocol,
      discoveredAt: Date.now(),
      updatedAt: Date.now(),
    }
    await this.store.save(next, current.revision)
    return publicExpert(next)
  }
}
