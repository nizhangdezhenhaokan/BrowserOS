import assert from 'node:assert/strict'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { readNativeProductExpertOptions } from '../../../../../apps/server/src/harness/native-product-expert-config'
import {
  createExpertFixtureServer,
  expertId as defaultExpertId,
} from './expert-catalog'

/** 使用真实 TLS、端点白名单和发现凭据。信任只传给测试请求或独立验收子进程。 */
export async function startNativeExpertFixture(
  profileBinding: NativeProfileBinding,
  mode: 'preset' | 'candidate' | 'both' = 'preset',
  successor?: { key: string; cardUrl: string },
  send?: {
    readKey?: string | undefined
    cancelKey?: string | undefined
    key: string
    handle: (request: Request) => Promise<Response>
  },
  expertId = defaultExpertId,
) {
  const server = await createExpertFixtureServer(
    crypto.randomUUID(),
    send?.handle,
    '127.0.0.1',
  )
  const route = {
    expertId,
    configRevision: 'v1',
    cardUrl: server.cardUrl,
    endpoints: [new URL('/tasks', server.cardUrl).href],
    authentication: 'bearer',
    credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_FIXTURE',
  }
  const environment = {
    HARNESS_NATIVE_EXPERTS: '1',
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify({
      profileBinding,
      ...(send?.cancelKey && {
        taskCancelGrants: [
          {
            expertId,
            configRevision: 'v1',
            authentication: 'bearer',
            credentialRef: 'HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_FIXTURE',
          },
        ],
      }),
      ...(send?.readKey && {
        taskReadGrants: [
          {
            expertId,
            configRevision: 'v1',
            authentication: 'bearer',
            credentialRef: 'HARNESS_NATIVE_EXPERT_READ_TOKEN_FIXTURE',
          },
        ],
      }),
      ...(send && {
        taskGrants: [
          {
            expertId,
            configRevision: 'v1',
            authentication: 'bearer',
            credentialRef: 'HARNESS_NATIVE_EXPERT_TASK_TOKEN_FIXTURE',
          },
        ],
      }),
      ...(successor && {
        successors: [
          {
            expertId: mode === 'both' ? 'registered-expert' : expertId,
            fromConfigRevision: mode === 'both' ? 'v2' : 'v1',
            configRevision: mode === 'both' ? 'v3' : 'v2',
            cardUrl: successor.cardUrl,
            endpoints: [new URL('/tasks', successor.cardUrl).href],
            authentication: 'bearer',
            credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_SUCCESSOR',
          },
        ],
      }),
      ...(mode !== 'candidate' && { experts: [route] }),
      ...(mode === 'candidate' && { candidates: [route] }),
      ...(mode === 'both' && {
        candidates: [
          { ...route, expertId: 'registered-expert', configRevision: 'v2' },
        ],
      }),
    }),
    HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS: '["127.0.0.1"]',
    HARNESS_NATIVE_EXPERT_TOKEN_FIXTURE: server.key,
    ...(send?.cancelKey && {
      HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_FIXTURE: send.cancelKey,
    }),
    ...(send?.readKey && {
      HARNESS_NATIVE_EXPERT_READ_TOKEN_FIXTURE: send.readKey,
    }),
    ...(send && { HARNESS_NATIVE_EXPERT_TASK_TOKEN_FIXTURE: send.key }),
    ...(successor && { HARNESS_NATIVE_EXPERT_TOKEN_SUCCESSOR: successor.key }),
    NODE_EXTRA_CA_CERTS: server.caPath,
  }
  return {
    ...server,
    environment,
    async options(second?: { key: string; cardUrl: string }) {
      const config = JSON.parse(environment.HARNESS_NATIVE_EXPERT_CONFIG)
      if (second)
        config.experts.push({
          expertId: 'second-expert',
          configRevision: 'v2',
          cardUrl: second.cardUrl,
          endpoints: [new URL('/tasks', second.cardUrl).href],
          authentication: 'bearer',
          credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_SECOND',
        })
      const options = await readNativeProductExpertOptions(
        {
          ...environment,
          HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify(config),
          HARNESS_NATIVE_EXPERT_TOKEN_SECOND: second?.key,
        },
        profileBinding,
      )
      assert(options)
      return {
        ...options,
        fetch: (async (input, init) => {
          const tls = init && 'tls' in init ? init.tls : undefined
          return fetch(input, { ...init, tls: { ...tls, ca: server.ca } })
        }) as typeof fetch,
      }
    },
    assertDiscoveredOnce() {
      assert.equal(server.calls(), 1)
      assert.equal(server.authenticated(), 1)
      assert.equal(server.nonDiscovery(), 0)
    },
    [Symbol.asyncDispose]: server.stop,
  }
}
