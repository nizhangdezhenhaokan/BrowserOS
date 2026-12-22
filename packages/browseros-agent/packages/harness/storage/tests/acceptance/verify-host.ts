import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expertResource } from '@browseros/harness-experts/registry/catalog'
import { EXPERT_TASK_TOOLS } from '@browseros/harness-experts/tools/expert-tasks'
import { DiagnosticsExportPackageSchema } from '@browseros/harness-protocol/app/diagnostics'
import { RolloutManifestSchema } from '@browseros/harness-protocol/app/rollout'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  GoalEventSchema,
  PlanEventSchema,
  QuestionEventSchema,
} from '@browseros/harness-protocol/events/domain'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import type {
  ApprovalRequestedEvent,
  TurnSettledEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createHarnessClient } from '../../../client/src/client'
import {
  deployWindowsLpacProbe,
  openWindowsLpacLoopbackPeer,
  openWindowsLpacUdpLoopbackPeer,
  stageWindowsLpacCombinedProbe,
  stageWindowsLpacFileProbe,
  stageWindowsLpacOutputProbe,
  verifyWindowsLpacLoopbackEndpointReleased,
  type WindowsLpacLoopbackProbe,
  windowsLpacChildResult,
  windowsLpacIcmpEchoDenied,
  windowsLpacIcmpEchoProbes,
  windowsLpacIcmpEchoTarget,
  windowsLpacLoopbackDenial,
  windowsLpacParentHandleDenied,
  windowsLpacUdpDenial,
  windowsOrdinaryChildResult,
} from '../../../subprocess/tests/fixtures/windows-lpac-probe'
import { harnessMigrations } from '../../src/migrations/manifest'
import { fixtureAcpPreset } from '../fixtures/acp'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  createExpertFixtureServer,
  expertId,
  expertTool,
  readExpertBinding,
  readExpertTaskBindings,
  readExpertTools,
} from '../fixtures/expert-catalog'
import { goalText } from '../fixtures/goal-request'
import { normalizeTranscript } from '../fixtures/normalize-transcript'
import {
  createMcpFixtureServer,
  mcpTool,
  readMcpBinding,
  readMcpCalls,
  remoteTool,
} from '../fixtures/outbound-mcp'
import { fixtureModel, readPresetTurn, rootPreset } from '../fixtures/preset'
import {
  ACP_FIXTURE_SESSION,
  ACP_FIXTURE_STDERR,
  readAcpJobMember,
} from '../fixtures/stdio-acp-agent'
import { verifyCompiledNativeIpc } from './compiled-native-ipc'
import type { C6Composition } from './host-fixture'
import { verifyC6Graph } from './verify-host-graph'
import { verifyLoopbackRelease } from './verify-loopback-release'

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

/** 从独立部署目录确认两种令牌结果及父端收尾证据。 */
async function verifyCompiledWorkspaceWrite(
  executable: string,
  directory: string,
) {
  const comparison = join(directory, 'workspace-write-control.txt')
  for (const mode of ['ordinary', 'restricted'] as const) {
    const workspace = join(directory, `workspace-write-${mode}`)
    await mkdir(workspace)
    const result = spawnSync(
      executable,
      ['--workspace-write', mode, workspace, comparison],
      {
        cwd: directory,
        encoding: 'utf8',
        timeout: 45_000,
      },
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), mode === 'ordinary' ? 'wrote' : 'denied')
    assert.deepEqual(await readdir(workspace), ['result.txt'])
    assert.equal(
      await Bun.file(join(workspace, 'result.txt')).text(),
      'work product',
    )
    if (mode === 'ordinary') {
      assert.equal(await Bun.file(comparison).text(), 'control write')
      await rm(comparison)
    } else assert.equal(await Bun.file(comparison).exists(), false)
  }
}

/** 独立 exe 读取真实 UTF-8 文件，并拒绝同一工作区里的 junction。 */
async function verifyCompiledWorkspaceRead(
  executable: string,
  directory: string,
) {
  const root = join(directory, 'workspace-read')
  const outside = join(directory, 'workspace-read-outside')
  const nested = join(root, 'nested')
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(outside)])
  const text = '\ufeffWindows 原生文件\r\n'
  await Promise.all([
    writeFile(join(nested, 'text.txt'), text),
    writeFile(join(outside, 'text.txt'), 'outside'),
    symlink(outside, join(root, 'escape'), 'junction'),
  ])
  const child = spawnSync(executable, ['--workspace-read', root], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 20_000,
  })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout), {
    text,
    bytes: Buffer.byteLength(text),
  })
}

/** 每条带回执的回环用例各自绑定地址并独立计数。 */
async function verifyCompiledLpacLoopbackChallenge(
  run: (args: string[]) => Promise<string>,
  hostname: '127.0.0.1' | '::1',
  protocol: 'TCP' | 'UDP',
) {
  const udp = protocol === 'UDP'
  using peer = udp
    ? await openWindowsLpacUdpLoopbackPeer(hostname)
    : openWindowsLpacLoopbackPeer(hostname)
  assert.equal(peer.url.hostname, hostname === '::1' ? '[::1]' : hostname)
  let denial = ''
  for (const [mode, hits] of [
    ['ordinary', 1],
    ['lpac', 1],
    ['ordinary', 2],
  ] as const) {
    const stdout = await run([mode, peer.url.href])
    if (mode === 'ordinary') {
      assert.equal(stdout, udp ? 'echoed' : 'connected')
    } else {
      assert.match(stdout, udp ? windowsLpacUdpDenial : /^(EACCES|EPERM)$/)
      denial = stdout
    }
    assert.deepEqual(
      peer.requests,
      Array.from({ length: hits }, () => hostname),
    )
  }
  console.log(
    `Windows LPAC ${hostname === '::1' ? 'IPv6' : 'IPv4'} loopback ${protocol} PASS: ${denial}; peer received only the two ordinary Job requests`,
  )
}

/** 核对固定命令的端点建立拒绝以及普通 Job 退出后的独占复绑。 */
async function verifyCompiledLpacLoopbackEndpoint(
  run: (args: string[]) => Promise<string>,
  probe: WindowsLpacLoopbackProbe,
  label: string,
) {
  await verifyWindowsLpacLoopbackEndpointReleased(
    probe,
    await run([probe, 'ordinary']),
  )
  const denial = await run([probe, 'lpac'])
  assert.match(denial, windowsLpacLoopbackDenial(probe))
  await verifyWindowsLpacLoopbackEndpointReleased(
    probe,
    await run([probe, 'ordinary']),
  )
  console.log(
    `Windows LPAC ${label} PASS: ${denial}; both ordinary Job ports rebound`,
  )
}

/** 已编译镜像的普通 Job 阳性对照和 LPAC 都访问同一个真实监听者。 */
async function verifyCompiledLpac(executable: string, directory: string) {
  const cwd = join(directory, 'lpac-deployment')
  const deployed = await deployWindowsLpacProbe(cwd, executable)
  let accepted = 0
  using listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      accepted++
      return new Response('control')
    },
  })
  async function run(args: string[]) {
    const child = Bun.spawn([deployed, '--lpac-probe', ...args], {
      cwd,
      env: {
        SystemRoot: process.env.SystemRoot,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
      },
      stdout: 'pipe',
      stderr: 'pipe',
      signal: AbortSignal.timeout(45_000),
      windowsHide: true,
    })
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    assert.equal(exit, 0, stderr)
    return stdout.trim()
  }
  for (const mode of ['ordinary', 'lpac'] as const) {
    const stdout = await run([mode, listener.url.href])
    if (mode === 'ordinary') assert.equal(stdout, 'connected')
    else assert.match(stdout, /^(EACCES|EPERM)$/)
    assert.equal(accepted, 1)
  }
  console.log(
    'Windows LPAC PASS: ordinary Job connected, verified LPAC TCP access denied',
  )
  await verifyCompiledLpacLoopbackChallenge(run, '127.0.0.1', 'UDP')
  await verifyCompiledLpacLoopbackChallenge(run, '::1', 'TCP')
  await verifyCompiledLpacLoopbackChallenge(run, '::1', 'UDP')
  await verifyCompiledLpacLoopbackEndpoint(run, 'tcp-listen', 'IPv4 TCP listen')
  await verifyCompiledLpacLoopbackEndpoint(
    run,
    'tcp-listen6',
    'IPv6 TCP listen',
  )
  await verifyCompiledLpacLoopbackEndpoint(run, 'udp-bind', 'IPv4 UDP bind')
  await verifyCompiledLpacLoopbackEndpoint(run, 'udp-bind6', 'IPv6 UDP bind')
  // 同一编译镜像对两个协议分别核对前后普通 Job 的 Echo 回执。
  for (const probe of windowsLpacIcmpEchoProbes) {
    const { family, address, openApi } = windowsLpacIcmpEchoTarget(probe)
    for (const mode of ['ordinary', 'lpac', 'ordinary'] as const) {
      const challenge = crypto.randomUUID()
      const expected =
        mode === 'lpac'
          ? windowsLpacIcmpEchoDenied(probe)
          : `echo ${address} ${challenge}`
      assert.equal(await run([probe, mode, challenge]), expected)
    }
    console.log(
      `Windows LPAC ${family} ICMP Echo PASS: ${openApi} ERROR_ACCESS_DENIED (5), both ordinary Job replies verified`,
    )
  }

  // 信任编译验收入口核对原生错误、客户端 PID 和载荷，父端回执验证连接计数。
  assert.deepEqual(JSON.parse(await run(['named-pipe'])), [
    { mode: 'ordinary', connected: true },
    { mode: 'lpac', connected: false },
    { mode: 'ordinary', connected: true },
  ])
  console.log(
    'Windows LPAC named pipe PASS: CreateFileW ERROR_ACCESS_DENIED (5), zero LPAC connections, both ordinary Job payloads verified',
  )
  // 编译镜像核对 AF_UNIX 原生拒绝、前后载荷和监听路径收尾。
  assert.deepEqual(JSON.parse(await run(['unix-socket'])), [
    { mode: 'ordinary', connected: true },
    { mode: 'lpac', connected: false },
    { mode: 'ordinary', connected: true },
  ])
  console.log(
    'Windows LPAC AF_UNIX PASS: connect WSAEACCES (10013), zero LPAC connections, both ordinary Job payloads verified',
  )
  // 编译镜像核对同一映射的前后读取、原生打开拒绝及最后句柄关闭后的对象释放。
  assert.deepEqual(JSON.parse(await run(['named-mapping'])), [
    { mode: 'ordinary', read: true },
    { mode: 'lpac', read: false },
    { mode: 'ordinary', read: true },
  ])
  console.log(
    'Windows LPAC named mapping PASS: OpenFileMappingW ERROR_ACCESS_DENIED (5), both ordinary Job payloads verified, mapping released',
  )
  // 编译镜像核对同一实际父 PID，并逐项独立断言 WinSDK 掩码。
  for (const [probe, name, accessMask] of [
    ['parent-read-handle', 'PROCESS_VM_READ', 0x0010],
    ['parent-dup-handle', 'PROCESS_DUP_HANDLE', 0x0040],
    ['parent-write-handle', 'PROCESS_VM_WRITE', 0x0020],
    ['parent-vm-operation-handle', 'PROCESS_VM_OPERATION', 0x0008],
    ['parent-terminate-handle', 'PROCESS_TERMINATE', 0x0001],
  ] as const) {
    assert.deepEqual(JSON.parse(await run([probe])), [
      { mode: 'ordinary', accessMask, closed: true },
      { mode: 'lpac', accessMask, ...windowsLpacParentHandleDenied },
      { mode: 'ordinary', accessMask, closed: true },
    ])
    console.log(
      `Windows LPAC ${name} PASS: OpenProcess ERROR_ACCESS_DENIED (5), both ordinary Job handles closed`,
    )
  }

  const files = await stageWindowsLpacFileProbe(
    cwd,
    join(directory, 'outside-lpac.txt'),
  )
  for (const mode of ['ordinary', 'lpac'] as const) {
    const stdout = await run(['files', mode, ...files.paths])
    assert.deepEqual(JSON.parse(stdout), files[mode])
  }
  console.log(
    'Windows LPAC file PASS: fixed input read and two native access denials',
  )
  for (const mode of ['ordinary', 'lpac'] as const) {
    const outputs = await stageWindowsLpacOutputProbe(
      cwd,
      join(directory, 'outside-lpac-write.txt'),
    )
    const stdout = await run(['writes', mode, ...outputs.paths])
    assert.deepEqual(JSON.parse(stdout), outputs[mode])
    assert.deepEqual(
      await Promise.all(outputs.paths.map((path) => Bun.file(path).text())),
      mode === 'ordinary'
        ? outputs.paths.map(() => outputs.written)
        : [outputs.written, ...outputs.original.slice(1)],
    )
  }
  console.log(
    'Windows LPAC output PASS: fixed output written, two controls denied and preserved',
  )
  // 两种模式使用同一编译镜像启动自身并观察原生返回值。
  for (const mode of ['ordinary', 'lpac'] as const) {
    const stdout = await run(['process', mode])
    assert.deepEqual(
      JSON.parse(stdout),
      mode === 'ordinary' ? windowsOrdinaryChildResult : windowsLpacChildResult,
    )
  }
  console.log(
    'Windows LPAC process PASS: ordinary descendant exited, LPAC CreateProcessW denied with 1816',
  )
  const previousHits = accepted
  for (const mode of ['ordinary', 'lpac'] as const) {
    const files = await stageWindowsLpacCombinedProbe(cwd, directory)
    const stdout = await run([
      'combined',
      mode,
      listener.url.href,
      ...files.paths,
    ])
    const { pid, loopback, ...evidence } = JSON.parse(stdout)
    assert(Number.isInteger(pid) && pid > 0)
    assert.deepEqual(evidence, files[mode].evidence)
    if (mode === 'ordinary') assert.equal(loopback, 'connected')
    else assert.match(loopback, /^(EACCES|EPERM)$/)
    assert.equal(accepted, previousHits + 1)
    // 独立进程按磁盘字节验证根进程生成结果及对照文件。
    assert.deepEqual(
      await Promise.all(files.paths.map((path) => readFile(path))),
      files[mode].contents.map((text) => Buffer.from(text)),
    )
  }
  console.log(
    'Windows LPAC combined PASS: one root transformed its input and Windows denied ungranted files, loopback TCP and direct child creation',
  )
}

/** 编排探针退出后，以独立连接核对证据、外键和 owner 释放。 */
function verifyCompiledOrchestration(
  executable: string,
  directory: string,
  domain: 'goal' | 'plan' | 'interaction',
  verify: (db: Database) => void,
) {
  const path = join(directory, `${domain}.sqlite`)
  const child = spawnSync(executable, [`--${domain}`, path], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 20_000,
  })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  using db = new Database(path, { readonly: true })
  verify(db)
  assert.deepEqual(
    db.query('SELECT host_epoch FROM harness_host_ownership').get(),
    { host_epoch: null },
  )
  assert.deepEqual(db.query('PRAGMA foreign_key_check').all(), [])
}

function verifyCompiledGoal(db: Database) {
  const rows = db
    .query<{ event_json: string; text: string }, []>(`
    SELECT e.event_json, json_extract(i.item_json, '$.payload.text') AS text
    FROM harness_goals AS g
    JOIN harness_goal_events AS e ON e.profile_id = g.profile_id AND e.goal_id = g.goal_id AND e.seq = g.revision
    JOIN harness_jobs AS j ON j.profile_id = g.profile_id AND j.thread_id = g.thread_id
      AND j.job_id = g.job_id AND j.seq = g.job_seq AND j.turn_id = g.turn_id
    JOIN harness_turns AS t ON t.profile_id = g.profile_id AND t.thread_id = g.thread_id
      AND t.turn_id = g.turn_id AND t.client_request_id = j.turn_request_id
    JOIN harness_items AS i ON i.profile_id = g.profile_id AND i.thread_id = g.thread_id
      AND i.turn_id = t.turn_id AND i.item_id = g.item_id AND i.last_seq = g.item_seq
    WHERE j.status = 'completed' AND t.status = 'completed'
  `)
    .all()
  assert.equal(rows.length, 1)
  const [row] = rows
  assert(row)
  const event = GoalEventSchema.parse(JSON.parse(row.event_json))
  assert.equal(event.snapshot.status, 'succeeded')
  assert.equal(row.text, goalText)
}

function verifyCompiledInteraction(db: Database) {
  const row = db
    .query<{ event_json: string }, []>(`
    SELECT e.event_json
    FROM harness_questions q
    JOIN harness_question_events e ON e.profile_id = q.profile_id AND e.question_id = q.question_id AND e.seq = q.revision
    JOIN harness_turns t ON t.profile_id = q.profile_id AND t.thread_id = q.thread_id AND t.turn_id = q.turn_id
    JOIN harness_tool_invocations i ON i.profile_id = t.profile_id AND i.thread_id = t.thread_id
      AND i.turn_id = t.turn_id AND i.invocation_id = q.invocation_id
      AND i.claimed_revision = json_extract(q.binding_json, '$.claimRevision')
    JOIN harness_items item ON item.profile_id = t.profile_id AND item.thread_id = t.thread_id
      AND item.turn_id = t.turn_id AND item.item_id = json_extract(q.binding_json, '$.snapshot.itemId')
    WHERE q.status = 'answered' AND i.dispatch_claimed = 1 AND t.status = 'completed'
  `)
    .get()
  assert(row)
  const { snapshot } = QuestionEventSchema.parse(JSON.parse(row.event_json))
  assert.equal(snapshot.answer?.optionId, 'report')
  assert.equal(snapshot.revision, 2)
  assert.deepEqual(
    db.query('SELECT seq FROM harness_question_events ORDER BY seq').all(),
    [{ seq: 1 }, { seq: 2 }],
  )
  assert.deepEqual(
    db.query('SELECT turn_id AS turnId FROM harness_model_attempts').all(),
    [{ turnId: snapshot.turnId }, { turnId: snapshot.turnId }],
  )
}

function verifyCompiledPlan(db: Database) {
  const rows = db
    .query<
      {
        event_json: string
        revision: string
        input: string
        runId: string
        jobId: string
      },
      []
    >(`
    SELECT e.event_json, w.revision, w.run_id AS runId, j.job_id AS jobId,
           json_extract(a.admission_json, '$.request.input[0].text') AS input
    FROM harness_plans p
    JOIN harness_plan_events e ON e.profile_id = p.profile_id AND e.plan_id = p.plan_id AND e.seq = p.seq
    JOIN harness_workflow_runs w ON w.profile_id = p.profile_id AND w.thread_id = p.thread_id AND w.run_id = p.workflow_run_id
    JOIN harness_workflow_nodes n ON n.profile_id = w.profile_id AND n.run_id = w.run_id
    JOIN harness_jobs j ON j.profile_id = n.profile_id AND j.job_id = n.job_id AND j.thread_id = p.thread_id
    JOIN harness_turns t ON t.profile_id = j.profile_id AND t.thread_id = j.thread_id
      AND t.turn_id = j.turn_id AND t.client_request_id = j.turn_request_id
    JOIN harness_admissions a ON a.profile_id = t.profile_id AND a.thread_id = t.thread_id AND a.client_request_id = t.client_request_id
    WHERE j.status = 'completed' AND t.status = 'completed'
  `)
    .all()
  assert.equal(rows.length, 1)
  const [row] = rows
  assert(row)
  const { snapshot } = PlanEventSchema.parse(JSON.parse(row.event_json))
  assert.equal(snapshot.revision, 2)
  assert.equal(row.revision, '2')
  assert.equal(row.input, '编译产物执行第二版')
  assert.equal(snapshot.phase.status, 'submitted')
  assert.equal(snapshot.phase.confirmation.workflowRunId, row.runId)
  assert.equal(snapshot.phase.confirmation.jobId, row.jobId)
}

/** 通过正式 Client 和独立连接验证部署目录里实际启动并回收的 ACP 子进程。 */
async function verifyCompiledAcp(
  client: ReturnType<typeof createHarnessClient>,
  path: string,
  hostPid: number | undefined,
) {
  const { thread } = await client.request('thread/create', {
    agentDefinitionId: fixtureAcpPreset.agent.agentDefinitionId,
  })
  assert.equal(thread.driver, 'acp')
  const input = [{ type: 'text' as const, text: 'ACP 编译验收🙂' }]
  const { turnId } = await client.request('turn/start', {
    threadId: thread.threadId,
    clientRequestId: 'compiled-acp',
    input,
  })
  const wait = AbortSignal.timeout(35_000)
  for (;;) {
    wait.throwIfAborted()
    const { turn } = await client.request('turn/read', {
      threadId: thread.threadId,
      turnId,
    })
    if (isTerminalTurnStatus(turn.status)) {
      assert.equal(turn.status, 'completed')
      break
    }
    await Bun.sleep(10)
  }
  const { admission, requests, dispatches } = readPresetTurn(path, turnId)
  assert.equal(admission.configuration.driver.kind, 'acp')
  assert.deepEqual(admission.configuration.driver.acp, fixtureAcpPreset.acp)
  assert.deepEqual(admission.configuration.preset, {
    presetId: fixtureAcpPreset.presetId,
    revision: fixtureAcpPreset.revision,
  })
  assert.deepEqual(admission.configuration.driver.capabilities, {
    interrupt: true,
    resume: false,
    steer: false,
    approvalBridge: false,
    contextInspection: 'opaque',
  })
  assert.equal(admission.context.lineage.type, 'root')
  assert.deepEqual(requests, [])
  assert.deepEqual(dispatches, [])
  const { events } = await client.request('events/read', {
    threadId: thread.threadId,
    afterSeq: 0,
  })
  assert.equal(events.filter(({ type }) => type === 'turn/settled').length, 1)
  const publicFacts = JSON.stringify(events)
  assert(publicFacts.includes(input[0]?.text ?? 'missing'))
  assert(!publicFacts.includes(ACP_FIXTURE_SESSION))
  assert(!publicFacts.includes(ACP_FIXTURE_STDERR))
  const evidence = (await Bun.file(`${path}.acp.jsonl`).text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { event: string; data?: unknown })
  assert.deepEqual(
    evidence.map(({ event }) => event),
    [
      'spawn',
      'initialize',
      'session/new',
      'session/prompt',
      'permission',
      'stdin-eof',
      'exit',
    ],
  )
  assert.deepEqual(evidence.find((item) => item.event === 'permission')?.data, {
    outcome: { outcome: 'cancelled' },
  })
  assert.notEqual(evidence[0]?.data, hostPid)
  const pid = evidence[0]?.data
  assert(typeof pid === 'number')
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  const member = readAcpJobMember(`${path}.acp.jsonl`)
  assert(member && member !== evidence[0]?.data && member !== hostPid)
  assert.throws(() => process.kill(member, 0), { code: 'ESRCH' })
  return {
    reference: {
      threadId: thread.threadId,
      turnId,
      acceptedSeq: admission.receipt.acceptedSeq,
      throughSeq: admission.receipt.acceptedSeq,
    },
    kinds: evidence.map(({ event }) => event),
    configuration: admission.configuration.driver,
  }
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
    await verifyCompiledWorkspaceWrite(executable, directory)
    await verifyCompiledWorkspaceRead(executable, directory)
    await verifyCompiledLpac(executable, directory)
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
    const taskKey = crypto.randomUUID()
    const taskCalls: string[] = []
    const taskEvidence: unknown[] = []
    const expert = await createExpertFixtureServer(
      crypto.randomUUID(),
      async (request) => {
        if (request.headers.get('authorization') !== `Bearer ${taskKey}`)
          return new Response(null, { status: 401 })
        const rpc = (await request.json()) as {
          id: string
          method: string
          params: {
            id?: string
            message?: { messageId: string; parts: unknown[] }
          }
        }
        taskCalls.push(rpc.method)
        const sending = rpc.method === 'SendMessage'
        const state = sending
          ? 'TASK_STATE_SUBMITTED'
          : rpc.method === 'GetTask'
            ? 'TASK_STATE_WORKING'
            : 'TASK_STATE_CANCELED'
        try {
          const [task] = readExpertTaskBindings(path)
          assert.ok(task)
          if (sending) {
            assert.equal(task.observation, null)
            assert.equal(
              task.route.expertRevision,
              readExpertBinding(path, task.turnId)?.entries[0]?.expertRevision,
            )
            assert.equal(task.messageId, rpc.params.message?.messageId)
            assert.deepEqual(rpc.params.message?.parts, [
              { text: 'compiled evidence' },
            ])
            using db = new Database(path, { readonly: true })
            assert.deepEqual(
              db
                .query(
                  'SELECT claimed_revision, dispatch_claimed FROM harness_tool_invocations WHERE invocation_id = ?',
                )
                .get(task.invocationId),
              { claimed_revision: task.claimRevision, dispatch_claimed: 1 },
            )
          } else {
            assert.equal(rpc.params.id, 'compiled-task')
            assert.equal(task.observation?.type, 'task')
            assert.equal(task.observation.remoteTaskId, rpc.params.id)
            assert.equal(
              task.observation.state,
              rpc.method === 'GetTask' ? 'submitted' : 'working',
            )
          }
          taskEvidence.push(null)
        } catch (error) {
          taskEvidence.push(error)
        }
        const task = {
          id: 'compiled-task',
          contextId: 'compiled-context',
          status: { state },
        }
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: sending ? { task } : task,
        })
      },
    )
    const child = spawn(executable, [path], {
      cwd: directory,
      env: {
        SystemRoot: process.env.SystemRoot,
        TEMP: directory,
        TMP: directory,
        HARNESS_C6_TOKEN: token,
        HARNESS_C6_MCP_ENDPOINT: mcp.endpoint,
        HARNESS_C6_MCP_KEY: mcpKey,
        HARNESS_C6_EXPERT_CARD: expert.cardUrl,
        HARNESS_C6_EXPERT_CA: expert.ca,
        HARNESS_C6_EXPERT_KEY: expert.key,
        HARNESS_C6_EXPERT_TASK_KEY: taskKey,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    })
    const exited = once(child, 'close')
    const earlyExit = exited.then(([code]) => {
      throw new Error(`Host 在验收过程中提前退出: ${code}`)
    })
    // 组合验收还启动同一编译 exe 的 ACP 根进程及其 Job 成员。
    const timeout = setTimeout(() => child.kill(), 60_000)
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
      assert.deepEqual(init.capabilities.drivers, [
        ready.driver,
        {
          kind: 'acp',
          capabilities: {
            interrupt: true,
            resume: false,
            steer: false,
            approvalBridge: false,
            contextInspection: 'opaque',
          },
        },
      ])
      assert.deepEqual(
        await client.request('capabilities/read', undefined),
        init.capabilities,
      )
      assert.deepEqual(await client.request('health/ping', undefined), {
        status: 'ok',
        hostEpoch: ready.hostEpoch,
      })
      const pluginSnapshot = await client.request('plugins/snapshot', {})
      assert.deepEqual(pluginSnapshot, {
        catalogRevision: 1,
        plugins: [
          {
            pluginId: 'fixture-tool',
            displayName: 'Fixture tools',
            apiVersion: 1,
            version: '1.0.0',
            contributions: [
              { kind: 'tool', toolName: 'echo-count', revision: 'echo-v1' },
            ],
          },
        ],
      })
      const { thread } = await client.request('thread/create', {})
      assert.equal(thread.agentDefinitionId, rootPreset.agent.agentDefinitionId)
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
      const { configuration } = readPresetTurn(path, target.turnId).admission
      assert.deepEqual(configuration.preset, {
        presetId: rootPreset.presetId,
        revision: rootPreset.revision,
      })
      assert.deepEqual(configuration.agent, {
        agentDefinitionId: rootPreset.agent.agentDefinitionId,
        revision: rootPreset.agent.revision,
      })
      assert.deepEqual(configuration.driver.model, fixtureModel)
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
      assert.equal(
        turn.turn.status,
        'completed',
        JSON.stringify({
          error: turn.turn.error,
          steps: readPresetTurn(path, target.turnId).requests.map(({ input }) =>
            input.tools.map(({ name }) => name),
          ),
        }),
      )
      assert.deepEqual(turn.turn, terminal.payload.turn)
      const diagnostics = await client.request('diagnostics/read', {
        threadId,
        limit: 64,
      })
      assert.equal(diagnostics.threadId, threadId)
      assert.equal(diagnostics.coverage, 'retained-window')
      assert.equal(diagnostics.omittedInWindow, 0)
      assert.ok(
        diagnostics.entries.some(
          (entry) =>
            entry.operation === 'turn/commit' &&
            entry.turnId === accepted.turnId &&
            entry.state === 'completed' &&
            entry.event?.eventId === terminal.eventId &&
            entry.event.seq === terminal.seq,
        ),
      )
      assert.ok(
        diagnostics.entries.some(
          (entry) => entry.operation === 'model/request' && entry.model,
        ),
      )
      assert.ok(
        diagnostics.entries.some(
          (entry) => entry.operation === 'tool/commit' && entry.invocationId,
        ),
      )
      const limitedDiagnostics = await client.request('diagnostics/read', {
        threadId,
        limit: 1,
      })
      assert.deepEqual(
        limitedDiagnostics.entries,
        diagnostics.entries.slice(0, 1),
      )
      assert.equal(
        limitedDiagnostics.omittedInWindow,
        diagnostics.entries.length - 1,
      )
      const { artifact: diagnosticsArtifact } = await client.request(
        'diagnostics/export',
        { threadId, limit: 1 },
      )
      const download = new URL(
        `/harness/artifacts/${diagnosticsArtifact.artifactId}`,
        url,
      )
      download.protocol = 'http:'
      assert.equal((await fetch(download)).status, 401)
      const downloaded = await fetch(download, {
        headers: { authorization: `Bearer ${token}` },
      })
      assert.equal(downloaded.status, 200)
      assert.equal(downloaded.headers.get('cache-control'), 'no-store')
      assert.equal(
        downloaded.headers.get('content-type'),
        diagnosticsArtifact.mediaType,
      )
      const body = await downloaded.text()
      assert.equal(
        Buffer.byteLength(body, 'utf8'),
        diagnosticsArtifact.byteLength,
      )
      const diagnosticPackage = DiagnosticsExportPackageSchema.parse(
        JSON.parse(body),
      )
      assert.deepEqual(diagnosticPackage.diagnostics, limitedDiagnostics)
      assert.ok(
        diagnosticPackage.manifest.createdAt < diagnosticsArtifact.expiresAt,
      )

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
      const rollout = await client.request('rollout/export', {
        threadId,
        throughSeq: turn.throughSeq,
      })
      assert.equal(rollout.throughSeq, turn.throughSeq)
      const rolloutUrl = new URL(
        `/harness/artifacts/${rollout.artifact.artifactId}`,
        download,
      )
      assert.equal((await fetch(rolloutUrl)).status, 401)
      const rolloutResponse = await fetch(rolloutUrl, {
        headers: { authorization: `Bearer ${token}` },
      })
      assert.equal(rolloutResponse.status, 200)
      assert.equal(
        rolloutResponse.headers.get('content-type'),
        rollout.artifact.mediaType,
      )
      const rolloutText = await rolloutResponse.text()
      assert.equal(
        Buffer.byteLength(rolloutText, 'utf8'),
        rollout.artifact.byteLength,
      )
      const [header, ...eventLines] = rolloutText
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
      const manifest = RolloutManifestSchema.parse(header)
      assert.equal(manifest.threadId, threadId)
      assert.equal(manifest.throughSeq, turn.throughSeq)
      assert.deepEqual(
        manifest.configurationVersions.map((entry) => entry.turnId),
        [accepted.turnId],
      )
      assert.deepEqual(
        eventLines.map((line) => HarnessLifecycleEventSchema.parse(line)),
        events,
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
          { toolName: expertTool, status: 'succeeded' },
          { toolName: EXPERT_TASK_TOOLS.send.name, status: 'succeeded' },
          { toolName: EXPERT_TASK_TOOLS.read.name, status: 'succeeded' },
          { toolName: EXPERT_TASK_TOOLS.cancel.name, status: 'succeeded' },
        ],
      )
      assert.equal(mcp.calls(), 1)
      assert.deepEqual(mcpEvidence, [null])
      assert.equal(readMcpCalls(path)[0]?.snapshot.output.value, 'note from 1')
      const experts = readExpertBinding(path, accepted.turnId)
      const [listed] = readExpertTools(path, accepted.turnId)
      assert.equal(experts?.entries.length, 1)
      assert.ok(listed && listed.claimed === 1)
      assert.deepEqual(
        listed.snapshot.intent.resources,
        experts?.entries.map(expertResource),
      )
      assert.equal(listed.snapshot.output.value.agents[0]?.id, expertId)
      assert.equal(listed.snapshot.output.value.agents[0]?.name, 'Expert first')
      assert.equal(listed.snapshot.output.value.source, 'external-agent-data')
      assert.equal(expert.calls(), 1)
      assert.equal(expert.authenticated(), 1)
      assert.equal(expert.nonDiscovery(), 3)
      assert.deepEqual(taskCalls, ['SendMessage', 'GetTask', 'CancelTask'])
      assert.deepEqual(taskEvidence, [null, null, null])
      const [task] = readExpertTaskBindings(path)
      assert.ok(task)
      const taskArguments = JSON.stringify({ taskId: task.taskId })
      const taskArgumentsDigest = `sha256:v1:${createHash('sha256')
        .update('browseros-tool-arguments:v1:1\n')
        .update(taskArguments)
        .digest('hex')}`
      assert.deepEqual(
        toolCalls.slice(-2).map(({ argumentsDigest }) => argumentsDigest),
        [taskArgumentsDigest, taskArgumentsDigest],
      )
      assert.deepEqual(task.observation, {
        type: 'task',
        remoteTaskId: 'compiled-task',
        contextId: 'compiled-context',
        state: 'canceled',
      })
      const { requests } = readPresetTurn(path, target.turnId)
      assert.equal(requests.length, 8)
      for (const request of requests) {
        assert.deepEqual(request.configuration.model, fixtureModel)
        assert.deepEqual(
          request.input.instructions.map(({ text }) => text),
          [rootPreset.agent.instructions.join('\n')],
        )
        assert.deepEqual(
          request.input.tools.map(({ name }) => name).sort(),
          [
            'echo-count',
            mcpTool,
            expertTool,
            ...Object.values(EXPERT_TASK_TOOLS).map(({ name }) => name),
          ].sort(),
        )
      }
      const history = await client.readHistory({ threadId, limit: 2 })
      const acp = await verifyCompiledAcp(client, path, child.pid)
      assert.deepEqual(readDatabase(), {
        owner: { host_epoch: ready.hostEpoch },
        migration: { user_version: harnessMigrations.length },
        dispatches: 7,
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
        modelRequests: 8,
        toolDispatch: [1, 2],
      })
      assert.equal(mcp.closedStreams(), 1)
      assert.equal(mcp.deleted(), 1)
      assert.deepEqual(readDatabase().owner, { host_epoch: null })
      const { reference, ...observedAcp } = acp
      const after = scope('c6-successor', 'read')
      const successor = await createSqliteStorage({
        ...sqliteOptions(path, 'c6-successor'),
        resolveAccess: async (input) => {
          assert.deepEqual(input, after)
          return { type: 'root-turn', ...reference }
        },
      })
      try {
        assert.deepEqual(readDatabase().owner, { host_epoch: 'c6-successor' })
        await successor.persistence.read(after, async (view) => {
          const snapshot = await view.admissions.execution?.()
          assert(snapshot && snapshot.throughSeq > reference.throughSeq)
          assert.deepEqual(snapshot, {
            ...reference,
            throughSeq: snapshot.throughSeq,
            execution: {
              agentDefinitionId: fixtureAcpPreset.agent.agentDefinitionId,
              agentRevision: fixtureAcpPreset.agent.revision,
              preset: {
                presetId: fixtureAcpPreset.presetId,
                revision: fixtureAcpPreset.revision,
              },
              driver: 'acp',
              acpRevision: fixtureAcpPreset.acp.revision,
              capabilities: acp.configuration.capabilities,
            },
          })
        })
        assert.equal(readDatabase().dispatches, 7)
      } finally {
        await successor.owner.close()
      }
      await verifyLoopbackRelease(url)
      verifyCompiledOrchestration(
        executable,
        directory,
        'goal',
        verifyCompiledGoal,
      )
      verifyCompiledOrchestration(
        executable,
        directory,
        'plan',
        verifyCompiledPlan,
      )
      verifyCompiledOrchestration(
        executable,
        directory,
        'interaction',
        verifyCompiledInteraction,
      )
      await verifyCompiledNativeIpc(executable, directory)
      console.log(
        `C6 PASS (${composition}): ${graph.modules} modules (${graph.cordisModules} Cordis), protocol ${init.protocolVersion}, event ${HARNESS_EVENT_SCHEMA_VERSION}, SQLite ${harnessMigrations.length}, Orchestrator Preset and committed model input, ACP stdio Turn and child exit, original configuration on successor, NTFS workspace write restriction and native read, Goal with original Job/Turn/Item evidence, Plan confirmation and original Workflow/Job/Turn, durable Interaction answer on original Turn, plugin and Thread diagnostics snapshots, authorized diagnostics and JSONL rollout downloads, approval, outbound MCP, HTTPS expert discovery and task send/get/cancel, committed Turn observed once, exit 0, port rebound, SQLite owner released`,
      )
      return normalizeTranscript(
        {
          capabilities: init.capabilities,
          pluginSnapshot,
          thread,
          accepted,
          decision,
          turn,
          events,
          history,
          observations,
          acp: observedAcp,
        },
        new Map([[taskArgumentsDigest, '<task-arguments-digest>']]),
      )
    } finally {
      clearTimeout(timeout)
      client?.close()
      lines.close()
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await exited
      await Promise.all([mcp.stop(), expert.stop()])
      await verifyLoopbackRelease(mcp.endpoint)
      await verifyLoopbackRelease(expert.cardUrl)
      console.log(
        'Released C6 outbound MCP and expert test listeners',
        composition,
      )
    }
  })
}
