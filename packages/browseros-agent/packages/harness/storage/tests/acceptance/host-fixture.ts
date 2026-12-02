import assert from 'node:assert/strict'
import { open } from 'node:fs/promises'
import { EXPERT_TASK_TOOLS } from '@browseros/harness-experts/tools/expert-tasks'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createPluginCatalog } from '../../../boot/src/catalog/plugin-catalog'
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
import { attachFixtureAcp, fixtureAcpPreset } from '../fixtures/acp'
import { checkCommittedTurn } from '../fixtures/committed-turn'
import {
  attachFixtureExperts,
  expertId,
  expertTool,
  readExpertTaskBindings,
} from '../fixtures/expert-catalog'
import { type loopFixture, modelFixture } from '../fixtures/native-loop'
import { mcpLoopFixture, mcpTool } from '../fixtures/outbound-mcp'
import {
  browserPreset,
  fixtureModel,
  fixtureModelCatalog,
  readPresetTurn,
  rootPreset,
} from '../fixtures/preset'
import {
  ACP_FIXTURE_ARGUMENT,
  runStdioAcpAgent,
} from '../fixtures/stdio-acp-agent'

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
  // 独立验收产物从自身启动真实 ACP 子进程，无开发目录或外置解释器依赖。
  if (path === ACP_FIXTURE_ARGUMENT) {
    const trace = process.argv[3]
    if (!trace) throw new Error('C6 ACP 夹具缺少旁证路径')
    return runStdioAcpAgent(trace)
  }
  const token = process.env.HARNESS_C6_TOKEN
  const mcpEndpoint = process.env.HARNESS_C6_MCP_ENDPOINT
  const mcpKey = process.env.HARNESS_C6_MCP_KEY
  const cardUrl = process.env.HARNESS_C6_EXPERT_CARD
  const ca = process.env.HARNESS_C6_EXPERT_CA
  const expertKey = process.env.HARNESS_C6_EXPERT_KEY
  const taskKey = process.env.HARNESS_C6_EXPERT_TASK_KEY
  if (
    !path ||
    !token ||
    !mcpEndpoint ||
    !mcpKey ||
    !cardUrl ||
    !ca ||
    !expertKey ||
    !taskKey
  )
    throw new Error('C6 Host 需要数据库、出站 MCP 和专家测试连接')
  await (await open(path, 'wx')).close()
  const hostEpoch = crypto.randomUUID()
  const model = modelFixture({
    finalStep: 8,
    toolName: (step) => {
      if (step === 3) return mcpTool
      if (step === 4) return expertTool
      if (step === 5) return EXPERT_TASK_TOOLS.send.name
      if (step === 6) return EXPERT_TASK_TOOLS.read.name
      if (step === 7) return EXPERT_TASK_TOOLS.cancel.name
      return 'echo-count'
    },
    argumentsText: (step) => {
      if (step === 3) return '{"note":"compiled evidence"}'
      if (step === 4) return '{}'
      if (step === 5)
        return JSON.stringify({ expertId, text: 'compiled evidence' })
      if (step === 6 || step === 7) {
        const task = readExpertTaskBindings(path)[0]
        if (!task?.observation) throw new Error('缺少已提交的专家任务绑定')
        return JSON.stringify({ taskId: task.taskId })
      }
      return String(step)
    },
  })
  let directory: ReturnType<typeof attachFixtureExperts>
  const {
    fixture,
    bootstrap: mcpBootstrap,
    remote,
  } = mcpLoopFixture(path, model, hostEpoch, composition, mcpEndpoint, mcpKey, {
    bindTurnSetup: (base) =>
      directory.experts.bindTurnSetup(async (request, signal) => {
        const setup = await base(request, signal)
        return {
          ...setup,
          modelLimits: { ...setup.modelLimits, maxRequestBytes: 32768 },
          toolLimits: {
            ...setup.toolLimits,
            maxArgumentsBytes: 256,
            maxModelContentBytes: 4096,
            maxResultBytes: 8192,
          },
          assembly: {
            ...setup.assembly,
            limits: {
              ...setup.assembly.limits,
              maxTools: 6,
              maxMessages: 24,
              maxInputBytes: 32768,
              maxMetadataBytes: 16384,
            },
          },
        }
      }),
  })
  directory = attachFixtureExperts(
    fixture,
    mcpBootstrap,
    {
      cardUrl,
      ca,
      key: expertKey,
    },
    { tasks: { key: taskKey } },
  )
  const { options: bootstrap } = attachFixtureAcp(
    fixture,
    `${path}.acp.jsonl`,
    { compiled: true },
    directory.bootstrap,
  )
  const { registry, definition } = fixture.tool
  const presets = createPresetRegistry(hostEpoch)
  presets.publish(fixture.own.profileId, {
    revision: 1,
    defaultRootAgentId: rootPreset.agent.agentDefinitionId,
    agents: [
      {
        ...rootPreset,
        model: fixtureModel,
        // 编译验收额外允许原计数与 MCP 工具，保留原 C6 业务序列。
        agent: {
          ...rootPreset.agent,
          tools: [...rootPreset.agent.tools, definition.toolName, mcpTool],
        },
      },
      browserPreset,
      fixtureAcpPreset,
    ],
  })
  const pluginCatalog = createPluginCatalog({
    hostEpoch,
    registry,
    canReadPlugin: ({ principal }) =>
      principal.profileId === fixture.own.profileId &&
      principal.subjectId === fixture.own.subjectId,
    canReadTool: () => true,
  })
  const diagnostics: HookDiagnostic['code'][] = []
  const hooks = createHookRegistry({
    hostEpoch,
    maxRegistrations: 2,
    maxPendingObservers: 2,
    onDiagnostic: ({ code }) => diagnostics.push(code),
  })
  const observed: ReturnType<typeof checkCommittedTurn>[] = []
  const observedTurns: string[] = []
  const observer: TurnObserver = {
    definition: {
      hookName: 'turn/settled',
      handlerId: 'c6-turn-settled',
      ownerId: 'c6-turn-observer',
      scopeId: rootPreset.agent.agentDefinitionId,
      profileId: fixture.own.profileId,
      capabilities: [],
      priority: 0,
      timeoutMs: 1000,
    },
    handler(input) {
      observed.push(checkCommittedTurn(path, input))
      observedTurns.push(input.event.turnId)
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
        ...bootstrap,
        presets,
        pluginCatalog,
        observability: { ...bootstrap.observability, recentDiagnostics: {} },
        diagnosticsExport: {},
        rolloutExport: {},
        core: {
          ...bootstrap.core,
          modelCatalog: fixtureModelCatalog(hostEpoch, fixture.own),
          hooks,
          // 验收在原 MCP Turn 中多读一次专家目录，保留原生产限额。
          limits: { ...bootstrap.core.limits, maxAssistantItems: 8 },
        },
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
  let shutdown: Awaited<ReturnType<HostLifecycle['shutdown']>>
  try {
    // 同一个目录绑定静态注册或 Cordis Fiber 注册，只在实际工具就绪后发布。
    const registered = registry.find(definition.scopeId, definition.toolName)
    if (!registered) throw new Error('C6 缺少目录工具的原注册')
    pluginCatalog.publish(fixture.own.profileId, 1, [
      {
        pluginId: 'fixture-tool',
        displayName: 'Fixture tools',
        apiVersion: 1,
        version: '1.0.0',
        ownerId: registered.ownerId,
        tools: [registered],
      },
    ])
    await host.start()
    await remote.refresh(AbortSignal.timeout(5000))
    await directory.refresh(AbortSignal.timeout(5000))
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
    shutdown = await host.shutdown({
      signal: AbortSignal.timeout(5000),
      deadlineAt: Date.now() + 5000,
    })
    await registration?.dispose()
  }
  if (shutdown.status !== 'stopped')
    throw new Error(`C6 Host 关闭未完成: ${shutdown.reason}`)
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
  for (const turnId of observedTurns) {
    // 对比真实 Driver 交给模型服务的输入与已提交的 JSON。
    assert.deepEqual(readPresetTurn(path, turnId).requests, model.requests)
  }
  console.log(
    JSON.stringify({
      observed,
      modelRequests: model.requests.length,
      toolDispatch: fixture.values,
    }),
  )
}
