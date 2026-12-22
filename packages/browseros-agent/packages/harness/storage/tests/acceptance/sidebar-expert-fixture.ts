import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { A2ANetworkPolicy } from '@browseros/harness-experts/a2a-client/network-policy'
import {
  createExpertCatalog,
  type ExpertAccess,
} from '@browseros/harness-experts/registry/catalog'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import type { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { isDelegateRegistry } from '../../../boot/src/factories/delegate-agent'
import { bindExpertCatalog } from '../../../boot/src/factories/expert-catalog'

/** 只编入验收 Host。固定 Card 响应，复用正式发现、发布和装配，用同名同 ID 检验来源隔离。 */
export async function publishSidebarExpert(
  {
    hostEpoch,
    core,
    tools,
  }: ReturnType<typeof createNativeProductOptions>['bootstrap'],
  principal: NativeProfileBinding,
  gate: string,
) {
  assert(hostEpoch && tools && isDelegateRegistry(tools.executor.registry))
  const owner = (access: ExpertAccess) =>
    sameNativeProfileBinding(principal, access.principal)
  const endpoint = 'https://expert.test/tasks'
  const catalog = createExpertCatalog({
    hostEpoch,
    canPublish: owner,
    isAllowed: (access) => owner(access) && existsSync(gate),
    discovery: {
      isAllowed: owner,
      network: new A2ANetworkPolicy({
        allowedPrivateHosts: ['expert.test'],
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
      fetch: (async (_input) =>
        Response.json({
          name: '工作区读取',
          description: '只展示 <em>能力说明</em>',
          version: '1',
          capabilities: { streaming: true },
          supportedInterfaces: [
            {
              url: endpoint,
              protocolVersion: '1.0',
              protocolBinding: 'JSONRPC',
            },
          ],
          defaultInputModes: ['text/plain'],
          defaultOutputModes: ['text/plain'],
          skills: [
            { id: 'read', name: '读取报告', description: 'Read', tags: [] },
          ],
        })) as typeof fetch,
    },
  })
  await catalog.refresh(
    {
      principal,
      authorization: { scopeId: 'fixture-publisher', policyRevision: '1' },
    },
    [
      {
        expertId: 'native-workspace-read',
        configRevision: '1',
        cardUrl: 'https://expert.test/card',
        authentication: 'none',
        endpoints: [endpoint],
      },
    ],
    AbortSignal.timeout(5000),
  )
  return bindExpertCatalog(
    catalog,
    tools.executor.registry,
    core.scopeRegistry,
    Date.now,
  )
}
