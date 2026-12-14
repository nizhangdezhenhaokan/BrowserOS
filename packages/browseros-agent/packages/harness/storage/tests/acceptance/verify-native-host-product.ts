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
import { directoryIdentity } from '../fixtures/native-workspace-identity'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import { waitForValue } from '../fixtures/tool-task'
import { connectWire } from '../fixtures/wire-client'
import {
  verifyProductChromium,
  verifyStartupProfileChromium,
  verifyWorkspaceLedger,
} from './verify-chromium-native-ipc'
import { verifyNativeProductGraph } from './verify-host-graph'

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
const pythonDomainProbe = probe === '--python-domain'
const temporaryCredentialsProbe = probe === '--temporary-credentials'
const collectionServiceProbe = probe === '--collection-service'
const startupProfileProbe =
  probe === '--startup-profile' ||
  pythonDomainProbe ||
  temporaryCredentialsProbe ||
  collectionServiceProbe
assert(
  probe === undefined ||
    startupProfileProbe ||
    probe === '--workspace' ||
    modes,
)
assert(chromium !== '--stdio-only' || probe === undefined)
const host = resolve(artifact)
// 验收用隔离环境，调用方的真实配置不进入测试子进程。
const defaultHostEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !name.toUpperCase().startsWith('HARNESS_NATIVE_BROWSER_'),
  ),
)
const selected = caller('native-product-seed')
const foreign = {
  ...selected,
  principal: { profileId: 'foreign-profile', subjectId: 'foreign-subject' },
}

/** 由真实 Core 先写入两个 Profile，用同一个 SQLite 库验证读取范围。 */
async function seedThreads(path: string) {
  await mkdir(dirname(path), { recursive: true })
  const { hostEpoch } = selected
  const { owner, persistence } = await createSqliteStorage({
    ...sqliteOptions(path, hostEpoch),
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
    return {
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
    return { exit, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}

/** 编译 exe 通过私有启动、授予及取票，正式应用 Client 验证读取和原凭据。 */
async function verifyCompiledWorkspace(path: string) {
  const threads = await seedThreads(path)
  const root = join(dirname(path), 'workspace')
  const filename = 'stage12.txt'
  const contents = randomUUID()
  await mkdir(root)
  await writeFile(join(root, filename), contents)
  const profileBinding = selected.principal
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
      env: defaultHostEnvironment,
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
  } finally {
    // 先关闭原管道，再释放本验收持有的连接和进程。
    child.stdin.end()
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
        temporaryCredentialsProbe,
        collectionServiceProbe,
        async prepareEnvironment(database) {
          provider = await startBrowserPresetProvider(database)
          return { ...defaultHostEnvironment, ...provider.environment }
        },
      })
      assert(provider)
      assert.equal(provider.received.length, 4)
      assert(provider.received.every(({ committed }) => committed))
    } finally {
      provider?.server.stop(true)
    }
  })
}
if (chromium !== '--stdio-only' && !probe) {
  for (const browserProbe of [
    { submitBrowserTurn: true },
    { browserTurnCard: 'receipt' },
    { browserTurnCard: 'drop-receipt' },
    { browserTurnCard: 'approve' },
    { browserTurnCard: 'drop-approval-receipt' },
    { browserTurnCard: 'reject' },
    { browserTurnCard: 'drop-rejection-receipt' },
    { browserTurnCard: 'snapshot-limit' },
    { browserTurnCard: 'approval-without-decision' },
  ] as const) {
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
          // 每个入口使用独立 Profile、Provider 和 SQLite。
          provider = await startBrowserPresetProvider(path)
          Object.assign(environment, provider.environment)
          return seedThreads(path)
        },
        undefined,
        { environment, grantFromExtension: true, ...browserProbe },
      )
      assert(provider)
      const mode =
        'browserTurnCard' in browserProbe && browserProbe.browserTurnCard
      const expectedRequests =
        mode === 'approve' ||
        mode === 'drop-approval-receipt' ||
        mode === 'snapshot-limit'
          ? 4
          : mode === 'reject' || mode === 'drop-rejection-receipt'
            ? 2
            : 1
      assert.equal(provider.received.length, expectedRequests)
      assert(provider.received.every(({ committed }) => committed))
    } finally {
      provider?.server.stop(true)
    }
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
} else if (chromium !== '--stdio-only' && !startupProfileProbe) {
  await verifyProductChromium(
    chromium,
    host,
    extensionId,
    seedThreads,
    probe === '--workspace' ? 'picker' : undefined,
    { environment: defaultHostEnvironment },
  )
}
