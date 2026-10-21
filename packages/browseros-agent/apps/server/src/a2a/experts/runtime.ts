import type { A2AClientService } from '../client-service'
import { createServerA2AService } from '../server-service'
import { ExpertRegistry } from './registry'
import { DbExpertStore } from './store'

export function createExpertRegistry(
  client: A2AClientService = createServerA2AService(),
) {
  return new ExpertRegistry(new DbExpertStore(), client)
}
