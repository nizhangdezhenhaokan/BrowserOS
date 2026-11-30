import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import type {
  ApprovalRequestedEvent,
  TurnSettledEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createHarnessClient } from '../../../client/src/client'
import { harnessMigrations } from '../../src/migrations/manifest'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { normalizeTranscript } from '../fixtures/normalize-transcript'
import {
  createMcpFixtureServer,
  mcpTool,
  readMcpBinding,
  readMcpCalls,
  remoteTool,
} from '../fixtures/outbound-mcp'
import type { C6Composition } from './host-fixture'
import { verifyC6Graph } from './verify-host-graph'

const artifact = process.argv[2]
const composition = process.argv[3] ?? 'static'
const cordisArtifact = process.argv[4]
if (composition !== 'static' && composition !== 'cordis')
  throw new Error('验收装配方式必须为 static 或 cordis')
if (!artifact || process.platform !== 'win32')
  throw new Error('请在 Windows 上指定编译产物')
if (cordisArtifact && composition !== 'static')
  throw new Error('比较时依次传入静态产物、static 和 Cordis 产物')

const transcript = await verifyHost(artifact, composition)
if (cordisArtifact) {
  assert.deepEqual(await verifyHost(cordisArtifact, 'cordis'), transcript)
  console.log(
    'CordisReady PASS: 两种 exe 的审批、派发、持久事实、投影和观察回执一致',
  )
}

async function verifyHost(artifact: string, composition: C6Composition) {
  // 先核对实际已编译的依赖图，再从不含 workspace 的临时目录启动 exe。
  const graph = verifyC6Graph(
    await Bun.file(`${artifact}.meta.json`).json(),
    artifact,
    composition,
  )
  return withSqliteFile(async (path) => {
    const token = crypto.randomUUID()
    const directory = dirname(path)
    const executable = join(directory, basename(artifact))
    await copyFile(resolve(artifact), executable)
    const mcpKey = crypto.randomUUID()
    const mcpEvidence: unknown[] = []
    const mcp = createMcpFixtureServer(mcpKey, (name, args) => {
      // 对端在发送回执前，用独立 SQLite 连接核对真实调用和原接纳。
      try {
        const [call] = readMcpCalls(path)
        assert.ok(call && call.claimed === 1)
        assert.equal(name, remoteTool)
        assert.deepEqual(args, { note: 'compiled evidence' })
        assert.deepEqual(args, call.snapshot.intent.arguments)
        assert.deepEqual(readMcpBinding(path, call.turnId)[0]?.tools, [
          call.snapshot.intent.descriptor.reference,
        ])
        mcpEvidence.push(null)
      } catch (error) {
        mcpEvidence.push(error)
      }
    })
    mcp.enableWatch()
    const child = spawn(executable, [path], {
      cwd: directory,
      env: {
        SystemRoot: process.env.SystemRoot,
        TEMP: directory,
        TMP: directory,
        HARNESS_C6_TOKEN: token,
        HARNESS_C6_MCP_ENDPOINT: mcp.endpoint,
        HARNESS_C6_MCP_KEY: mcpKey,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    })
    const exited = once(child, 'close')
    const earlyExit = exited.then(([code]) => {
      throw new Error(`Host 在验收过程中提前退出: ${code}`)
    })
    const timeout = setTimeout(() => child.kill(), 20000)
    const lines = createInterface({ input: child.stdout })
    const output: string[] = []
    lines.on('line', (line) => output.push(line))
    let client: ReturnType<typeof createHarnessClient> | undefined
    try {
      const ready = await Promise.race([
        once(lines, 'line').then(([line]) => JSON.parse(line)),
        earlyExit,
      ])
      const url = new URL(ready.url)
      assert.equal(ready.composition, composition)
      assert.equal(url.hostname, '127.0.0.1')
      assert.equal(url.pathname, '/harness/ws')
      const Socket = WebSocket as unknown as new (
        url: string | URL,
        options: Bun.WebSocketOptions,
      ) => WebSocket
      client = createHarnessClient({
        url,
        clientInfo: { name: 'c6-verifier', version: '1' },
        maxReassembledBytes: 65536,
        createSocket: (address) =>
          new Socket(address, {
            headers: {
              origin: 'http://127.0.0.1:8080',
              authorization: `Bearer ${token}`,
            },
          }),
      })
      const init = await client.connect()
      assert.equal(init.hostEpoch, ready.hostEpoch)
      assert.equal(init.protocolVersion, HARNESS_PROTOCOL_VERSION)
      assert.deepEqual(init.serverInfo, { name: 'harness-c6', version: '1' })
      assert.equal(init.session.profileId, 'integration-profile')
      assert.equal(init.session.subjectId, 'integration-subject')
      assert.equal(ready.driver.kind, 'native-loop')
      assert.deepEqual(init.capabilities.drivers, [ready.driver])
      assert.deepEqual(
        await client.request('capabilities/read', undefined),
        init.capabilities,
      )
      assert.deepEqual(await client.request('health/ping', undefined), {
        status: 'ok',
        hostEpoch: ready.hostEpoch,
      })
      const { thread } = await client.request('thread/create', {})
      const { threadId } = thread
      const snapshot = await client.request('thread/read', { threadId })
      const page = await client.request('events/read', {
        threadId,
        afterSeq: 0,
      })
      assert.deepEqual(snapshot.thread, thread)
      assert.equal(snapshot.throughSeq, page.throughSeq)
      assert.equal(page.events.length, 1)
      assert.equal(page.events[0]?.type, 'thread/created')
      assert.equal(page.events[0]?.schemaVersion, HARNESS_EVENT_SCHEMA_VERSION)

      // 用正式订阅等待审批与终态，再把收到的终态与持久读取互相核对。
      const pending = Promise.withResolvers<ApprovalRequestedEvent>()
      const settled = Promise.withResolvers<TurnSettledEvent>()
      await client.subscribeThread(
        { threadId, afterSeq: snapshot.throughSeq },
        {
          applyEvent(event) {
            if (event.type === 'approval/requested') pending.resolve(event)
            if (event.type === 'turn/settled') settled.resolve(event)
          },
        },
      )
      const params = {
        threadId,
        clientRequestId: 'compiled-composition-turn',
        input: [{ type: 'text' as const, text: '验收工具调用' }],
      }
      const accepted = await client.request('turn/start', params)
      const target = { threadId, turnId: accepted.turnId }
      function readDatabase() {
        const db = new Database(path, { readonly: true })
        try {
          return {
            owner: db
              .query(
                'SELECT host_epoch FROM harness_host_ownership WHERE singleton = 1',
              )
              .get(),
            migration: db.query('PRAGMA user_version').get(),
            dispatches: db
              .query<{ count: number }, [string, string, string]>(
                `SELECT COUNT(*) AS count FROM harness_tool_invocations
                 WHERE profile_id = ? AND thread_id = ? AND turn_id = ?
                 AND dispatch_claimed = 1`,
              )
              .get(init.session.profileId, threadId, target.turnId)?.count,
          }
        } finally {
          db.close()
        }
      }

      const {
        payload: { approval },
      } = await Promise.race([pending.promise, earlyExit])
      assert.equal(approval.turnId, target.turnId)
      // 两种装配都必须在批准前保持零派发，单纯对比终态可能掩盖共同错误。
      assert.equal(readDatabase().dispatches, 0)
      const decision = await client.request('approval/respond', {
        ...target,
        invocationId: approval.invocationId,
        approvalId: approval.approvalId,
        decision: 'approve_once',
      })
      assert.equal(decision.decision, 'approve_once')
      assert.equal(decision.approvalId, approval.approvalId)
      assert.equal(decision.invocationId, approval.invocationId)
      const terminal = await Promise.race([settled.promise, earlyExit])
      const turn = await client.request('turn/read', target)
      assert.equal(turn.turn.status, 'completed')
      assert.deepEqual(turn.turn, terminal.payload.turn)
      assert.deepEqual(await client.request('turn/start', params), accepted)

      // 正式分页校验 Thread、Profile、窗口和跨页重复事件。
      const { events } = await client.readEvents({
        threadId,
        afterSeq: 0,
        throughSeq: turn.throughSeq,
      })
      assert.deepEqual(
        events.filter((event) => event.type === 'turn/settled'),
        [terminal],
      )
      const toolCalls = events.flatMap((event) => {
        if (event.type !== 'item/completed') return []
        const { payload } = event.payload.item
        return payload.type === 'tool_call' ? [payload] : []
      })
      assert.deepEqual(
        toolCalls.map(({ toolName, status }) => ({ toolName, status })),
        [
          { toolName: 'echo-count', status: 'succeeded' },
          { toolName: 'echo-count', status: 'succeeded' },
          { toolName: mcpTool, status: 'succeeded' },
        ],
      )
      assert.equal(mcp.calls(), 1)
      assert.deepEqual(mcpEvidence, [null])
      assert.equal(readMcpCalls(path)[0]?.snapshot.output.value, 'note from 1')
      const history = await client.readHistory({ threadId, limit: 2 })
      assert.deepEqual(readDatabase(), {
        owner: { host_epoch: ready.hostEpoch },
        migration: { user_version: harnessMigrations.length },
        dispatches: 3,
      })
      // 保持客户端在线，请 Host 自行关闭连接并释放持久写入资格。
      child.stdin.end()
      const [code, signal] = await exited
      assert.equal(signal, null)
      assert.equal(code, 0)
      assert.equal(output.length, 2)
      const observations = JSON.parse(output[1] ?? 'null')
      assert.deepEqual(observations, {
        observed: [
          { eventId: terminal.eventId, seq: terminal.seq, status: 'completed' },
        ],
        modelRequests: 4,
        toolDispatch: [1, 2],
      })
      assert.equal(mcp.closedStreams(), 1)
      assert.equal(mcp.deleted(), 1)
      assert.deepEqual(readDatabase().owner, { host_epoch: null })
      const successor = await createSqliteStorage(
        sqliteOptions(path, 'c6-successor'),
      )
      try {
        assert.deepEqual(readDatabase().owner, { host_epoch: 'c6-successor' })
      } finally {
        await successor.owner.close()
      }
      const listener = createServer()
      const bound = once(listener, 'listening')
      listener.listen({
        host: url.hostname,
        port: Number(url.port),
        exclusive: true,
      })
      await bound
      const closed = once(listener, 'close')
      listener.close()
      await closed
      console.log(
        `C6 PASS (${composition}): ${graph.modules} modules (${graph.cordisModules} Cordis), protocol ${init.protocolVersion}, event ${HARNESS_EVENT_SCHEMA_VERSION}, SQLite ${harnessMigrations.length}, approval, 2 local and 1 outbound MCP dispatches, committed Turn observed once, exit 0, port rebound, SQLite owner released`,
      )
      return normalizeTranscript({
        capabilities: init.capabilities,
        thread,
        accepted,
        decision,
        turn,
        events,
        history,
        observations,
      })
    } finally {
      clearTimeout(timeout)
      client?.close()
      lines.close()
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await exited
      mcp.stop()
    }
  })
}
