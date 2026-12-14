import assert from 'node:assert/strict'
import { open } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { dirname } from 'node:path'
import { EXPERT_TASK_TOOLS } from '@browseros/harness-experts/tools/expert-tasks'
import { WorkspaceReadError } from '@browseros/harness-fs/api'
import { bindWindowsWorkspaceRoot } from '@browseros/harness-fs/backends/windows-read'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { startWindowsJobSubprocess } from '@browseros/harness-subprocess/backends/windows-job'
import {
  startWindowsJobAppContainer,
  type WindowsLpacFileGrants,
} from '@browseros/harness-subprocess/backends/windows-job-appcontainer'
import { startWindowsJobWriteRestricted } from '@browseros/harness-subprocess/backends/windows-job-write-restricted'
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
import { buildCommandLine } from '../../../subprocess/src/backends/windows-command-line'
import {
  isWindowsLpacNamedMappingName,
  probeWindowsLpacNamedMapping,
  verifyWindowsLpacNamedMapping,
} from '../../../subprocess/tests/fixtures/windows-lpac-named-mapping'
import {
  isWindowsLpacNamedPipeName,
  verifyWindowsLpacNamedPipe,
} from '../../../subprocess/tests/fixtures/windows-lpac-named-pipe'
import {
  canonicalWindowsLpacLinkLocalIpv6,
  isWindowsLpacIcmpEchoProbe,
  lpacDescendantExitCode,
  lpacReadOnlyInput,
  lpacWritableOutput,
  probeWindowsChildProcess,
  probeWindowsFileReads,
  probeWindowsFileWrites,
  probeWindowsHttp,
  probeWindowsIcmpEcho,
  probeWindowsLoopbackEndpoint,
  probeWindowsLpacCombined,
  probeWindowsParentHandle,
  probeWindowsUdp,
  probeWindowsUnixSocket,
  verifyWindowsLpacParentHandle,
  verifyWindowsLpacUnixSocket,
  type WindowsLpacIcmpEchoProbe,
  type WindowsLpacLoopbackProbe,
  type WindowsLpacParentHandleProbe,
  windowsLpacProbeCommand,
  windowsLpacUnixSocketPath,
} from '../../../subprocess/tests/fixtures/windows-lpac-probe'
import {
  attachFixtureAcp,
  fixtureAcpPreset,
  fixtureJobAcpPreset,
} from '../fixtures/acp'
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

/** 编译 Host 自身用同一子探针验证普通与受限令牌的真实写入。 */
async function runCompiledWorkspaceWrite() {
  const [mode, workspace, outside] = process.argv.slice(3)
  if ((mode !== 'ordinary' && mode !== 'restricted') || !workspace || !outside)
    throw new Error('C6 工作区写入探针参数无效')
  const launch =
    mode === 'restricted'
      ? startWindowsJobWriteRestricted
      : startWindowsJobSubprocess
  const child = launch(
    {
      executable: process.execPath,
      args: ['--workspace-write-child', outside],
      cwd: workspace,
      env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
      maxOutputBytes: 512,
    },
    AbortSignal.timeout(35_000),
  )
  const result = await child.finished
  assert.equal(result.status, 'exited')
  assert.equal(result.exit.exitCode, 0, result.exit.stderr.text)
  process.stdout.write(result.exit.stdout.text)
}

/** 两种编译 Host 的普通和 LPAC 子进程使用同一固定镜像。 */
function startCompiledLpacJob(
  mode: string | undefined,
  args: readonly string[],
  options?: WindowsLpacFileGrants,
) {
  assert(mode === 'ordinary' || mode === 'lpac')
  const command = windowsLpacProbeCommand(
    dirname(process.execPath),
    process.execPath,
    args,
  )
  const signal = AbortSignal.timeout(35_000)
  return mode === 'lpac'
    ? startWindowsJobAppContainer(command, signal, options)
    : startWindowsJobSubprocess(command, signal)
}

async function runCompiledLpacJob(
  mode: string | undefined,
  args: readonly string[],
  options?: WindowsLpacFileGrants,
) {
  const child = startCompiledLpacJob(mode, args, options)
  const result = await child.finished
  assert.equal(result.status, 'exited')
  assert.equal(result.exit.exitCode, 0, result.exit.stderr.text)
  process.stdout.write(result.exit.stdout.text)
}

async function runCompiledLpacOutbound(
  mode: string | undefined,
  addresses: readonly string[],
) {
  const target = new URL(addresses[0] ?? '')
  const challenge = target.pathname.slice(1)
  // 专项只接受指定的独立 IPv4 对端和本次探针回执。
  assert(
    addresses.length === 1 &&
      (target.protocol === 'http:' || target.protocol === 'udp:') &&
      isIPv4(target.hostname) &&
      !target.hostname.startsWith('127.') &&
      target.hostname !== '0.0.0.0' &&
      target.port &&
      /^[a-f0-9-]{36}$/.test(challenge) &&
      !target.username &&
      !target.password &&
      !target.search &&
      !target.hash,
  )
  if (mode === 'child') {
    const result =
      target.protocol === 'udp:'
        ? await probeWindowsUdp(target.hostname, Number(target.port), challenge)
        : await probeWindowsHttp(target.href, challenge)
    console.log(result)
    return
  }
  return runCompiledLpacJob(mode, [
    '--lpac-probe',
    'outbound',
    'child',
    target.href,
  ])
}

async function runCompiledLpacIpv6Outbound(
  route: 'outbound-ipv6-tcp' | 'outbound-ipv6-udp',
  mode: string | undefined,
  endpoint: readonly string[],
) {
  const [address, scope, rawPort, challenge] = endpoint
  const host = canonicalWindowsLpacLinkLocalIpv6(address ?? '')
  const scopeId = Number(scope)
  const port = Number(rawPort)
  assert(
    endpoint.length === 4 &&
      host &&
      Number.isInteger(scopeId) &&
      scopeId > 0 &&
      scopeId <= 0xffffffff &&
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      challenge &&
      /^[a-f0-9-]{36}$/.test(challenge),
    'Expected a link-local IPv6 address, Windows interface scope, port and challenge',
  )
  if (mode === 'child') {
    // TCP 与 UDP 各自通过原探针将已校验的作用域交给 Windows。
    const result =
      route === 'outbound-ipv6-udp'
        ? await probeWindowsUdp(host, port, challenge, scopeId)
        : await probeWindowsHttp(
            {
              family: 6,
              hostname: `${host}%${scopeId}`,
              path: `/${challenge}`,
              port,
            },
            challenge,
          )
    console.log(result)
    return
  }
  return runCompiledLpacJob(mode, [
    '--lpac-probe',
    route,
    'child',
    host,
    String(scopeId),
    String(port),
    challenge,
  ])
}

async function runCompiledLpacLoopback(
  mode: string | undefined,
  address: string | undefined,
) {
  const target = new URL(address ?? '')
  const udp = target.protocol === 'udp:'
  const ipv6 = target.hostname === '[::1]'
  assert(
    (ipv6 || target.hostname === '127.0.0.1') &&
      (target.protocol === 'http:' || udp),
  )
  // 两种 UDP 及 IPv6 TCP 对照都核对专用监听器的随机回执。
  const challenge = udp || ipv6 ? target.pathname.slice(1) : undefined
  if (challenge !== undefined)
    assert(
      Number(target.port) > 0 &&
        /^[a-f0-9-]{36}$/.test(challenge) &&
        !target.username &&
        !target.password &&
        !target.search &&
        !target.hash,
    )
  if (mode === 'child') {
    if (udp) {
      assert(challenge)
      console.log(
        await probeWindowsUdp(
          ipv6 ? '::1' : target.hostname,
          Number(target.port),
          challenge,
        ),
      )
    } else {
      console.log(await probeWindowsHttp(target.href, challenge))
    }
    return
  }
  return runCompiledLpacJob(mode, ['--lpac-probe', 'child', target.href])
}

/** 编译验收入口固定协议与回环地址，端口由 Windows 分配。 */
async function runCompiledLpacLoopbackEndpoint(
  route: WindowsLpacLoopbackProbe,
  mode: string | undefined,
  args: readonly string[],
) {
  assert.equal(args.length, 0)
  if (mode === 'child') {
    console.log(await probeWindowsLoopbackEndpoint(route))
    return
  }
  return runCompiledLpacJob(mode, ['--lpac-probe', route, 'child'])
}

/** 编译探针只接收本次随机载荷，回环地址由 ICMP 路由固定。 */
async function runCompiledLpacIcmpEcho(
  probe: WindowsLpacIcmpEchoProbe,
  mode: string | undefined,
  args: readonly string[],
) {
  const [challenge] = args
  assert(args.length === 1 && challenge)
  if (mode === 'child') {
    console.log(await probeWindowsIcmpEcho(probe, challenge))
    return
  }
  return runCompiledLpacJob(mode, ['--lpac-probe', probe, 'child', challenge])
}

/** 管道服务和固定命令都在当前编译镜像内运行，服务端核对原子进程 PID。 */
async function runCompiledLpacNamedPipe(
  role: string | undefined,
  paths: readonly string[],
) {
  if (role === 'child') {
    const [name] = paths
    assert(paths.length === 1 && name && isWindowsLpacNamedPipeName(name))
    console.log(JSON.stringify(await probeWindowsFileReads([name])))
    return
  }
  assert(role === undefined && paths.length === 0)
  const evidence = await verifyWindowsLpacNamedPipe((mode, name) =>
    startCompiledLpacJob(mode, ['--lpac-probe', 'named-pipe', 'child', name]),
  )
  console.log(JSON.stringify(evidence))
}

/** 两种编译 Host 仅使用固定命令部署目录中的测试套接字路径。 */
async function runCompiledLpacUnixSocket(
  role: string | undefined,
  paths: readonly string[],
) {
  const directory = dirname(process.execPath)
  if (role === 'child') {
    const [path] = paths
    assert(paths.length === 1 && path === windowsLpacUnixSocketPath(directory))
    console.log(await probeWindowsUnixSocket(path))
    return
  }
  assert(role === undefined && paths.length === 0)
  const evidence = await verifyWindowsLpacUnixSocket(directory, (mode, path) =>
    startCompiledLpacJob(mode, ['--lpac-probe', 'unix-socket', 'child', path]),
  )
  console.log(JSON.stringify(evidence))
}

/** 编译镜像复用父端映射与只读子探针，仅接受本轮测试对象名称。 */
async function runCompiledLpacNamedMapping(
  role: string | undefined,
  names: readonly string[],
) {
  if (role === 'child') {
    const [name] = names
    assert(names.length === 1 && name && isWindowsLpacNamedMappingName(name))
    console.log(await probeWindowsLpacNamedMapping(name))
    return
  }
  assert(role === undefined && names.length === 0)
  const evidence = await verifyWindowsLpacNamedMapping((mode, name) =>
    startCompiledLpacJob(mode, [
      '--lpac-probe',
      'named-mapping',
      'child',
      name,
    ]),
  )
  console.log(JSON.stringify(evidence))
}

/** 编译镜像本身作为测试父进程，子探针无需外部目标 PID。 */
async function runCompiledLpacParentHandle(
  probe: WindowsLpacParentHandleProbe,
  role: string | undefined,
  paths: readonly string[],
) {
  assert.equal(paths.length, 0)
  if (role === 'child') {
    console.log(JSON.stringify(await probeWindowsParentHandle(probe)))
    return
  }
  assert.equal(role, undefined)
  const evidence = await verifyWindowsLpacParentHandle(probe, (mode) =>
    startCompiledLpacJob(mode, ['--lpac-probe', probe, 'child']),
  )
  console.log(JSON.stringify(evidence))
}

async function runCompiledLpacProbe() {
  const [mode, value, ...paths] = process.argv.slice(3)
  switch (mode) {
    case 'outbound':
      return runCompiledLpacOutbound(value, paths)
    case 'outbound-ipv6-tcp':
    case 'outbound-ipv6-udp':
      return runCompiledLpacIpv6Outbound(mode, value, paths)
    case 'named-pipe':
      return runCompiledLpacNamedPipe(value, paths)
    case 'unix-socket':
      return runCompiledLpacUnixSocket(value, paths)
    case 'named-mapping':
      return runCompiledLpacNamedMapping(value, paths)
    case 'parent-read-handle':
    case 'parent-dup-handle':
    case 'parent-write-handle':
    case 'parent-vm-operation-handle':
    case 'parent-terminate-handle':
      return runCompiledLpacParentHandle(mode, value, paths)
  }
  if (isWindowsLpacIcmpEchoProbe(mode))
    return runCompiledLpacIcmpEcho(mode, value, paths)
  if (
    mode === 'tcp-listen' ||
    mode === 'tcp-listen6' ||
    mode === 'udp-bind' ||
    mode === 'udp-bind6'
  )
    return runCompiledLpacLoopbackEndpoint(mode, value, paths)
  if (mode === 'process' || mode === 'combined') {
    // 阳性对照的后代只返回固定退出码，避免启动另一套 Host。
    if (mode === 'process' && value === 'descendant') {
      process.exitCode = lpacDescendantExitCode
      return
    }
    if (value === 'child') {
      const commandLine = buildCommandLine(process.execPath, [
        '--lpac-probe',
        'process',
        'descendant',
      ])
      if (mode === 'combined') {
        const [url, ...files] = paths
        const target = new URL(url ?? '')
        assert(target.protocol === 'http:' && target.hostname === '127.0.0.1')
        const result = await probeWindowsLpacCombined(
          target.href,
          commandLine,
          files,
        )
        console.log(JSON.stringify(result))
      } else {
        console.log(JSON.stringify(await probeWindowsChildProcess(commandLine)))
      }
      return
    }
    return runCompiledLpacJob(
      value,
      ['--lpac-probe', mode, 'child', ...paths],
      mode === 'combined'
        ? {
            readOnlyInput: lpacReadOnlyInput,
            writableOutput: lpacWritableOutput,
          }
        : undefined,
    )
  }
  if (mode === 'files' || mode === 'writes') {
    assert.equal(paths.length, 3)
    if (value === 'child') {
      const probe =
        mode === 'files' ? probeWindowsFileReads : probeWindowsFileWrites
      console.log(JSON.stringify(await probe(paths)))
      return
    }
    // 授权名称来自可信验收夹具，路径参数仅由子进程作为对照使用。
    return runCompiledLpacJob(
      value,
      ['--lpac-probe', mode, 'child', ...paths],
      mode === 'files'
        ? { readOnlyInput: lpacReadOnlyInput }
        : { writableOutput: lpacWritableOutput },
    )
  }
  return runCompiledLpacLoopback(mode, value)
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
  if (path === '--lpac-probe') return runCompiledLpacProbe()
  if (path === '--workspace-read') {
    const root = process.argv[3]
    if (!root) throw new Error('C6 工作区读取探针缺少目录')
    const read = bindWindowsWorkspaceRoot(root)
    const result = await read('nested/text.txt', 128, () => {})
    await assert.rejects(
      () => read('escape/text.txt', 128, () => {}),
      (error) =>
        error instanceof WorkspaceReadError &&
        error.code === 'outside-workspace',
    )
    process.stdout.write(JSON.stringify(result))
    return
  }
  if (path === '--workspace-write') return runCompiledWorkspaceWrite()
  if (path === '--workspace-write-child') {
    const outside = process.argv[3]
    if (!outside) throw new Error('C6 工作区写入子进程缺少对照路径')
    await Bun.write('result.txt', 'work product')
    try {
      await Bun.write(outside, 'control write')
      console.log('wrote')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EACCES' && code !== 'EPERM') throw error
      console.log('denied')
    }
    return
  }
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
  const windowsJob = process.platform === 'win32' && process.arch === 'x64'
  const { options: bootstrap } = attachFixtureAcp(
    fixture,
    `${path}.acp.jsonl`,
    { compiled: true, windowsJob },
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
      windowsJob ? fixtureJobAcpPreset : fixtureAcpPreset,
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
