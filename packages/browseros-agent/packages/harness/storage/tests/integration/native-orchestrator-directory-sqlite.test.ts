/** 同一 Host、同一目录。只有夹具的进程内 Orchestrator 获准列出专家。 */
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { EXPERT_RESOURCE_NAMESPACE } from '@browseros/harness-experts/registry/catalog'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import {
  isTerminalTurnStatus,
  type TurnStartParams,
} from '@browseros/harness-protocol/app/turn'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { directoryAuthorization } from '../../../../../apps/server/src/harness/native-product-experts'
import {
  createHostLifecycle,
  type HostControlPlaneContext,
} from '../../../boot/src/lifecycle/host-lifecycle'
import {
  caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  expertFixturePolicy,
  expertId,
  expertTool,
  readExpertBinding,
  readExpertTools,
} from '../fixtures/expert-catalog'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'
import {
  browserPreset,
  fixtureModelCatalog,
  readPresetTurn,
  rootPreset,
} from '../fixtures/preset'
import { toolPlugin } from '../fixtures/tool-plugin'

type Composition = 'static' | 'cordis'
function open(
  path: string,
  composition: Composition,
  prepared: ReturnType<typeof prepare>,
) {
  const { bootstrap } = prepared.product
  const { hostEpoch, experts, tools } = bootstrap
  assert(experts && tools)
  const model = modelFixture({
    toolName: expertTool,
    argumentsText: () => '{}',
    finalStep: (request) =>
      request.context.resources.references.some(
        (r) => r.namespace === EXPERT_RESOURCE_NAMESPACE,
      )
        ? 2
        : 1,
  })
  const loop = loopFixture(
    path,
    model,
    false,
    undefined,
    hostEpoch,
    composition === 'static' ? 'static' : 'plugin',
    undefined,
    undefined,
    bootstrap.core.scopeRegistry,
    (base) =>
      experts.bindTurnSetup(async (req, signal) => {
        const setup = await base(req, signal)
        return {
          ...setup,
          toolLimits: {
            ...setup.toolLimits,
            maxModelContentBytes: 4096,
            maxResultBytes: 8192,
          },
          assembly: {
            ...setup.assembly,
            limits: { ...setup.assembly.limits, maxTools: 2 },
          },
        }
      }),
    experts.registry,
  )
  const presets = createPresetRegistry(hostEpoch)
  presets.publish(profileBinding.profileId, {
    revision: 1,
    defaultRootAgentId: 'orchestrator',
    agents: [rootPreset, browserPreset],
  })
  const original = loop.options
  const fixtureTools = original.tools
  assert(fixtureTools)
  const access = scope(hostEpoch, 'read').authorization
  const internalThreads = new Set<string>()
  let context: HostControlPlaneContext | undefined
  const host = startProduct(composition, prepared, (boot) =>
    createHostLifecycle({
      ...boot,
      ...(composition === 'static'
        ? { composition }
        : { composition, plugins: toolPlugin(loop) }),
      controlPlane: {
        ...boot.controlPlane,
        start(current) {
          context = current
          return boot.controlPlane.start(current)
        },
      },
      bootstrap: {
        hostEpoch,
        experts,
        presets,
        storage: {
          ...boot.bootstrap.storage,
          resolveAccess(input, options) {
            if (input.authorization.scopeId === access.scopeId)
              return original.storage.resolveAccess(input, options)
            // 仅夹具中获准的内部执行使用此范围，复用原测试账户和 Host 归属检查。
            if (
              input.authorization.scopeId === directoryAuthorization.scopeId &&
              input.authorization.policyRevision ===
                directoryAuthorization.policyRevision
            )
              return original.storage.resolveAccess(
                { ...input, authorization: access },
                options,
              )
            return boot.bootstrap.storage.resolveAccess(input, options)
          },
        },
        core: {
          ...original.core,
          callerAccess: bootstrap.core.callerAccess,
          modelCatalog: fixtureModelCatalog(hostEpoch, loop.own),
          async resolveAdmissionPlan(request, signal) {
            assert(internalThreads.has(request.execution.threadId))
            const result = await original.core.resolveAdmissionPlan(
              request,
              signal,
            )
            if (!result.ok) return result
            return {
              ok: true,
              value: {
                ...result.value,
                budget: {
                  ...result.value.budget,
                  accountId: request.execution.turnId,
                },
                authorization: { ...directoryAuthorization, readOnly: true },
              },
            }
          },
        },
        tools: { ...fixtureTools, readCurrent: expertFixturePolicy(loop) },
      },
    }),
  )
  return {
    ...host,
    experts,
    async discover(wire: Awaited<ReturnType<typeof host.connect>>) {
      const facade = context?.getServices()?.facade
      assert(facade)
      const who = caller(hostEpoch)
      const {
        thread: { threadId },
      } = requireSuccess(await facade.createThread(who, {}))
      const params: TurnStartParams = {
        threadId,
        clientRequestId: crypto.randomUUID(),
        input: [{ type: 'text', text: '列出可用专家' }],
        budget: {
          maxSteps: 4,
          maxModelAttempts: 4,
          maxToolCalls: 2,
          timeoutMs: 5000,
        },
      }
      // 同一原 Thread 和请求不向已认证连接开放通用写入。
      expect((await wire.call('turn/start', params)).error.data).toMatchObject({
        code: 'PERMISSION_DENIED',
      })
      internalThreads.add(threadId)
      const { turnId } = requireSuccess(await facade.startTurn(who, params))
      const until = AbortSignal.timeout(5500)
      for (;;) {
        const { turn } = requireSuccess(
          await facade.readTurn(who, { threadId, turnId }),
        )
        if (isTerminalTurnStatus(turn.status)) {
          internalThreads.delete(threadId)
          expect(turn.status).toBe('completed')
          return turnId
        }
        expect(['created', 'running']).toContain(turn.status)
        until.throwIfAborted()
        await Bun.sleep(5)
      }
    },
  }
}

type Host = ReturnType<typeof open>
async function checkDirectory(
  path: string,
  host: Host,
  wire: Awaited<ReturnType<Host['connect']>>,
  name?: string,
) {
  const { catalogRevision, experts } = await wire.result('agent/list', {})
  const turnId = await host.discover(wire)
  const { admission, requests, dispatches } = readPresetTurn(path, turnId)
  expect(admission.configuration.agent.agentDefinitionId).toBe('orchestrator')
  const visible = name ? [expertTool] : []
  expect(requests[0]?.input.tools.map((t) => t.name)).toEqual(visible)
  expect(dispatches).toEqual(visible)
  const binding = readExpertBinding(path, turnId)
  const tools = readExpertTools(path, turnId)
  if (!name) {
    expect(experts).toEqual([])
    expect(binding).toBeUndefined()
    expect(tools).toEqual([])
    return
  }
  expect(experts).toHaveLength(1)
  expect(experts[0]).toMatchObject({ expertId, name })
  const expertRevision = experts[0]?.expertRevision
  assert(expertRevision)
  expect(binding).toEqual({
    catalogRevision,
    entries: [{ expertId, expertRevision }],
  })
  expect(tools).toHaveLength(1)
  expect(tools[0]).toMatchObject({
    claimed: 1,
    snapshot: {
      status: 'succeeded',
      output: { value: { agents: [{ id: expertId, name }] } },
    },
  })
  return { turnId, expertRevision }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 双端注册、撤下和换版与获准 Orchestrator 实际派发共享原目录`,
    () =>
      withSqliteFile(async (path) => {
        await using remote = await startNativeExpertFixture(
          profileBinding,
          'candidate',
        )
        const host = open(
          path,
          composition,
          prepare(path, await remote.options()),
        )
        const target = { expertId, configRevision: 'v1' }
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const left = await host.connect()
          const right = await host.connect()
          await host.experts.drain()
          await checkDirectory(path, host, right)
          expect(
            (await left.call('thread/create', {})).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          const current = await left.result('agent/expert/candidates/read', {})
          expect(current.items).toEqual([target])
          expect(remote.calls()).toBe(0)
          const request = {
            ...target,
            afterDiscoveryId: current.discoveryId,
            requestId: crypto.randomUUID(),
          }
          const added = await left.result('agent/expert/register', request)
          expect(
            await right.result('agent/expert/registration/read', request),
          ).toEqual({ receipt: added })
          const first = await checkDirectory(path, host, right, 'Expert first')
          assert(first)
          remote.assertDiscoveredOnce()
          const access = {
            principal: profileBinding,
            authorization: directoryAuthorization,
          }
          const original = { expertId, expertRevision: first.expertRevision }
          const skills = host.experts.readSkills(access, original)
          assert(skills)
          expect(skills.canDeliver()).toBeTrue()
          remote.update('refreshed')
          const discovery = await right.result('agent/discovery/refresh', {
            afterDiscoveryId: added.discoveryId,
          })
          await host.experts.drain()
          const refreshed = await checkDirectory(
            path,
            host,
            left,
            'Expert refreshed',
          )
          assert(refreshed)
          expect(refreshed.expertRevision).not.toBe(first.expertRevision)
          expect(skills.canDeliver()).toBeFalse()
          expect(host.experts.readSkills(access, original)).toBeUndefined()
          const refreshedRef = {
            expertId,
            expertRevision: refreshed.expertRevision,
          }
          const renewed = host.experts.readSkills(access, refreshedRef)
          assert(renewed)
          expect(renewed.canDeliver()).toBeTrue()
          const off = await left.result('agent/expert/enabled/set', {
            ...target,
            afterDiscoveryId: discovery.discoveryId,
            enabled: false,
            expectedRevision: 0,
          })
          await checkDirectory(path, host, right)
          expect(renewed.canDeliver()).toBeFalse()
          expect(host.experts.readSkills(access, refreshedRef)).toBeUndefined()
          remote.update('updated')
          await right.result('agent/expert/enabled/set', {
            ...target,
            afterDiscoveryId: off.discoveryId,
            enabled: true,
            expectedRevision: 1,
          })
          await host.experts.drain()
          const next = await checkDirectory(path, host, left, 'Expert updated')
          assert(next)
          expect(next.expertRevision).not.toBe(first.expertRevision)
          expect(next.expertRevision).not.toBe(refreshed.expertRevision)
          expect(
            readExpertBinding(path, first.turnId)?.entries[0]?.expertRevision,
          ).toBe(first.expertRevision)
          expect(host.experts.readSkills(access, original)).toBeUndefined()
          expect(remote.calls()).toBe(3)
          expect(remote.authenticated()).toBe(3)
          expect(remote.nonDiscovery()).toBe(0)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    20000,
  )
}
