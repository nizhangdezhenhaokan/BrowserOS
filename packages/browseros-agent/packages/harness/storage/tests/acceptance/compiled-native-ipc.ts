import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  HEALTH_PING_METHOD,
  HealthPingSuccessResponseSchema,
} from '@browseros/harness-protocol/app/health'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_MAX_FRAME_BYTES,
  HOST_IPC_VERSION,
  HostIpcHandshakeResultSchema,
} from '@browseros/harness-protocol/native/host-ipc'
import { JsonlFramer } from '@browseros/harness-protocol/rpc/jsonl-framing'
import { JsonRpcSuccessResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import type { NativeBrowserTurn } from '../../../../../apps/server/src/harness/native-browser-turn'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import type { NativeLaunchConfig } from '../../../../../apps/server/src/harness/native-launch-config'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import type {
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { requireSuccess, sqliteOptions } from '../fixtures/core-sqlite-harness'
import {
  browserPresetTurnInput,
  startBrowserPresetProvider,
} from '../fixtures/deepseek-sse'
import {
  delegateFixture,
  driveNativeBrowserDelegation,
  settleNativeBrowserDelegation,
} from '../fixtures/delegate-agent-setup'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

function nativeReady() {
  // 真实 Chromium 探针可在握手前填满 stderr，验证独立排空。
  if (process.env.HARNESS_C6_NATIVE_STDERR_STRESS === '1')
    process.stderr.write(`${'x'.repeat(128 * 1024)}\n`)
  process.stderr.write('Harness Native Host ready\n')
}

/** 编译探针由原生授予唤醒，产品工厂与真实 HTTP/SSE 适配器不走验收 Driver。 */
async function runProductBrowserProbe(
  launch: NativeLaunchConfig,
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
) {
  const provider = await startBrowserPresetProvider(launch.database)
  using _providerServer = provider.server
  let probe: Promise<void> | undefined
  let browserTurn: NativeBrowserTurn | undefined
  const product = createNativeProductOptions(launch, {
    ...provider.config,
    onGrant(grant, services) {
      probe ??= (async () => {
        const who = {
          type: 'internal',
          hostEpoch: product.bootstrap.hostEpoch,
          principal: launch.identity.profileBinding,
        } as const
        assert(browserTurn, '编译探针缺少可信 Browser Turn 入口')
        const { thread } = requireSuccess(await browserTurn.createThread())
        const request = {
          ...browserPresetTurnInput,
          threadId: thread.threadId,
          grantId: grant.grantId,
        }
        const receipt = requireSuccess(await browserTurn.start(request))
        assert.deepEqual(
          requireSuccess(await browserTurn.start(request)),
          receipt,
        )
        const target = { threadId: receipt.threadId, turnId: receipt.turnId }
        await settleNativeBrowserDelegation(
          services,
          target,
          who,
          AbortSignal.timeout(12_000),
        )
        const { turn } = requireSuccess(
          await services.facade.readTurn(who, target),
        )
        assert.equal(turn.status, 'completed', JSON.stringify(turn))
        assert.deepEqual(
          provider.received.map(({ tools }) => tools),
          [['delegate_agent'], ['snapshot'], ['snapshot'], ['delegate_agent']],
        )
        assert(
          provider.received.every(
            ({ committed, model }) =>
              committed && model === provider.config.model.modelId,
          ),
        )
        await writeFile(
          `${launch.database}.done`,
          JSON.stringify(target),
          'utf8',
        )
      })()
      void probe.catch(() => {})
    },
  })
  await runNativeHost({
    ...product,
    identity: launch.identity,
    createHost,
    onReady: nativeReady,
    onBrowserTurnReady: (task) => {
      browserTurn = task
    },
  })
  assert(probe, '编译产品探针缺少原生 Tab 授予')
  await probe
}

/** 以本次 Host epoch 启动既有编译验收装配。 */
export async function runCompiledNativeIpc(
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
) {
  const args = process.argv.slice(3)
  const [
    path,
    browserEpoch,
    launchId,
    profileId,
    subjectId,
    flag,
    launchExtensionId,
  ] = args
  assert(
    path &&
      browserEpoch &&
      launchId &&
      (args.length === 3 ||
        (profileId &&
          subjectId &&
          (args.length === 5 ||
            (args.length === 7 &&
              flag === '--client-extension-id' &&
              launchExtensionId &&
              /^[a-p]{32}$/.test(launchExtensionId))))),
    'Native Host requires launch identity and DB',
  )
  const hostEpoch = crypto.randomUUID()
  const browserProbe = process.env.HARNESS_C6_NATIVE_BROWSER_PROBE
  if (browserProbe === 'product-snapshot') {
    assert(profileId && subjectId)
    return runProductBrowserProbe(
      {
        database: path,
        identity: {
          browserEpoch,
          launchId,
          profileBinding: { profileId, subjectId },
        },
        extensionId: launchExtensionId ?? 'a'.repeat(32),
      },
      createHost,
    )
  }
  const useClient = browserProbe === 'client-snapshot'
  // 编译夹具同时支持上一片的 Chromium 和携带扩展身份的新 launcher。
  const extensionId =
    browserProbe === 'extension-client'
      ? (launchExtensionId ?? process.env.HARNESS_C6_NATIVE_EXTENSION_ID)
      : undefined
  const credential = process.env.HARNESS_C6_NATIVE_CLIENT_CREDENTIAL
  const browser =
    browserProbe && delegateFixture(path, 'approval', hostEpoch, {})
  const { options } = loopFixture(
    path,
    modelFixture(),
    false,
    undefined,
    hostEpoch,
  )
  try {
    let probe: Promise<void> | undefined
    let clientEndpoint: URL | undefined
    if (useClient) assert(credential && profileId && subjectId)
    if (browserProbe === 'extension-client')
      assert(extensionId && profileId && subjectId)
    const host = runNativeHost({
      bootstrap: browser ? browser.bootstrap : options,
      createHost,
      // Profile 来自 Chromium 启动参数，验收业务装配继续使用原独立主体。
      identity: {
        browserEpoch,
        launchId,
        ...(profileId !== undefined &&
          subjectId !== undefined && {
            profileBinding: { profileId, subjectId },
          }),
      },
      onReady: nativeReady,
      ...((useClient || extensionId) && {
        clientControl: {
          port: 0,
          serverInfo: { name: 'native-client-test', version: '1' },
          allowedOrigins: extensionId
            ? [`chrome-extension://${extensionId}`]
            : ['http://127.0.0.1:8080'],
          ...(extensionId && { extensionId }),
          authenticate(request) {
            return credential &&
              profileId &&
              subjectId &&
              request.headers.get('authorization') === credential
              ? { profileId, subjectId }
              : null
          },
          maxConnections: 2,
          maxPendingRequests: 4,
          maxMessageBytes: 8192,
          maxBufferedBytes: 65536,
          maxSubscriptionsPerConnection: 1,
          onListening(url) {
            clientEndpoint = url
          },
        },
      }),
      ...(browser
        ? {
            browserGateway: {
              scopes: browser.fixture.scopes,
              onGrant(_grant, services) {
                if (extensionId) return
                probe ??= (async () => {
                  if (useClient) {
                    // 接到原生授予才告知验收父进程，由正式 Client 提交和审批。
                    assert(clientEndpoint)
                    await writeFile(
                      `${path}.client.tmp`,
                      JSON.stringify({
                        url: clientEndpoint.href,
                        turnInput: browser.turnInput,
                      }),
                      'utf8',
                    )
                    await rename(`${path}.client.tmp`, `${path}.client`)
                    return
                  }
                  const signal = AbortSignal.timeout(16_000)
                  if (browserProbe === 'navigate') {
                    while (!(await Bun.file(`${path}.start`).exists())) {
                      signal.throwIfAborted()
                      await Bun.sleep(20)
                    }
                  }
                  const target = await driveNativeBrowserDelegation(
                    services,
                    browser,
                    signal,
                  )
                  await writeFile(
                    `${path}.done`,
                    JSON.stringify(target),
                    'utf8',
                  )
                })()
                // 断线后由 Host drain 完成原调用，独立 SQLite 进程核对结算。
                void probe.catch(() => {})
              },
            },
          }
        : {}),
    })
    await host
    if (browserProbe !== 'disconnect') await probe
  } catch (error) {
    console.error(error)
    // 生命周期已完成收尾。退出释放超期的 Windows fd 写入。
    process.exit(1)
  }
}

/** 用独立 TS 父进程核对双管道方向、原进程退出与 SQLite 接管。 */
export async function verifyCompiledNativeIpc(
  executable: string,
  directory: string,
) {
  const path = join(directory, 'native-ipc.sqlite')
  const browserEpoch = crypto.randomUUID()
  const launchId = crypto.randomUUID()
  const child = Bun.spawn(
    [executable, '--native-stdio', path, browserEpoch, launchId],
    {
      cwd: directory,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    },
  )
  const stderr = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  const framer = new JsonlFramer(HOST_IPC_MAX_FRAME_BYTES)
  const nextChunk = async function* () {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      yield* framer.push(chunk.value)
    }
    framer.finish()
  }
  const lines = nextChunk()
  const timeout = setTimeout(() => child.kill(), 20_000)
  async function rpc(id: string, method: string, params?: object) {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
    )
    await child.stdin.flush()
    const line = await lines.next()
    assert(!line.done, 'Native Host closed before its reply')
    const response = JsonRpcSuccessResponseSchema.parse(JSON.parse(line.value))
    assert.equal(response.id, id)
    return response
  }
  function readOwner() {
    using db = new Database(path, { readonly: true })
    return db.query('SELECT host_epoch FROM harness_host_ownership').get()
  }
  try {
    const { result } = await rpc('browser:1', HOST_IPC_HANDSHAKE_METHOD, {
      ipcVersion: HOST_IPC_VERSION,
      browserEpoch,
      launchId,
    })
    const handshake = HostIpcHandshakeResultSchema.parse(result)
    assert.equal(handshake.browserEpoch, browserEpoch)
    assert.equal(handshake.launchId, launchId)
    const ping = HealthPingSuccessResponseSchema.parse(
      await rpc('browser:2', HEALTH_PING_METHOD),
    )
    assert.equal(ping.result.hostEpoch, handshake.hostEpoch)
    assert.deepEqual(readOwner(), { host_epoch: handshake.hostEpoch })
    await child.stdin.end()
    assert.equal(
      (await lines.next()).done,
      true,
      'Unexpected stdout after health/ping',
    )
    assert.equal(await child.exited, 0, await stderr)
    assert.match(await stderr, /^Harness Native Host ready\r?\n$/)
    assert.deepEqual(readOwner(), { host_epoch: null })
    const successor = await createSqliteStorage(
      sqliteOptions(path, 'native-ipc-successor'),
    )
    try {
      assert.deepEqual(readOwner(), { host_epoch: 'native-ipc-successor' })
    } finally {
      await successor.owner.close()
    }
    console.log(
      'Native IPC PASS: private JSONL, matching epochs, stderr drained, EOF exit 0, SQLite owner handed off',
    )
  } finally {
    clearTimeout(timeout)
    if (child.exitCode === null) child.kill()
    await child.exited
    await reader.cancel()
    await stderr
  }

  const blockedPath = join(directory, 'native-ipc-blocked.sqlite')
  const blocked = Bun.spawn(
    [
      executable,
      '--native-stdio',
      blockedPath,
      browserEpoch,
      crypto.randomUUID(),
    ],
    {
      cwd: directory,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      lazy: true,
      windowsHide: true,
    },
  )
  const blockedStderr = new Response(blocked.stderr).text()
  const blockedDeadline = setTimeout(() => blocked.kill(), 15_000)
  try {
    // 不读 stdout。连续回执会填满 Windows 管道，形成真实背压。
    blocked.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'x'.repeat(60_000),
        method: HEALTH_PING_METHOD,
      })}\n`.repeat(8),
    )
    // 写端也可能背压，退出确认独立于请求队列排空。
    void Promise.resolve(blocked.stdin.flush()).catch(() => {})
    assert.equal(await blocked.exited, 1, await blockedStderr)
    assert.match(await blockedStderr, /Native stdio write timed out/)
    using db = new Database(blockedPath, { readonly: true })
    assert.deepEqual(
      db.query('SELECT host_epoch FROM harness_host_ownership').get(),
      { host_epoch: null },
    )
    console.log(
      'Native IPC PASS: blocked Windows stdout reached deadline and released SQLite owner',
    )
  } finally {
    clearTimeout(blockedDeadline)
    if (blocked.exitCode === null) blocked.kill()
    await blocked.exited
    await blocked.stdout.cancel()
    await blockedStderr
  }
}
