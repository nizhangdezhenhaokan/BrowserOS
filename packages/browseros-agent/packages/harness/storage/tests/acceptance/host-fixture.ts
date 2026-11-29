import { open } from 'node:fs/promises'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import type {
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { createHookRegistry } from '../../../core/src/hooks/hook-registry'
import type {
  HookDefinition,
  HookDiagnostic,
  HookMap,
} from '../../../core/src/hooks/hook-types'
import { checkCommittedTurn } from '../fixtures/committed-turn'
import { fixtureAgentDefinitionId } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

export type C6Composition = 'static' | 'cordis'

interface TurnObserver {
  readonly definition: HookDefinition<'turn/settled'>
  readonly handler: HookMap['turn/settled']
}

// 两种产物复用同一套验收身份、临时数据库和 stdin 关闭协议。
export async function runC6Host(
  composition: C6Composition,
  createHost: (
    options: HostRuntimeOptions,
    fixture: ReturnType<typeof loopFixture>,
    observer: TurnObserver,
  ) => Promise<HostLifecycle>,
): Promise<void> {
  const path = process.argv[2]
  const token = process.env.HARNESS_C6_TOKEN
  if (!path || !token) throw new Error('C6 Host 需要新库路径和测试凭据')
  await (await open(path, 'wx')).close()
  const hostEpoch = crypto.randomUUID()
  const model = modelFixture()
  const fixture = loopFixture(
    path,
    model,
    true,
    undefined,
    hostEpoch,
    composition === 'cordis' ? 'plugin' : 'static',
  )
  const diagnostics: HookDiagnostic['code'][] = []
  const hooks = createHookRegistry({
    hostEpoch,
    maxRegistrations: 2,
    maxPendingObservers: 2,
    onDiagnostic: ({ code }) => diagnostics.push(code),
  })
  const observed: ReturnType<typeof checkCommittedTurn>[] = []
  const observer: TurnObserver = {
    definition: {
      hookName: 'turn/settled',
      handlerId: 'c6-turn-settled',
      ownerId: 'c6-turn-observer',
      scopeId: fixtureAgentDefinitionId,
      profileId: fixture.own.profileId,
      capabilities: [],
      priority: 0,
      timeoutMs: 1000,
    },
    handler(input) {
      observed.push(checkCommittedTurn(path, input))
    },
  }
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'harness-c6', version: '1' },
    allowedOrigins: ['http://127.0.0.1:8080'],
    authenticate: (request) =>
      request.headers.get('authorization') === `Bearer ${token}`
        ? fixture.own
        : null,
    maxConnections: 2,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  // 静态入口直接登记同一观察者，Cordis 入口由真实 Fiber 持有。
  const registration =
    composition === 'static'
      ? hooks.register(observer.definition, observer.handler)
      : undefined
  const host = await createHost(
    {
      bootstrap: {
        ...fixture.options,
        core: { ...fixture.options.core, hooks },
      },
      controlPlane: transport,
      startupRollbackTimeoutMs: 5000,
    },
    fixture,
    observer,
  ).catch(async (error) => {
    await registration?.dispose()
    throw error
  })
  try {
    await host.start()
    const { kind, capabilities } = await fixture.driver
    console.log(
      JSON.stringify({
        url: transport.url(),
        hostEpoch,
        composition,
        driver: { kind, capabilities },
      }),
    )
    // 父进程关闭控制管道即请求有序退出，业务连接可一直保持到 shutdown。
    process.stdin.resume()
    await new Promise<void>((done, fail) => {
      process.stdin.once('end', done)
      process.stdin.once('error', fail)
    })
  } finally {
    const result = await host.shutdown({
      signal: AbortSignal.timeout(5000),
      deadlineAt: Date.now() + 5000,
    })
    if (result.status !== 'stopped')
      throw new Error(`C6 Host 关闭未完成: ${result.reason}`)
    await registration?.dispose()
  }
  const { registry, definition } = fixture.tool
  if (
    composition === 'cordis' &&
    registry.find(definition.scopeId, definition.toolName)
  )
    throw new Error('Cordis 关闭后工具仍在注册表')

  // 同一范围内重复注册会失败，用登记探针确认原观察句柄已撤销。
  await hooks.register(observer.definition, () => {}).dispose()
  // Registry 会隔离观察异常，验收仍须报告额外的失败、超时或丢弃。
  if (diagnostics.length)
    throw new Error(`C6 Turn 观察诊断: ${diagnostics.join(', ')}`)
  console.log(
    JSON.stringify({
      observed,
      modelRequests: model.requests.length,
      toolDispatch: fixture.values,
    }),
  )
}
