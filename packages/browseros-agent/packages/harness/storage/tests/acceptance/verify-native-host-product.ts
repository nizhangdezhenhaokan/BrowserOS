import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DEEPSEEK_V41_FLASH_PROMPT_REVISION } from '@browseros/harness-models/deepseek-input-estimate'
import { ThreadEventNotificationSchema } from '@browseros/harness-protocol/app/event-stream'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import {
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NativeBrowserGrantReceiptSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import {
  NATIVE_CLIENT_CONNECT,
  NATIVE_CLIENT_CONNECTION,
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_MAX_FRAME_BYTES,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import {
  NATIVE_WORKSPACE_GRANT,
  NATIVE_WORKSPACE_GRANT_CAPABILITY,
  NATIVE_WORKSPACE_REVOKE,
  NativeWorkspaceGrantReceiptSchema,
  NativeWorkspaceRevokeReceiptSchema,
} from '@browseros/harness-protocol/native/workspace-grant'
import {
  HARNESS_ERROR_CODES,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import { JsonlFramer } from '@browseros/harness-protocol/rpc/jsonl-framing'
import { JsonRpcSuccessResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { createHarnessCore } from '../../../core/src/create-harness-core'
import { stageThreadCreation } from '../../../core/src/persistence/admission-facts'
import { seedAgentExecutions } from '../fixtures/agent-execution'
import {
  caller,
  checkSqliteStartup,
  coreOptions,
  nativeDriver,
  requireSuccess,
  scope,
  shutdownCore,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { startBrowserPresetProvider } from '../fixtures/deepseek-sse'
import { expertId, readExpertBinding } from '../fixtures/expert-catalog'
import { expertSendFixture } from '../fixtures/expert-turn'
import { startChatProvider } from '../fixtures/native-chat-provider'
import { seedDiagnostics } from '../fixtures/native-diagnostics'
import { seedNativeJobs } from '../fixtures/native-jobs'
import { type NativeMcpFixture, seedNativeMcp } from '../fixtures/native-mcp'
import { seedNativePlugins } from '../fixtures/native-plugins'
import { startNativeExpertFixture as openNativeExpert } from '../fixtures/native-product-experts'
import { seedNativeSkills } from '../fixtures/native-skills'
import { seedNativeWorkflow } from '../fixtures/native-workflow'
import { directoryIdentity } from '../fixtures/native-workspace-identity'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import { stageThreadTranscript } from '../fixtures/thread-transcript'
import { waitForValue } from '../fixtures/tool-task'
import { connectWire } from '../fixtures/wire-client'
import { verifySignedAgentExecution } from './sidebar-agent-execution'
import {
  signedClientPlugins,
  signedExpertPresentation,
} from './sidebar-client-plugins'
import { signedDiagnostics } from './sidebar-diagnostics'
import { signedJobs } from './sidebar-jobs'
import { verifySignedMcp, verifySignedServices } from './sidebar-mcp'
import {
  signedPluginDenied,
  signedPluginLifecycle,
  signedPlugins,
} from './sidebar-plugins'
import {
  threadApprovalScenario,
  threadApprovalScenarios,
} from './sidebar-thread-approval'
import type { ThreadTurnScenario } from './sidebar-thread-turn'
import { signedWorkflow } from './sidebar-workflow'
import {
  verifyProductChromium,
  verifyStartupProfileChromium,
  verifyWorkspaceLedger,
} from './verify-chromium-native-ipc'
import { verifyNativeProductGraph } from './verify-host-graph'
import { verifyLoopbackRelease } from './verify-loopback-release'

/** 专项和默认场景共用清理证据。只在真实释放并重新独占原监听端口后记录。 */
async function startNativeExpertFixture(
  ...args: Parameters<typeof openNativeExpert>
) {
  const fixture = await openNativeExpert(...args)
  return {
    ...fixture,
    async [Symbol.asyncDispose]() {
      await fixture[Symbol.asyncDispose]()
      await verifyLoopbackRelease(fixture.cardUrl)
      console.log('Released controlled A2A listener')
    },
  }
}

async function releasePreset(
  provider?: Awaited<ReturnType<typeof startBrowserPresetProvider>>,
) {
  if (!provider) return
  const url = provider.server.url.href
  await provider.server.stop(true)
  await verifyLoopbackRelease(url)
  console.log('Released controlled Browser preset listener')
}

const [artifact, chromiumArg, suppliedExtensionId, probe] =
  process.argv.slice(2)
assert(
  process.platform === 'win32' &&
    artifact &&
    chromiumArg &&
    suppliedExtensionId,
)
const chromium = chromiumArg
const extensionId = suppliedExtensionId
assert.match(extensionId, /^[a-p]{32}$/)
const seededProbeModes = {
  '--workspace-seeded': ['seeded'],
  '--workspace-subscription-budget': ['seeded-subscription-budget'],
  '--workspace-turn-events': ['seeded-turn-events'],
  '--workspace-sidebar-submit': [
    'seeded-sidebar-submit',
    'seeded-sidebar-submit-receipt',
    'seeded-sidebar-submit-request',
    'seeded-sidebar-submit-late',
    'seeded-sidebar-submit-dismiss',
  ],
  '--thread-workspace': [
    'seeded-thread-preview',
    'seeded-thread-replace',
    'seeded-thread-empty',
    'seeded-thread-cancel',
    'seeded-thread-cancel-lost',
    'seeded-thread-cancel-request',
  ],
  '--workspace-sidebar-progress': [
    'seeded-sidebar-progress',
    'seeded-sidebar-preview-pending',
    'seeded-sidebar-preview-empty',
  ],
  '--workspace-sidebar-cancel': [
    'seeded-sidebar-cancel',
    'seeded-sidebar-cancel-request',
    'seeded-sidebar-cancel-receipt',
    'seeded-sidebar-cancel-revoked',
    'seeded-sidebar-cancel-completed',
  ],
  '--workspace-restored-turn-events': ['seeded-restored-turn-events'],
  '--workspace-admission-turn-events': ['seeded-admission-turn-events'],
  '--workspace-check-admission-turn-events': [
    'seeded-check-admission-turn-events',
  ],
  '--workspace-cancel-turn-events': ['seeded-restored-interrupt-events'],
  '--workspace-resume-turn-events': [
    'seeded-resume-turn-events',
    'seeded-resume-interrupt-events',
  ],
  '--workspace-admission-parallel': ['seeded-admission-parallel'],
  '--workspace-admission-dismiss': ['seeded-admission-dismiss'],
  '--workspace-admission-retry': [
    'seeded-admission-retry',
    'seeded-admission-retry-race',
  ],
  '--workspace-cancel': ['seeded-cancel'],
  '--workspace-cancel-reopen': [
    'seeded-cancel-reopen-request',
    'seeded-cancel-reopen-receipt',
  ],
  '--workspace-cancel-cross-tab': ['seeded-cancel-cross-tab'],
  '--workspace-cancel-active-tabs': ['seeded-cancel-active-tabs'],
  // 另一页结清原尝试后，暂停轮询的跟踪页用原连接补查一次。
  '--workspace-cancel-peer-refresh': ['seeded-cancel-peer-refresh'],
  '--workspace-cancel-parallel-turns': ['seeded-cancel-parallel-turns'],
  // 使用真实签名设置页，逆登记顺序逐条恢复原 Turn。
  '--workspace-cancel-select': ['seeded-cancel-select'],
  // 同一原尝试在两个已打开页面和重开页面中保持隐藏状态。
  '--workspace-cancel-hide': ['seeded-cancel-hide'],
  // 两条都隐藏时只移回一条，并核对同一尝试在各签名页的显示状态。
  '--workspace-cancel-unhide': ['seeded-cancel-unhide'],
} as const
const modes =
  probe && Object.hasOwn(seededProbeModes, probe)
    ? seededProbeModes[probe as keyof typeof seededProbeModes]
    : undefined
const agentExecutionProbe = probe === '--agent-execution'
const pluginProbe =
  probe === '--plugins' ||
  probe === '--plugin-lifecycle' ||
  probe === '--browser-plugin' ||
  probe === '--client-plugins' ||
  probe === '--expert-presentation'
const mcpProbe = probe === '--mcp'
const serviceProbe = probe === '--service-catalog'
const inspectionProbe =
  probe === '--diagnostics' || probe === '--artifact-download'
const workflowProbe = probe === '--workflow'
const jobsProbe = probe === '--jobs'
const skillsProbe = probe === '--skills'
const presetProbe = probe === '--chat-presets'
const threadChatProbe = probe === '--thread-chat'
const threadHistoryProbe = probe === '--thread-history'
const directoryWatchProbe = probe === '--thread-list-watch'
const threadListProbe =
  probe === '--thread-list' || threadHistoryProbe || directoryWatchProbe
const expertDirectoryProbe = probe === '--expert-directory'
const threadExpertProbe = probe === '--thread-expert'
const expertTurnProbe = probe === '--expert-turn' || threadExpertProbe
const historyWatchProbe =
  probe === '--thread-history-watch' ||
  probe === '--thread-turn' ||
  probe === '--thread-interrupt' ||
  probe === '--thread-approval'
function matchesThreadProbe(kind: true | ThreadTurnScenario) {
  if (kind === true) return probe === '--thread-history-watch'
  if (threadApprovalScenario(kind)) return probe === '--thread-approval'
  return kind === 'turn-state'
    ? probe === '--thread-turn'
    : probe === '--thread-interrupt'
}
const browserSubmitProbe = probe === '--browser-sidebar-submit'
const browserCancelProbe = probe === '--browser-sidebar-cancel'
const browserSidebarProbe =
  historyWatchProbe ||
  expertDirectoryProbe ||
  probe === '--browser-sidebar-progress' ||
  browserSubmitProbe ||
  browserCancelProbe
const pythonDomainProbe = probe === '--python-domain'
const startupProfileProbe = probe === '--startup-profile' || pythonDomainProbe
assert(
  probe === undefined ||
    threadListProbe ||
    threadChatProbe ||
    agentExecutionProbe ||
    pluginProbe ||
    mcpProbe ||
    serviceProbe ||
    jobsProbe ||
    inspectionProbe ||
    workflowProbe ||
    skillsProbe ||
    presetProbe ||
    startupProfileProbe ||
    expertTurnProbe ||
    browserSidebarProbe ||
    probe === '--workspace-sidebar-picker' ||
    probe === '--workspace' ||
    modes,
)
assert(chromium !== '--stdio-only' || probe === undefined)
const host = resolve(artifact)
// 验收用隔离环境，调用方的真实配置不进入测试子进程。
const defaultHostEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !/^HARNESS_NATIVE_(?:BROWSER_|CHAT_|SKILL_|MCP_|PLUGINS_|EXPERT)/i.test(
        name,
      ),
  ),
)
const selected = caller('native-product-seed')
const foreign = {
  ...selected,
  principal: { profileId: 'foreign-profile', subjectId: 'foreign-subject' },
}

/** 由真实 Core 先写入两个 Profile，用同一个 SQLite 库验证读取范围。 */
async function seedThreads(
  path: string,
  directory = false,
  transcript = false,
) {
  await mkdir(dirname(path), { recursive: true })
  const { hostEpoch } = selected
  const { owner, persistence } = await createSqliteStorage({
    ...sqliteOptions(path, hostEpoch),
    ...(transcript && { now: () => new Date(1700000000000).toISOString() }),
    resolveAccess: async () => ({ type: 'profile' }),
  })
  const core = createHarnessCore({
    ...coreOptions(hostEpoch),
    hostEpoch,
    persistence,
    drivers: [
      nativeDriver({
        execute() {
          throw new Error('Thread seed must not execute Turns')
        },
        async interrupt() {
          throw new Error('Thread seed has no Turn to interrupt')
        },
      }),
    ],
    callerAccess: createCallerAccess(hostEpoch, async ({ caller }) =>
      caller.type === 'internal'
        ? {
            allowed: true,
            authorization: scope(hostEpoch, 'write').authorization,
          }
        : { allowed: false },
    ),
    checkStartup: (context) => checkSqliteStartup(context, persistence),
  })
  try {
    await core.start()
    const title = 'Native Host SQLite 带标题线程'
    const first = requireSuccess(
      await core.facade.createThread(selected, { title }),
    )
    const second = requireSuccess(
      await core.facade.createThread(foreign, { title: '其他 Profile' }),
    )
    if (directory) {
      // 同毫秒的 17 条可见会话跨越一页。内部线程在排序前过滤，不能挤占第一页。
      const now = first.thread.updatedAt + 1
      const rows = [
        ...Array.from({ length: 17 }, (_, index) => {
          const n = String(index + 1).padStart(2, '0')
          return { threadId: `root-${n}`, title: `原生会话 ${n}` }
        }),
        { threadId: 'archive', title: '归档样本', archived: true },
        {
          threadId: 'internal-browser',
          title: '内部委派',
          origin: {
            type: 'delegation' as const,
            delegationId: 'delegation',
            parentThreadId: first.thread.threadId,
          },
        },
        {
          threadId: 'internal-query',
          title: '内部查询',
          agentDefinitionId: 'native-expert-task-read',
        },
        {
          threadId: 'internal-control',
          title: '内部管理',
          agentDefinitionId: 'native-expert-task-control',
        },
      ]
      for (const row of rows) {
        const result = await persistence.write(
          scope(hostEpoch, 'write'),
          async (tx) => {
            const snapshot = await stageThreadCreation(tx, {
              ...first.thread,
              createdAt: now,
              updatedAt: now,
              ...row,
            })
            if (
              transcript &&
              (row.threadId === 'root-01' || row.threadId === 'root-02')
            )
              await stageThreadTranscript(tx, snapshot, hostEpoch)
            return { action: 'commit', value: null }
          },
        )
        if (result.status !== 'committed')
          throw new Error('无法写入根会话夹具', { cause: result })
      }
    }
    return {
      directory,
      transcript,
      selectedId: first.thread.threadId,
      foreignId: second.thread.threadId,
      title,
    }
  } finally {
    await shutdownCore(core, owner)
  }
}

async function runProduct(
  args: string[],
  frames: object[] = [],
  options?: { env: Record<string, string | undefined>; cwd?: string },
) {
  const child = Bun.spawn([host, ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
    env: defaultHostEnvironment,
    ...options,
  })
  const timer = setTimeout(() => child.kill(), 15_000)
  try {
    for (const frame of frames) child.stdin.write(`${JSON.stringify(frame)}\n`)
    child.stdin.end()
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (exit !== 0)
      console.log(
        'Native stdio refused',
        JSON.stringify({ pid: child.pid, exit }),
      )
    return { exit, stdout, stderr, pid: child.pid }
  } finally {
    clearTimeout(timer)
  }
}

// 独立核算直接启动的 exe 与 Chromium 托管的进程。仅在资源交接成功后记录握手代。
function recordStdioRelease(pid: number, hostEpoch: string, scenario: string) {
  console.log(
    'Native stdio release',
    JSON.stringify({ pid, hostEpoch, scenario }),
  )
}

/** 编译 exe 通过私有启动、授予及取票，正式应用 Client 验证读取和原凭据。 */
type DirectoryMode =
  | 'published'
  | 'foreign'
  | 'private'
  | 'invalid-card'
  | 'invalid-config'

async function verifyCompiledDirectory(
  initial: ReturnType<typeof connectWire>,
  mode: DirectoryMode | undefined,
  releaseDiscovery: (() => void) | undefined,
) {
  const state =
    mode === 'published'
      ? { status: 'ready', catalogRevision: 1 }
      : mode === 'invalid-card' || mode === 'private'
        ? { status: 'failed', catalogRevision: 0 }
        : { status: 'inactive', catalogRevision: 0 }
  const startup = await initial.result('agent/list/watch', {})
  if (releaseDiscovery || startup.status === 'discovering') {
    assert.deepEqual(startup, { status: 'discovering', catalogRevision: 0 })
    assert.deepEqual(await initial.result('agent/list', {}), {
      builtins: ['native-workspace-read'],
      catalogRevision: 0,
      experts: [],
    })
    releaseDiscovery?.()
    const notice = await initial.waitFor(() =>
      initial.frames.find((frame) => frame.method === 'agent/list/changed'),
    )
    assert.deepEqual(notice, {
      jsonrpc: '2.0',
      method: 'agent/list/changed',
      params: state,
    })
    assert.deepEqual(await initial.result('agent/list/watch', {}), state)
  } else assert.deepEqual(startup, state)
  if (mode === 'published') {
    const snapshot = await initial.result('agent/list', {})
    assert.equal(snapshot.catalogRevision, 1)
    assert.deepEqual(snapshot.builtins, ['native-workspace-read'])
    assert.deepEqual(
      snapshot.experts.map((entry) => entry.expertId),
      [expertId],
    )
    const [entry] = snapshot.experts
    assert(entry)
    const target = { expertId, expertRevision: entry.expertRevision }
    assert.deepEqual(await initial.result('agent/expert/skills/read', target), {
      ...target,
      catalogRevision: 1,
      skills: [{ name: 'Read', description: 'Summarize', tags: ['read'] }],
    })
    const stale = await initial.call('agent/expert/skills/read', {
      ...target,
      expertRevision: crypto.randomUUID(),
    })
    assert.deepEqual(stale.error.data, {
      code: HARNESS_ERROR_CODES.STALE_RESOURCE,
      retryable: false,
    })
    assert.deepEqual(await initial.result('agent/list', {}), snapshot)
  } else {
    assert.deepEqual(await initial.result('agent/list', {}), {
      builtins: ['native-workspace-read'],
      catalogRevision: 0,
      experts: [],
    })
  }
}

async function verifyCompiledWorkspace(path: string, mode?: DirectoryMode) {
  const threads = await seedThreads(path)
  const root = join(dirname(path), 'workspace')
  const filename = 'stage12.txt'
  const contents = randomUUID()
  await mkdir(root)
  await writeFile(join(root, filename), contents)
  const profileBinding = selected.principal
  await using expert = mode
    ? await startNativeExpertFixture(
        mode === 'foreign' ? foreign.principal : profileBinding,
      )
    : undefined
  const env = { ...defaultHostEnvironment, ...expert?.environment }
  if (mode === 'private') delete env.HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS
  if (mode === 'invalid-card') expert?.invalid(true)
  const releaseDiscovery =
    mode === 'published' || mode === 'invalid-card'
      ? expert?.holdDiscovery()
      : undefined
  if (mode === 'invalid-config')
    env.HARNESS_NATIVE_EXPERT_CONFIG = 'invalid-config-token'
  const browserEpoch = randomUUID()
  const launchId = randomUUID()
  const child = Bun.spawn(
    [
      host,
      '--native-stdio',
      path,
      browserEpoch,
      launchId,
      profileBinding.profileId,
      profileBinding.subjectId,
      '--client-extension-id',
      extensionId,
    ],
    {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
      env,
    },
  )
  const timer = setTimeout(() => child.kill(), 20_000)
  const stderr = new Response(child.stderr).text()
  async function* readReplies() {
    const framer = new JsonlFramer(HOST_IPC_MAX_FRAME_BYTES)
    for await (const chunk of child.stdout) {
      for (const frame of framer.push(chunk))
        yield JsonRpcSuccessResponseSchema.parse(JSON.parse(frame))
    }
    framer.finish()
  }
  const replies = readReplies()
  let nextId = 0
  async function sendNative(method: string, params: object) {
    const id = ++nextId
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
    )
    await child.stdin.flush()
    return id
  }
  async function readNative(id: number) {
    const reply = await replies.next()
    assert(!reply.done && reply.value.id === id)
    return reply.value.result
  }
  async function request(method: string, params: object) {
    return readNative(await sendNative(method, params))
  }
  const wires: ReturnType<typeof connectWire>[] = []
  async function connect() {
    const ticket = NativeClientConnectionSchema.parse(
      await request(NATIVE_CLIENT_CONNECT, { extensionId }),
    )
    const url = new URL(`ws://127.0.0.1:${ticket.port}/harness/ws`)
    const wire = connectWire(url, {
      origin: `chrome-extension://${extensionId}`,
      'sec-websocket-protocol': `${NATIVE_CLIENT_WEBSOCKET_PROTOCOL}, ${NATIVE_CLIENT_TICKET_PREFIX}${ticket.ticket}`,
    })
    wires.push(wire)
    const initialization = await wire.initialize()
    assert.equal(initialization.hostEpoch, ticket.hostEpoch)
    assert.equal(
      initialization.capabilities.transport.maxSubscriptionsPerConnection,
      2,
    )
    return { wire, port: ticket.port }
  }
  try {
    const { hostEpoch, capabilities } = HostIpcHandshakeResultSchema.parse(
      await request(HOST_IPC_HANDSHAKE_METHOD, {
        browserEpoch,
        launchId,
        profileBinding,
        ipcVersion: HOST_IPC_VERSION,
        clientConnection: NATIVE_CLIENT_CONNECTION,
        workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY,
      }),
    )
    assert.equal(capabilities.workspaceGrant, NATIVE_WORKSPACE_GRANT_CAPABILITY)
    const { workspaceId } = NativeWorkspaceGrantReceiptSchema.parse(
      await request(NATIVE_WORKSPACE_GRANT, {
        hostEpoch,
        profileBinding,
        root,
        revision: 1,
        directoryIdentity: directoryIdentity(root),
      }),
    )
    const { wire: initial } = await connect()
    await verifyCompiledDirectory(initial, mode, releaseDiscovery)
    assert.deepEqual(
      (await initial.call('browser/turn/thread/create', undefined)).error.data,
      { code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED, retryable: false },
    )
    const {
      thread: { threadId },
    } = await initial.result('workspace/read/thread/create', undefined)
    const command = {
      threadId,
      workspaceId,
      clientRequestId: randomUUID(),
      path: filename,
    }
    const receipt = await initial.result('workspace/read/start', command)
    await initial.disconnect()
    const { wire, port } = await connect()
    assert.deepEqual(
      await wire.result('workspace/read/start', command),
      receipt,
    )
    const target = { threadId, turnId: receipt.turnId }
    for (const other of [threads.selectedId, threads.foreignId]) {
      const { error } = await wire.call('turn/interrupt', {
        ...target,
        threadId: other,
      })
      assert.deepEqual(error.data, {
        code:
          other === threads.foreignId
            ? HARNESS_ERROR_CODES.STALE_RESOURCE
            : HARNESS_ERROR_CODES.PERMISSION_DENIED,
        retryable: false,
        ...(other === threads.foreignId && { threadId: other }),
      })
      const preview = await wire.call('workspace/read/result', {
        ...target,
        threadId: other,
      })
      assert.deepEqual(preview.error.data, {
        code: HARNESS_ERROR_CODES.STALE_RESOURCE,
        retryable: false,
      })
    }
    const snapshot = await waitForValue(async () => {
      const state = await wire.result('turn/read', target)
      if (state.turn.status === 'failed')
        throw new Error(JSON.stringify(state.turn.error))
      return state.turn.status === 'completed' ? state : undefined
    })
    assert.equal(snapshot.turn.acceptedSeq, receipt.acceptedSeq)
    assert(!JSON.stringify(snapshot).includes(contents))
    assert.deepEqual(await wire.result('workspace/read/result', target), {
      ...target,
      text: contents,
      bytes: Buffer.byteLength(contents),
      omittedBytes: 0,
    })
    const { wire: otherWire } = await connect()
    const grantHint = { jsonrpc: '2.0', method: 'workspace/read/grant/changed' }
    const grantHints = (client: typeof wire) =>
      client.frames.filter((frame) => frame.method === grantHint.method)
    assert.deepEqual(
      await wire.result('workspace/read/grant/watch', undefined),
      { status: 'watching' },
    )
    const binding = await wire.result('thread/subscribe', {
      threadId,
      afterSeq: receipt.acceptedSeq,
    })
    assert.equal(binding.profileId, profileBinding.profileId)
    assert.equal(binding.afterSeq, receipt.acceptedSeq)
    const threadEvents = () =>
      wire.frames
        .filter((frame) => frame.method === 'thread/event')
        .map((frame) => ThreadEventNotificationSchema.parse(frame).params)
    const settled = await wire.waitFor(() =>
      threadEvents().find(
        ({ event }) =>
          event.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
      ),
    )
    assert(settled.event.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED)
    assert.equal(settled.event.turnId, target.turnId)
    assert.equal(settled.event.payload.turn.status, 'completed')
    assert.equal(threadEvents()[0]?.afterSeq, receipt.acceptedSeq)
    assert(
      threadEvents().every(
        ({ subscriptionId, event }) =>
          subscriptionId === binding.subscriptionId &&
          event.threadId === threadId &&
          event.profileId === profileBinding.profileId,
      ),
    )
    assert(!JSON.stringify(threadEvents()).includes(contents))
    const revokeParams = { hostEpoch, profileBinding, workspaceId }
    const revokeId = await sendNative(NATIVE_WORKSPACE_REVOKE, revokeParams)
    // 模拟发起页尚未消费原生回执，已监听的签名连接独立收到提示。
    await wire.waitFor(() => grantHints(wire)[0])
    assert.deepEqual(grantHints(wire), [grantHint])
    assert.deepEqual(
      await wire.result('workspace/read/grant/current', undefined),
      { workspaceId: null },
    )
    const revoked = NativeWorkspaceRevokeReceiptSchema.parse(
      await readNative(revokeId),
    )
    assert(revoked.revoked)
    await otherWire.result('health/ping', undefined)
    assert.deepEqual(grantHints(otherWire), [])
    const { error } = await wire.call('workspace/read/result', target)
    assert.deepEqual(error.data, {
      code: HARNESS_ERROR_CODES.STALE_RESOURCE,
      retryable: false,
    })
    assert.deepEqual(
      await otherWire.result('workspace/read/grant/watch', undefined),
      { status: 'watching' },
    )
    const reinstallId = await sendNative(NATIVE_WORKSPACE_GRANT, {
      hostEpoch,
      profileBinding,
      root,
      revision: 2,
      directoryIdentity: directoryIdentity(root),
    })
    await Promise.all([
      wire.waitFor(() => grantHints(wire)[1]),
      otherWire.waitFor(() => grantHints(otherWire)[0]),
    ])
    const replacement = NativeWorkspaceGrantReceiptSchema.parse(
      await readNative(reinstallId),
    )
    assert.notEqual(replacement.workspaceId, workspaceId)
    for (const observer of [wire, otherWire])
      assert.deepEqual(
        await observer.result('workspace/read/grant/current', undefined),
        {
          workspaceId: replacement.workspaceId,
        },
      )
    const stale = NativeWorkspaceRevokeReceiptSchema.parse(
      await request(NATIVE_WORKSPACE_REVOKE, revokeParams),
    )
    assert.equal(stale.revoked, false)
    await Promise.all([
      wire.result('health/ping', undefined),
      otherWire.result('health/ping', undefined),
    ])
    assert.deepEqual(grantHints(wire), [grantHint, grantHint])
    assert.deepEqual(grantHints(otherWire), [grantHint])
    const exact = { threadId, subscriptionId: binding.subscriptionId }
    const wrong = { threadId, subscriptionId: randomUUID() }
    assert.deepEqual(await wire.result('thread/unsubscribe', wrong), {
      ...wrong,
      status: 'not_found',
    })
    assert.deepEqual(await otherWire.result('thread/unsubscribe', exact), {
      ...exact,
      status: 'not_found',
    })
    assert.deepEqual(await wire.result('thread/unsubscribe', exact), {
      ...exact,
      status: 'unsubscribed',
    })
    child.stdin.end()
    assert.equal(await child.exited, 0, await stderr)
    assert.equal((await replies.next()).done, true)
    await wire.closed
    await otherWire.closed
    verifyWorkspaceLedger(path, [receipt.turnId], contents)
    assert.equal(readExpertBinding(path, receipt.turnId), undefined)
    if (expert) {
      if (mode === 'published' || mode === 'invalid-card')
        expert.assertDiscoveredOnce()
      else assert.equal(expert.calls() + expert.nonDiscovery(), 0)
      const diagnostic = (await stderr).trim()
      assert.equal(
        diagnostic,
        mode === 'invalid-config'
          ? 'Native Host 专家启动配置无效，已禁用本次专家发现'
          : mode === 'private' || mode === 'invalid-card'
            ? 'Native Host 专家目录发现失败'
            : '',
      )
      const evidence =
        JSON.stringify(wires.map(({ frames }) => frames)) + diagnostic
      for (const hidden of [
        expert.key,
        expert.cardUrl,
        'private-card-metadata',
        'invalid-config-token',
      ])
        assert(!evidence.includes(hidden))
    }
    using listener = Bun.serve({
      hostname: '127.0.0.1',
      port,
      fetch: () => new Response(),
    })
    assert.equal(listener.port, port)
    const successor = await createSqliteStorage(
      sqliteOptions(path, 'compiled-workspace-successor'),
    )
    await successor.owner.close()
    if (!expert) assert.equal(await stderr, '')
    recordStdioRelease(child.pid, hostEpoch, mode ?? 'workspace')
  } finally {
    // 先关闭原管道，再释放本验收持有的连接和进程。
    child.stdin.end()
    releaseDiscovery?.()
    await Promise.all(wires.map((wire) => wire.close()))
    await child.exited
    await replies.return(undefined)
    clearTimeout(timer)
  }
}

/** 启动参数、私有握手、发票扩展和实际 SQLite owner 各自核对。 */
await withSqliteFile(async (path) => {
  const { profileId, subjectId } = selected.principal
  const { browserEpoch, launchId } = {
    browserEpoch: randomUUID(),
    launchId: randomUUID(),
  }
  const args = [
    '--native-stdio',
    path,
    browserEpoch,
    launchId,
    profileId,
    subjectId,
    '--client-extension-id',
    extensionId,
  ]
  for (const invalid of [
    args.slice(0, 4),
    ['--native-stdio', '\\drive-relative.sqlite', ...args.slice(2)],
    [...args.slice(0, 7), 'invalid-extension'],
  ]) {
    const result = await runProduct(invalid)
    assert.equal(result.exit, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /Invalid Native Host launch/)
    assert.equal(await Bun.file(path).exists(), false)
  }

  const live = await createSqliteStorage(sqliteOptions(path, 'current-owner'))
  try {
    const result = await runProduct(args)
    assert.equal(result.exit, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /持有写入资格/)
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db.query('SELECT host_epoch FROM harness_host_ownership').get(),
      {
        host_epoch: 'current-owner',
      },
    )
  } finally {
    await live.owner.close()
  }

  const params = {
    browserEpoch,
    launchId,
    profileBinding: selected.principal,
    ipcVersion: HOST_IPC_VERSION,
    clientConnection: NATIVE_CLIENT_CONNECTION,
  }
  const rpc = (id: number, method: string, params?: object) => ({
    jsonrpc: '2.0',
    id,
    method,
    params,
  })
  const result = await runProduct(args, [
    rpc(1, HOST_IPC_HANDSHAKE_METHOD, {
      ...params,
      profileBinding: { ...selected.principal, subjectId: 'wrong-subject' },
    }),
    rpc(2, HOST_IPC_HANDSHAKE_METHOD, params),
    rpc(3, NATIVE_CLIENT_CONNECT, {
      extensionId: (extensionId === 'a'.repeat(32) ? 'b' : 'a').repeat(32),
    }),
    rpc(4, 'health/ping'),
  ])
  assert.equal(result.exit, 0, result.stderr)
  assert.equal(result.stderr, '')
  const replies = result.stdout
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.deepEqual(
    replies.map(({ id }) => id),
    [1, 2, 3, 4],
  )
  assert.match(replies[0].error.message, /identity/)
  const handshake = HostIpcHandshakeResultSchema.parse(replies[1].result)
  assert.equal(
    handshake.capabilities.clientConnection,
    NATIVE_CLIENT_CONNECTION,
  )
  assert.equal(handshake.capabilities.browserGateway, undefined)
  assert.match(replies[2].error.message, /connection unavailable/)
  assert.deepEqual(replies[3].result, {
    status: 'ok',
    hostEpoch: handshake.hostEpoch,
  })
  const next = await createSqliteStorage(
    sqliteOptions(path, 'identity-successor'),
  )
  await next.owner.close()
  recordStdioRelease(result.pid, handshake.hostEpoch, 'identity')
})

await withSqliteFile(async (path) => {
  await killSqliteHostAt(
    join(import.meta.dir, '../fixtures/sqlite-native-loop-crash-child.ts'),
    'model-running',
    path,
    'static',
  )
  // 验收进程已等到旧句柄退出，单独移交 writer，以覆盖后续的非终态检查。
  const handoff = await createSqliteStorage({
    ...sqliteOptions(path, 'native-product-crash-test'),
    verifyPreviousHost: async ({ hostEpoch, generation }) =>
      hostEpoch === 'native-crash-old' && generation === 1n,
  })
  await handoff.owner.close()
  const result = await runProduct([
    '--native-stdio',
    path,
    randomUUID(),
    randomUUID(),
    selected.principal.profileId,
    selected.principal.subjectId,
    '--client-extension-id',
    extensionId,
  ])
  assert.equal(result.exit, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /非终态 Turn/)
  using db = new Database(path, { readonly: true })
  assert.deepEqual(db.query('SELECT status FROM harness_turns').get(), {
    status: 'running',
  })
  assert.deepEqual(
    db.query('SELECT host_epoch FROM harness_host_ownership').get(),
    {
      host_epoch: null,
    },
  )
})

const graph = verifyNativeProductGraph(
  await Bun.file(`${host}.meta.json`).json(),
  host,
)
console.log(
  `Native Host graph and startup PASS (${graph.modules} modules, ${graph.cordisModules} Cordis)`,
)
await withSqliteFile(verifyCompiledWorkspace)
if (!probe || expertDirectoryProbe) {
  for (const mode of [
    'published',
    'foreign',
    'private',
    'invalid-card',
    'invalid-config',
  ] as const) {
    await withSqliteFile((path) => verifyCompiledWorkspace(path, mode))
    console.log(
      `Native Host A2A PASS (${mode}): signed directory, isolated workspace and release`,
    )
  }
}
console.log(
  'Native Host signed workspace hints before native reply consumption, receipt replay, preview, SQLite ledger and EOF PASS',
)

/** 正式产物按启动环境协商，配置失败和单纯启动均不执行生成。 */
async function verifyFixedBrowserProduct() {
  let requests = 0
  using provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      requests++
      return new Response(null, { status: 500 })
    },
  })
  const key = randomUUID()
  const env = {
    ...defaultHostEnvironment,
    HARNESS_NATIVE_BROWSER_PRESET: '1',
    HARNESS_NATIVE_BROWSER_BASE_URL: provider.url.href,
    HARNESS_NATIVE_BROWSER_PROMPT_REVISION: DEEPSEEK_V41_FLASH_PROMPT_REVISION,
    HARNESS_NATIVE_BROWSER_API_KEY: key,
  }
  await withSqliteFile(async (path) => {
    const browserEpoch = randomUUID()
    const launchId = randomUUID()
    const { profileId, subjectId } = selected.principal
    const args = [
      '--native-stdio',
      path,
      browserEpoch,
      launchId,
      profileId,
      subjectId,
      '--client-extension-id',
      extensionId,
    ]
    const cwd = dirname(path)
    await writeFile(
      join(cwd, '.env'),
      'HARNESS_NATIVE_BROWSER_PRESET=invalid\n',
    )
    await writeFile(join(cwd, 'bunfig.toml'), 'preload = ["./unexpected.ts"]\n')
    const handshake = {
      jsonrpc: '2.0',
      id: 1,
      method: HOST_IPC_HANDSHAKE_METHOD,
      params: {
        browserEpoch,
        launchId,
        profileBinding: selected.principal,
        ipcVersion: HOST_IPC_VERSION,
        browserGateway: NATIVE_BROWSER_GATEWAY,
        clientConnection: NATIVE_CLIENT_CONNECTION,
        workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY,
      },
    }
    for (const broken of [
      { ...env, HARNESS_NATIVE_BROWSER_PROMPT_REVISION: 'deepseek-flash' },
      { ...env, HARNESS_NATIVE_BROWSER_API_KEY: '' },
    ]) {
      const invalid = await runProduct(args, [], { cwd, env: broken })
      assert.equal(invalid.exit, 1)
      assert.equal(invalid.stdout, '')
      assert.match(invalid.stderr, /^Native Browser Preset/)
      assert(!invalid.stderr.includes(key))
      assert.equal(await Bun.file(path).exists(), false)
    }
    for (const [environment, browserGateway] of [
      [defaultHostEnvironment, undefined],
      [env, NATIVE_BROWSER_GATEWAY],
    ] as const) {
      // 正式 exe 在关闭 Browser 功能时拒绝请求，启用时回执原授予。
      const grantId = randomUUID()
      const expiresAt = Date.now() + 30_000
      const request = {
        jsonrpc: '2.0',
        id: `browser:grant:${grantId}`,
        method: NATIVE_BROWSER_GRANT,
        params: { ...selected.principal, grantId, expiresAt },
      }
      const result = await runProduct(args, [handshake, request], {
        cwd,
        env: environment,
      })
      assert.equal(result.exit, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert(!result.stdout.includes(key))
      const [hello, grantReply] = result.stdout
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
      const reply = HostIpcHandshakeResultSchema.parse(hello.result)
      assert.equal(grantReply.id, request.id)
      if (browserGateway)
        assert.deepEqual(
          NativeBrowserGrantReceiptSchema.parse(grantReply.result),
          {
            hostEpoch: reply.hostEpoch,
            grantId,
            expiresAt,
          },
        )
      else
        assert.equal(
          grantReply.error.code,
          JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        )
      assert.equal(reply.capabilities.browserGateway, browserGateway)
      assert.equal(
        reply.capabilities.clientConnection,
        NATIVE_CLIENT_CONNECTION,
      )
      assert.equal(
        reply.capabilities.workspaceGrant,
        NATIVE_WORKSPACE_GRANT_CAPABILITY,
      )
      const next = await createSqliteStorage(
        sqliteOptions(path, 'browser-config-successor'),
      )
      try {
        using db = new Database(path, { readonly: true })
        assert.deepEqual(
          db.query('SELECT host_epoch FROM harness_host_ownership').get(),
          {
            host_epoch: 'browser-config-successor',
          },
        )
        assert.deepEqual(
          db
            .query('SELECT count(*) AS count FROM harness_model_attempts')
            .get(),
          { count: 0 },
        )
        assert.deepEqual(
          db.query('SELECT count(*) AS count FROM harness_turns').get(),
          { count: 0 },
        )
      } finally {
        await next.owner.close()
      }
      recordStdioRelease(
        result.pid,
        reply.hostEpoch,
        browserGateway ? 'gateway' : 'without-gateway',
      )
    }
  })
  if (chromium !== '--stdio-only' && !probe) {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      seedThreads,
      undefined,
      {
        environment: env,
        grantFromExtension: true,
      },
    )
    await withSqliteFile(async (path) => {
      const delayedHost = join(dirname(path), 'Harness Grant Race Fixture.exe')
      const build = Bun.spawnSync([
        process.execPath,
        'build',
        '--compile',
        '--target=bun-windows-x64',
        '--env=disable',
        '--no-compile-autoload-dotenv',
        '--no-compile-autoload-bunfig',
        join(import.meta.dir, 'native-browser-grant-host.ts'),
        '--outfile',
        delayedHost,
      ])
      assert.equal(build.exitCode, 0, build.stderr.toString())
      await verifyProductChromium(
        chromium,
        delayedHost,
        extensionId,
        seedThreads,
        undefined,
        {
          environment: env,
          grantFromExtension: true,
          delayGrantReceipt: true,
        },
      )
    })
  }
  assert.equal(requests, 0)
  console.log(
    'Native Host fixed Browser Preset handshake, invalid configuration, zero generation and SQLite EOF handoff PASS',
  )
}

await verifyFixedBrowserProduct()
if (chromium !== '--stdio-only' && (!probe || startupProfileProbe)) {
  await withSqliteFile(async (path) => {
    let provider:
      | Awaited<ReturnType<typeof startBrowserPresetProvider>>
      | undefined
    try {
      await verifyStartupProfileChromium({
        executable: chromium,
        host,
        extensionId,
        directory: dirname(path),
        pythonDomainProbe,
        async prepareEnvironment(database) {
          provider = await startBrowserPresetProvider(database)
          return { ...defaultHostEnvironment, ...provider.environment }
        },
      })
      assert(provider)
      assert.equal(provider.received.length, 4)
      assert(provider.received.every(({ committed }) => committed))
    } finally {
      await releasePreset(provider)
    }
  })
}
if (chromium !== '--stdio-only' && (!probe || expertTurnProbe)) {
  const expertTurn = {
    ...expertSendFixture(true, true),
    support: expertSendFixture(),
  }
  await using expert = await startNativeExpertFixture(
    selected.principal,
    'preset',
    undefined,
    expertTurn,
    'reports',
  )
  await using support = await startNativeExpertFixture(
    selected.principal,
    'preset',
    undefined,
    expertTurn.support,
    'support',
  )
  support.update('support')
  // 两个独立的受控 HTTPS 端点，第二个专家只有发送授权。
  const config = JSON.parse(expert.environment.HARNESS_NATIVE_EXPERT_CONFIG)
  const other = JSON.parse(support.environment.HARNESS_NATIVE_EXPERT_CONFIG)
  config.experts.push({
    ...other.experts[0],
    credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_SUPPORT',
  })
  config.taskGrants.push({
    ...other.taskGrants[0],
    credentialRef: 'HARNESS_NATIVE_EXPERT_TASK_TOKEN_SUPPORT',
  })
  const environment = {
    ...defaultHostEnvironment,
    ...expert.environment,
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify(config),
    HARNESS_NATIVE_EXPERT_TOKEN_SUPPORT: support.key,
    HARNESS_NATIVE_EXPERT_TASK_TOKEN_SUPPORT: expertTurn.support.key,
  }
  let provider:
    | Awaited<ReturnType<typeof startBrowserPresetProvider>>
    | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        provider = await startBrowserPresetProvider(path)
        // 使用专用模型配置，不需要 Browser Preset 或 Tab 授予。
        for (const [name, value] of Object.entries(provider.environment)) {
          Object.assign(environment, {
            [name.replace(
              'HARNESS_NATIVE_BROWSER_',
              'HARNESS_NATIVE_EXPERT_MODEL_',
            )]: value,
          })
        }
        return seedThreads(path)
      },
      undefined,
      {
        environment,
        expertTurn: {
          ...expertTurn,
          threadHistory: threadExpertProbe,
          holdUpgrade() {
            expert.update('updated')
            return expert.holdDiscovery()
          },
        },
      },
    )
    assert(provider)
    assert.deepEqual(
      provider.received.map(({ tools }) => tools),
      Array.from({ length: threadExpertProbe ? 2 : 5 }, () => [
        'call_expert_agent',
      ]),
    )
    assert(provider.received.every(({ committed }) => committed))
    assert(expertTurn.readKey && expertTurn.cancelKey)
    for (const value of [
      expertTurn.cancelKey,
      expertTurn.readKey,
      expertTurn.key,
      expertTurn.support.key,
      support.cardUrl,
      support.key,
      expert.key,
      expert.cardUrl,
      'remote-task',
      'private-card-metadata',
    ])
      assert(!JSON.stringify(provider.received).includes(value))
    assert.equal(expert.calls(), threadExpertProbe ? 1 : 2)
    assert.equal(expert.authenticated(), threadExpertProbe ? 1 : 2)
    assert.equal(expert.nonDiscovery(), threadExpertProbe ? 3 : 6)
    assert.equal(support.calls(), threadExpertProbe ? 1 : 2)
    assert.equal(support.authenticated(), threadExpertProbe ? 1 : 2)
    assert.equal(support.nonDiscovery(), 1)
    assert.equal(expertTurn.support.requests.length, 1)
    assert.equal(
      expertTurn.support.reads.length + expertTurn.support.cancels.length,
      0,
    )
    assert.equal(expertTurn.cancels.length, 1)
    assert.equal(expertTurn.reads.length, threadExpertProbe ? 1 : 3)
    assert.equal(expertTurn.requests.length, threadExpertProbe ? 1 : 2)
  } finally {
    await releasePreset(provider)
  }
}
for (const scenario of [
  'client-plugins',
  'expert-presentation',
  'registered-presentation',
] as const) {
  const dynamic = scenario === 'client-plugins'
  const registerFirst = scenario === 'registered-presentation'
  if (
    chromium === '--stdio-only' ||
    (probe &&
      probe !== (dynamic ? '--client-plugins' : '--expert-presentation'))
  )
    continue
  const send = expertSendFixture()
  const answer = expertSendFixture()
  await using expert = await startNativeExpertFixture(
    selected.principal,
    dynamic || registerFirst ? 'candidate' : 'preset',
    undefined,
    dynamic ? undefined : send,
    'reports',
  )
  await using support = await startNativeExpertFixture(
    selected.principal,
    'preset',
    undefined,
    dynamic ? undefined : answer,
    'support',
  )
  support.update('support')
  const config = JSON.parse(expert.environment.HARNESS_NATIVE_EXPERT_CONFIG)
  const other = JSON.parse(support.environment.HARNESS_NATIVE_EXPERT_CONFIG)
  config.experts = [
    ...(config.experts ?? []),
    {
      ...other.experts[0],
      credentialRef: 'HARNESS_NATIVE_EXPERT_TOKEN_SUPPORT',
    },
  ]
  if (!dynamic)
    config.taskGrants.push({
      ...other.taskGrants[0],
      credentialRef: 'HARNESS_NATIVE_EXPERT_TASK_TOKEN_SUPPORT',
    })
  const environment = {
    ...defaultHostEnvironment,
    ...expert.environment,
    HARNESS_NATIVE_EXPERT_CONFIG: JSON.stringify(config),
    HARNESS_NATIVE_EXPERT_TOKEN_SUPPORT: support.key,
    ...(!dynamic && { HARNESS_NATIVE_EXPERT_TASK_TOKEN_SUPPORT: answer.key }),
  }
  let provider:
    | Awaited<ReturnType<typeof startBrowserPresetProvider>>
    | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const base = await seedThreads(path)
        const plugins = await seedNativePlugins(path, selected.principal, {
          client: { enabled: true, manage: true, bind: true },
        })
        Object.assign(environment, plugins.environment)
        if (!dynamic) {
          provider = await startBrowserPresetProvider(path)
          for (const [name, value] of Object.entries(provider.environment))
            Object.assign(environment, {
              [name.replace(
                'HARNESS_NATIVE_BROWSER_',
                'HARNESS_NATIVE_EXPERT_MODEL_',
              )]: value,
            })
        }
        return {
          ...base,
          pluginScenario: scenario,
          surface: dynamic
            ? signedClientPlugins(plugins.revoke)
            : (left, right, path) =>
                signedExpertPresentation(left, right, path, registerFirst),
        }
      },
      undefined,
      { environment },
    )
    for (const peer of [expert, support]) {
      assert(peer.calls() > 0)
      assert.equal(peer.calls(), peer.authenticated())
      assert.equal(peer.nonDiscovery(), dynamic ? 0 : 1)
    }
    for (const task of [send, answer]) {
      assert.equal(task.requests.length, dynamic ? 0 : 1)
      assert.equal(task.reads.length + task.cancels.length, 0)
    }
    if (!dynamic) {
      assert(provider)
      assert.deepEqual(
        provider.received.map(({ tools }) => tools),
        [['call_expert_agent'], ['call_expert_agent']],
      )
      assert(provider.received.every(({ committed }) => committed))
    }
  } finally {
    if (provider) {
      await releasePreset(provider)
    }
  }
}
if (chromium !== '--stdio-only' && (!probe || browserSidebarProbe)) {
  for (const browserProbe of [
    { submitBrowserTurn: true },
    { submitBrowserTurn: 'turn-state' },
    { submitBrowserTurn: 'turn-interrupt' },
    { submitBrowserTurn: 'turn-interrupt-lost' },
    ...threadApprovalScenarios.map(({ submitBrowserTurn }) => ({
      submitBrowserTurn,
    })),
    { browserTurnCard: 'receipt' },
    { browserTurnCard: 'drop-receipt' },
    { browserTurnCard: 'dismiss-receipt' },
    { browserTurnCard: 'approve' },
    { browserTurnCard: 'drop-approval-receipt' },
    { browserTurnCard: 'reject' },
    { browserTurnCard: 'drop-rejection-receipt' },
    { browserTurnCard: 'snapshot-limit' },
    { browserTurnCard: 'approval-without-decision' },
    { browserTurnCard: 'approve', sidebarAction: 'approval' },
    { browserTurnCard: 'reject', sidebarAction: 'approval' },
    { browserTurnCard: 'drop-approval-receipt', sidebarAction: 'approval' },
    { browserTurnCard: 'drop-rejection-receipt', sidebarAction: 'approval' },
    { browserTurnCard: 'approval-without-decision', sidebarAction: 'approval' },
    { browserTurnCard: 'receipt', sidebarAction: 'submit' },
    { browserTurnCard: 'drop-request', sidebarAction: 'submit' },
    { browserTurnCard: 'drop-receipt', sidebarAction: 'submit' },
    { browserTurnCard: 'dismiss-receipt', sidebarAction: 'submit' },
    { browserTurnCard: 'approve', sidebarAction: 'submit' },
    { browserTurnCard: 'reject', sidebarAction: 'submit' },
    { browserTurnCard: 'receipt', sidebarAction: 'cancel' },
    { browserTurnCard: 'drop-request', sidebarAction: 'cancel' },
    { browserTurnCard: 'drop-receipt', sidebarAction: 'cancel' },
  ] as const) {
    if (
      historyWatchProbe
        ? !('submitBrowserTurn' in browserProbe) ||
          !matchesThreadProbe(browserProbe.submitBrowserTurn)
        : browserSidebarProbe && !('browserTurnCard' in browserProbe)
    )
      continue
    const action = 'sidebarAction' in browserProbe && browserProbe.sidebarAction
    const mode =
      'browserTurnCard' in browserProbe && browserProbe.browserTurnCard
    const verifyExpert =
      (action === 'submit' && (mode === 'approve' || mode === 'reject')) ||
      (action === 'cancel' && mode === 'receipt')
    if (expertDirectoryProbe) {
      if (!verifyExpert) continue
    } else if (
      browserSidebarProbe &&
      (browserSubmitProbe !== (action === 'submit') ||
        browserCancelProbe !== (action === 'cancel'))
    )
      continue
    // 专项与默认全量覆盖目录共存，原提交与取消探针保留未配置专家的路径。
    await using successor =
      verifyExpert && (!probe || expertDirectoryProbe) && mode === 'approve'
        ? await startNativeExpertFixture(selected.principal)
        : undefined
    successor?.update('successor')
    await using expert =
      verifyExpert && (!probe || expertDirectoryProbe)
        ? await startNativeExpertFixture(
            selected.principal,
            mode === 'approve' ? 'both' : 'preset',
            successor,
          )
        : undefined
    const environment = { ...defaultHostEnvironment, ...expert?.environment }
    const releaseDiscovery = expert?.holdDiscovery()
    const exerciseRefresh = !!expert && mode === 'approve'
    const proposal =
      'submitBrowserTurn' in browserProbe ||
      (action === 'submit' && browserProbe.browserTurnCard === 'reject')
        ? Promise.withResolvers<void>()
        : undefined
    let provider:
      | Awaited<ReturnType<typeof startBrowserPresetProvider>>
      | undefined
    try {
      await verifyProductChromium(
        chromium,
        host,
        extensionId,
        async (path) => {
          // 每个入口使用独立 Profile、Provider 和 SQLite。
          provider = await startBrowserPresetProvider(path, proposal?.promise)
          Object.assign(environment, provider.environment)
          return seedThreads(path)
        },
        undefined,
        {
          environment,
          grantFromExtension: true,
          ...browserProbe,
          discoveryProbe: releaseDiscovery && {
            releaseStartup: releaseDiscovery,
            ...(exerciseRefresh && expert && { catalog: expert }),
          },
          releaseProposal: proposal?.resolve,
        },
      )
      assert(provider)
      const approvalScenario = threadApprovalScenario(
        'submitBrowserTurn' in browserProbe
          ? browserProbe.submitBrowserTurn
          : undefined,
      )
      const expectedRequests = approvalScenario
        ? approvalScenario.requests
        : action === 'cancel'
          ? 1
          : mode === 'drop-request'
            ? 0
            : (mode === 'drop-receipt' &&
                  'sidebarAction' in browserProbe &&
                  browserProbe.sidebarAction === 'submit') ||
                mode === 'approve' ||
                mode === 'drop-approval-receipt' ||
                mode === 'snapshot-limit'
              ? 4
              : mode === 'reject' || mode === 'drop-rejection-receipt'
                ? 2
                : 1
      assert.equal(provider.received.length, expectedRequests)
      assert(provider.received.every(({ committed }) => committed))
      if (expert) {
        const expectedCards = exerciseRefresh ? 13 : 1
        successor?.assertDiscoveredOnce()
        assert.equal(expert.calls(), expectedCards)
        assert.equal(expert.authenticated(), expectedCards)
        assert.equal(expert.nonDiscovery(), 0)
        assert.deepEqual(
          provider.received.map(({ tools }) => tools),
          mode === 'approve'
            ? [
                ['delegate_agent'],
                ['snapshot'],
                ['snapshot'],
                ['delegate_agent'],
              ]
            : Array.from({ length: expectedRequests }, () => [
                'delegate_agent',
              ]),
        )
        for (const hidden of [
          expert.key,
          expert.cardUrl,
          expertId,
          'Expert first',
          'Expert second',
          'registered-expert',
          'Read reports',
          'private-card-metadata',
        ])
          assert(!JSON.stringify(provider.received).includes(hidden))
        console.log(
          `Signed expert isolation PASS (${action} ${mode}): original model tools and zero expert dispatch`,
        )
      }
    } finally {
      releaseDiscovery?.()
      proposal?.resolve()
      await releasePreset(provider)
    }
  }
}
if (chromium !== '--stdio-only' && (!probe || agentExecutionProbe)) {
  await verifyProductChromium(
    chromium,
    host,
    extensionId,
    async (path) => {
      const threads = await seedThreads(path)
      const history = await seedAgentExecutions(path, 'cordis')
      history.check()
      return {
        ...threads,
        agentThreadId: history.threadId,
        surface: verifySignedAgentExecution(history),
      }
    },
    undefined,
    { environment: defaultHostEnvironment },
  )
}
for (const guard of [false, true]) {
  if (chromium === '--stdio-only' || (probe && probe !== '--browser-plugin'))
    continue
  const environment = { ...defaultHostEnvironment }
  let provider:
    | Awaited<ReturnType<typeof startBrowserPresetProvider>>
    | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        const policy = await seedNativePlugins(path, selected.principal, {
          outline: {
            enabled: true,
            discover: true,
            execute: true,
            readResult: true,
            manage: true,
          },
        })
        provider = await startBrowserPresetProvider(path)
        Object.assign(environment, provider.environment, policy.environment)
        return {
          ...threads,
          outline: guard ? ('guard' as const) : policy.revoke,
        }
      },
      undefined,
      { environment, grantFromExtension: true },
    )
    assert(provider)
    assert.deepEqual(
      provider.received.map((v) => v.tools),
      guard
        ? Array.from({ length: 4 }, () => ['delegate_agent'])
        : [
            ['delegate_agent'],
            ['page_outline'],
            ['page_outline'],
            ['delegate_agent'],
          ],
    )
    assert(provider.received.every((v) => v.committed))
  } finally {
    if (provider) {
      await releasePreset(provider)
    }
  }
}
if (chromium !== '--stdio-only' && (!probe || probe === '--plugins')) {
  const environment = { ...defaultHostEnvironment }
  await verifyProductChromium(
    chromium,
    host,
    extensionId,
    async (path) => {
      const threads = await seedThreads(path)
      const skills = await seedNativeSkills(path, selected.principal)
      Object.assign(environment, skills.environment, {
        HARNESS_NATIVE_PLUGINS_CONFIG: `${path}.absent-plugin-manifest.json`,
      })
      return {
        ...threads,
        pluginScenario: 'plugins-denied' as const,
        surface: signedPluginDenied,
      }
    },
    undefined,
    { environment },
  )
}
for (const lifecycle of [false, true]) {
  if (
    chromium === '--stdio-only' ||
    (probe && probe !== (lifecycle ? '--plugin-lifecycle' : '--plugins'))
  )
    continue
  const environment = { ...defaultHostEnvironment }
  let provider:
    | Awaited<ReturnType<typeof startBrowserPresetProvider>>
    | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        const plugins = await seedNativePlugins(path, selected.principal, {
          outline: lifecycle
            ? { manage: true, discover: true }
            : { enabled: true },
        })
        Object.assign(environment, plugins.environment)
        if (lifecycle) {
          provider = await startBrowserPresetProvider(path)
          Object.assign(environment, provider.environment)
        }
        return {
          ...threads,
          pluginScenario: lifecycle
            ? ('plugin-lifecycle' as const)
            : ('plugins' as const),
          surface: (lifecycle ? signedPluginLifecycle : signedPlugins)(
            plugins.revoke,
          ),
        }
      },
      undefined,
      { environment },
    )
  } finally {
    if (provider) {
      await releasePreset(provider)
      assert.equal(provider.received.length, 0)
    }
  }
}
for (const combined of [false, true]) {
  if (
    chromium === '--stdio-only' ||
    (probe && !(combined ? serviceProbe : mcpProbe))
  )
    continue
  const environment = { ...defaultHostEnvironment }
  let fixture: NativeMcpFixture | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        const mcp = await seedNativeMcp(path, selected.principal)
        fixture = mcp
        Object.assign(environment, mcp.environment)
        if (!combined) return { ...threads, surface: verifySignedMcp(mcp) }
        const skills = await seedNativeSkills(path, selected.principal)
        Object.assign(environment, skills.environment)
        return { ...threads, surface: verifySignedServices(mcp, skills.revoke) }
      },
      undefined,
      { environment },
    )
  } finally {
    if (fixture) {
      await fixture.remote.stop()
      await verifyLoopbackRelease(fixture.remote.endpoint)
      console.log('Released signed MCP test listener')
    }
  }
}
for (const kind of ['diagnostics', 'artifact-download'] as const) {
  if (chromium === '--stdio-only' || (probe && probe !== `--${kind}`)) continue
  const environment = { ...defaultHostEnvironment }
  let provider: Awaited<ReturnType<typeof startChatProvider>> | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        provider = await startChatProvider(path, selected.principal)
        const auth = await seedDiagnostics(path, selected.principal)
        Object.assign(environment, provider.environment, auth.environment)
        return {
          ...threads,
          inspection: kind,
          surface: signedDiagnostics(kind, auth.revoke),
        }
      },
      undefined,
      { environment },
    )
    assert(provider)
    assert.equal(provider.rejected, 0)
    assert.equal(provider.received.length, 1)
    assert(provider.received.every((call) => !call.tools?.length))
  } finally {
    if (provider) {
      await provider.stop()
      await verifyLoopbackRelease(provider.config.model.provider.baseURL)
      console.log('Released signed inspection test listener', kind)
    }
  }
}

if (chromium !== '--stdio-only' && (!probe || jobsProbe)) {
  const environment = { ...defaultHostEnvironment }
  let fixture: Awaited<ReturnType<typeof seedNativeJobs>> | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        fixture = await seedNativeJobs(path, selected.principal)
        const inspection = await seedDiagnostics(path, selected.principal)
        Object.assign(environment, fixture.environment, inspection.environment)
        return { ...threads, surface: signedJobs(fixture) }
      },
      undefined,
      { environment },
    )
  } finally {
    if (fixture) {
      await fixture.model.stop()
      await verifyLoopbackRelease(fixture.model.config.model.provider.baseURL)
      console.log('Released signed Jobs test listener')
    }
  }
}
if (chromium !== '--stdio-only' && (!probe || workflowProbe)) {
  const environment = { ...defaultHostEnvironment }
  let fixture: Awaited<ReturnType<typeof seedNativeWorkflow>> | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        fixture = await seedNativeWorkflow(path, selected.principal)
        const inspection = await seedDiagnostics(path, selected.principal)
        Object.assign(environment, fixture.environment, inspection.environment)
        return { ...threads, workflow: true, surface: signedWorkflow(fixture) }
      },
      undefined,
      { environment },
    )
  } finally {
    if (fixture) {
      await fixture.model.stop()
      await verifyLoopbackRelease(fixture.model.config.model.provider.baseURL)
      console.log('Released signed Workflow test listener')
    }
  }
}
if (chromium !== '--stdio-only' && (!probe || skillsProbe)) {
  const environment = { ...defaultHostEnvironment }
  await verifyProductChromium(
    chromium,
    host,
    extensionId,
    async (path) => {
      const threads = await seedThreads(path)
      const fixture = await seedNativeSkills(path, selected.principal)
      Object.assign(environment, fixture.environment)
      return { ...threads, surface: 'skills' as const }
    },
    undefined,
    { environment },
  )
}
if (chromium !== '--stdio-only' && (!probe || presetProbe)) {
  const environment = { ...defaultHostEnvironment }
  const providers: Awaited<ReturnType<typeof startChatProvider>>[] = []
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        for (const alternate of [false, true]) {
          const service = await startChatProvider(
            path,
            selected.principal,
            alternate,
          )
          providers.push(service)
          Object.assign(environment, service.environment)
        }
        return { ...threads, surface: 'presets' as const }
      },
      undefined,
      { environment },
    )
    assert.equal(providers.length, 2)
    for (const item of providers) {
      assert.equal(item.rejected, 0)
      assert.equal(item.received.length, 1)
      assert(!item.received[0]?.tools?.length)
    }
    assert.deepEqual(
      providers[1]?.received[0]?.messages
        .filter((m) => m.role === 'user')
        .map((m) => m.content),
      ['使用主路由', '只在本轮切换路由'],
    )
  } finally {
    await Promise.all(providers.map((service) => service.stop()))
    for (const service of providers)
      await verifyLoopbackRelease(service.config.model.provider.baseURL)
    console.log('Released signed preset test listeners', providers.length)
  }
}
if (chromium !== '--stdio-only' && (!probe || threadChatProbe)) {
  const environment = { ...defaultHostEnvironment }
  let provider: Awaited<ReturnType<typeof startChatProvider>> | undefined
  try {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => {
        const threads = await seedThreads(path)
        provider = await startChatProvider(path, selected.principal)
        Object.assign(environment, provider.environment)
        return { ...threads, surface: 'chat' as const }
      },
      undefined,
      { environment },
    )
    assert(provider)
    assert.equal(provider.rejected, 0)
    assert.equal(provider.received.length, 3)
    assert(provider.received.every((call) => !call.tools?.length))
    assert.deepEqual(
      provider.received[2]?.messages
        .filter((m) => m.role === 'user')
        .map((m) => m.content),
      ['  !echo @active\n原生第一条 🔔  ', '第二页继续', '明确重新输入后发送'],
    )
  } finally {
    if (provider) {
      await provider.stop()
      await verifyLoopbackRelease(provider.config.model.provider.baseURL)
      console.log('Released signed native chat test listener')
    }
  }
}
if (chromium !== '--stdio-only' && (!probe || threadListProbe)) {
  for (const mode of probe
    ? [directoryWatchProbe ? 'watch' : threadHistoryProbe ? 'history' : 'list']
    : ['list', 'history', 'watch']) {
    await verifyProductChromium(
      chromium,
      host,
      extensionId,
      async (path) => ({
        ...(await seedThreads(path, true, mode === 'history')),
        directoryWatch: mode === 'watch',
      }),
      undefined,
      { environment: defaultHostEnvironment },
    )
  }
}
// 无界面模式只在临时目录编译使用真实装配的测试入口。
if (modes) {
  await withSqliteFile(async (path) => {
    const fixtureHost = join(dirname(path), 'Harness Workspace Fixture.exe')
    const build = Bun.spawnSync([
      process.execPath,
      'build',
      '--compile',
      '--target=bun-windows-x64',
      '--env=disable',
      join(import.meta.dir, 'native-workspace-host.ts'),
      '--outfile',
      fixtureHost,
    ])
    assert.equal(build.exitCode, 0, build.stderr.toString())
    for (const mode of modes)
      await verifyProductChromium(
        chromium,
        fixtureHost,
        extensionId,
        seedThreads,
        mode,
      )
  })
} else if (
  chromium !== '--stdio-only' &&
  !startupProfileProbe &&
  !threadListProbe &&
  !threadChatProbe &&
  !agentExecutionProbe &&
  !pluginProbe &&
  !mcpProbe &&
  !serviceProbe &&
  !jobsProbe &&
  !inspectionProbe &&
  !workflowProbe &&
  !skillsProbe &&
  !presetProbe &&
  !expertTurnProbe &&
  !browserSidebarProbe
) {
  await verifyProductChromium(
    chromium,
    host,
    extensionId,
    seedThreads,
    probe === '--workspace-sidebar-picker'
      ? 'sidebar-picker'
      : probe === '--workspace'
        ? 'picker'
        : undefined,
    { environment: defaultHostEnvironment },
  )
}
