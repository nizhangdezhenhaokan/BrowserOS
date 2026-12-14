import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  type ApprovalRespondParams,
  ApprovalRespondResultSchema,
  type ApprovalTarget,
  matchesApprovalTarget,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import {
  BrowserTurnApprovalReadResultSchema,
  BrowserTurnResultReadResultSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import {
  ThreadEventNotificationSchema,
  ThreadSubscribeResultSchema,
} from '@browseros/harness-protocol/app/event-stream'
import {
  type TurnReadParams,
  type TurnReadResult,
  TurnReadResultSchema,
  TurnStartParamsSchema,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  type WorkspaceReadResult,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import { NativeBrowserGrantReceiptSchema } from '@browseros/harness-protocol/native/browser-gateway'
import {
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  browserPresetChildSummary,
  browserPresetRootSummary,
} from '../fixtures/deepseek-sse'
import { readPresetSummary, readPresetTurn } from '../fixtures/preset'
import { connectWire } from '../fixtures/wire-client'
import type { verifyWorkspaceSubscriptionBudget } from './native-extension-page'

const marker = 'PR15 selected main document'
const iframeMarker = 'PR15 same-origin iframe must stay private'
type Probe =
  | 'snapshot'
  | 'client-snapshot'
  | 'product-snapshot'
  | 'extension-client'
  | 'foreign'
  | 'navigate'
  | 'revoke'
  | 'limit'
  | 'disconnect'
  | 'profile-close'

interface WorkspaceFixture {
  readonly mode:
    | 'picker'
    | 'seeded'
    | 'seeded-subscription-budget'
    | 'seeded-turn-events'
    | 'seeded-restored-turn-events'
    | 'seeded-admission-turn-events'
    | 'seeded-check-admission-turn-events'
    | 'seeded-restored-interrupt-events'
    | 'seeded-resume-turn-events'
    | 'seeded-resume-interrupt-events'
    | 'seeded-admission-parallel'
    | 'seeded-admission-dismiss'
    | 'seeded-admission-retry'
    | 'seeded-admission-retry-race'
    | 'seeded-cancel'
    | 'seeded-cancel-active-tabs'
    | 'seeded-cancel-cross-tab'
    | 'seeded-cancel-hide'
    | 'seeded-cancel-unhide'
    | 'seeded-cancel-parallel-turns'
    | 'seeded-cancel-peer-refresh'
    | 'seeded-cancel-select'
    | 'seeded-cancel-reopen-request'
    | 'seeded-cancel-reopen-receipt'
  readonly root: string
  readonly filename: string
  readonly contents: string
}

type RestoredTurnEntry =
  | 'recent'
  | 'pending-admission'
  | 'check-admission'
  | 'pending-interrupt'
  | 'resume'
  | 'resume-interrupt'

// 重开和本页续查共用派发闸门与快照交接验收。
const restoredTurnEntries: Partial<
  Record<WorkspaceFixture['mode'], RestoredTurnEntry>
> = {
  'seeded-restored-turn-events': 'recent',
  'seeded-admission-turn-events': 'pending-admission',
  'seeded-check-admission-turn-events': 'check-admission',
  'seeded-restored-interrupt-events': 'pending-interrupt',
  'seeded-resume-turn-events': 'resume',
  'seeded-resume-interrupt-events': 'resume-interrupt',
}

const restoredTurnLabels: Record<RestoredTurnEntry, string> = {
  recent: '查看上次读取',
  'pending-admission': '核对上次未确认的读取',
  'check-admission': '核对原回执',
  'pending-interrupt': '核对上次未确认的取消',
  resume: '继续查询状态',
  'resume-interrupt': '核对原任务状态',
}

/** 为选择器验收创建本轮独享的目录和文件。 */
async function createWorkspaceFixture(
  directory: string,
  mode: WorkspaceFixture['mode'],
): Promise<WorkspaceFixture> {
  const workspace = {
    mode,
    root: join(directory, 'workspace'),
    filename: 'stage12.txt',
    contents: crypto.randomUUID(),
  }
  await mkdir(workspace.root)
  await writeFile(join(workspace.root, workspace.filename), workspace.contents)
  if (restoredTurnEntries[mode])
    await writeFile(join(directory, 'workspace-dispatch.gate'), '')
  return workspace
}

/** 轮询只等自有测试进程产物，失败时保留最后的浏览器日志。 */
async function waitFor<T>(
  read: () => Promise<T | undefined>,
  timeoutMs: number,
) {
  const deadline = performance.now() + timeoutMs
  do {
    const result = await read()
    if (result !== undefined) return result
    await Bun.sleep(50)
  } while (performance.now() < deadline)
  throw new Error('Chromium Native IPC evidence timed out')
}

async function devToolsAddress(directory: string) {
  const [port, endpoint] = (
    await Bun.file(join(directory, 'DevToolsActivePort')).text()
  )
    .trim()
    .split(/\r?\n/)
  assert(
    port && /^\d+$/.test(port) && endpoint?.startsWith('/devtools/browser/'),
  )
  return { port, endpoint }
}

/** 连接到验收进程自己的调试端点。 */
async function openDevToolsSocket(url: string) {
  const ws = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('Chromium did not open its local DevTools endpoint'))
    }, 5_000)
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer)
        ws.close()
        reject(new Error('Chromium DevTools socket failed'))
      },
      { once: true },
    )
  })
  return ws
}

/** 使用同一临时 Profile 记录的浏览器级端点。 */
async function openBrowserDevToolsSocket(profile: string) {
  const { port, endpoint } = await devToolsAddress(profile)
  return openDevToolsSocket(`ws://127.0.0.1:${port}${endpoint}`)
}

async function sendCommand(url: string, method: string, params?: object) {
  const socket = await openDevToolsSocket(url)
  socket.send(JSON.stringify({ id: 1, method, params }))
  return socket
}

/** 核对分派回执，关闭 Chromium 的调用仍走单独的退出等待。 */
function createDevToolsRequest(socket: WebSocket) {
  let sequence = 0
  return <T>(
    method: string,
    params?: object,
    sessionId?: string,
  ): Promise<{ result?: T; error?: { code: number; message: string } }> => {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.removeEventListener('message', onMessage)
        reject(new Error(`Chromium DevTools response timed out: ${method}`))
      }, 5000)
      function onMessage({ data }: MessageEvent) {
        const response = JSON.parse(String(data))
        if (response.id !== id) return
        clearTimeout(timer)
        socket.removeEventListener('message', onMessage)
        if (response.sessionId !== sessionId) {
          reject(
            new Error(
              `Chromium DevTools response used the wrong session: ${method}`,
            ),
          )
          return
        }
        resolve(response)
      }
      socket.addEventListener('message', onMessage)
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }
}

async function navigateProbe(directory: string, original: string) {
  const { port } = await devToolsAddress(directory)
  const targets = (await (
    await fetch(`http://127.0.0.1:${port}/json/list`)
  ).json()) as {
    url: string
    webSocketDebuggerUrl?: string
  }[]
  const socket = targets.find(
    ({ url }) => url === original,
  )?.webSocketDebuggerUrl
  assert(socket)
  return sendCommand(socket, 'Page.navigate', {
    url: new URL('/replacement', original).href,
  })
}

/** 确认完成的授予仍绑定被选中的主文档，跨文档导航撤回它。 */
async function verifySignedGrantNavigation(
  profile: string,
  pageUrl: string,
  log: () => Promise<string>,
) {
  const revocations = async () =>
    (await log()).match(/Harness Native AX grant revoked/g)?.length ?? 0
  const before = await revocations()
  const navigation = await navigateProbe(profile, pageUrl)
  try {
    await waitFor(async () => (await revocations()) > before || undefined, 5000)
  } finally {
    navigation.close()
  }
}

function probeArgs(
  probe: Probe | undefined,
  pageUrl: string,
  grantFromExtension?: boolean,
) {
  if (!probe) return ['about:blank']
  const action = grantFromExtension
    ? 'extension-grant'
    : probe === 'client-snapshot' || probe === 'product-snapshot'
      ? 'snapshot'
      : probe
  return [
    '--harness-native-browser-gateway',
    ...(probe === 'extension-client'
      ? ['--harness-native-client-connection']
      : []),
    `--harness-native-snapshot-probe-url=${pageUrl}`,
    `--harness-native-snapshot-probe-action=${action}`,
    ...(probe === 'profile-close'
      ? ['--enable-features=DestroyProfileOnBrowserClose']
      : []),
    pageUrl,
  ]
}

/** 先等待本场景的原生证据，再检查 SQLite 结算或原进程退出。 */
async function waitForProbe(
  profile: string,
  path: string,
  pageUrl: string,
  probe: Probe,
  log: () => Promise<string>,
) {
  const selection =
    probe === 'foreign'
      ? 'Harness Native AX wrong Profile refused'
      : probe === 'profile-close'
        ? 'Harness Native Profile destroyed'
        : 'Harness Native AX grant selected'
  await waitFor(
    async () => (await log()).includes(selection) || undefined,
    12_000,
  )
  if (probe === 'foreign') return
  if (probe === 'extension-client') return
  if (probe === 'disconnect' || probe === 'profile-close') {
    await waitFor(
      async () =>
        (await log()).includes('Harness Native Host exit code=0 eof=1') ||
        undefined,
      15_000,
    )
    return
  }
  if (probe === 'navigate') {
    const navigation = await navigateProbe(profile, pageUrl)
    try {
      await waitFor(
        async () =>
          (await log()).includes('Harness Native AX grant revoked') ||
          undefined,
        8_000,
      )
      await writeFile(`${path}.start`, '')
    } finally {
      navigation.close()
    }
  }
  const evidence = probe === 'client-snapshot' ? 'client' : 'done'
  await waitFor(
    async () => (await Bun.file(`${path}.${evidence}`).exists()) || undefined,
    15_000,
  )
}

interface SignedSnapshotGrantProbe {
  readonly pageUrl: string
  readonly delayReceipt: boolean
  readonly submitBrowserTurn?: boolean
  readonly browserTurnCard?: BrowserTurnCardMode | undefined
}

type BrowserApprovalCardMode =
  | 'approve'
  | 'reject'
  | 'drop-approval-receipt'
  | 'drop-rejection-receipt'
  | 'approval-without-decision'
  | 'snapshot-limit'
type BrowserTurnCardMode = 'receipt' | 'drop-receipt' | BrowserApprovalCardMode
type EvaluateExtension = (
  expression: string,
  timeout?: number,
  userGesture?: boolean,
) => Promise<unknown>

type BrowserCardEvidence = {
  grants: { tabId: number; grantId?: string }[]
  starts: { grantId: string; clientRequestId: string; threadId: string }[]
  receipts: unknown[]
  createdThreads: number
  approvalReads: { threadId: string; turnId: string }[]
  approvalReadResults: unknown[]
  approvalResponses: ApprovalRespondParams[]
  approvalReceipts: unknown[]
  approvalReceiptReads: ApprovalTarget[]
  approvalReceiptResults: unknown[]
  summaryReads: TurnReadParams[]
  summaryResults: unknown[]
}

/** 两条产品入口都从独立 SQLite 连接核对原回执和审批门禁。 */
async function verifyBrowserAdmissionLedger(
  path: string,
  receipt: ReturnType<typeof TurnStartResultSchema.parse>,
  clientRequestId: string,
) {
  const { admission } = readPresetTurn(path, receipt.turnId)
  assert.deepEqual(admission.receipt, receipt)
  assert.equal(admission.request.clientRequestId, clientRequestId)
  assert.match(admission.browserGrantFingerprint ?? '', /^[a-f0-9]{64}$/)
  using db = new Database(path, { readonly: true })
  const approval = db.query(`SELECT a.approval_id
    FROM harness_tool_approvals a JOIN harness_tool_invocations i USING(invocation_id)
    WHERE i.turn_id = ? AND a.decision_json IS NULL`)
  await waitFor(async () => approval.get(receipt.turnId) ?? undefined, 8_000)
  assert.deepEqual(db.query('SELECT count(*) AS n FROM harness_turns').get(), {
    n: 1,
  })
  assert.deepEqual(
    db.query('SELECT count(*) AS n FROM harness_delegations').get(),
    { n: 0 },
  )
  assert.deepEqual(
    db
      .query(
        'SELECT count(*) AS n FROM harness_tool_invocations WHERE dispatch_claimed = 1',
      )
      .get(),
    { n: 0 },
  )
  return admission
}

/** 对照原决定核对拒绝结算，或沿唯一委派边核对 Chromium AX 输出。 */
async function verifyBrowserApprovalLedger(
  path: string,
  answer: ApprovalRespondParams,
  snapshotLimit: boolean,
) {
  using db = new Database(path, { readonly: true })
  const settled = db.query<{ status: string }, [string]>(
    "SELECT status FROM harness_turns WHERE turn_id = ? AND status IN ('completed','failed','cancelled','interrupted')",
  )
  assert.deepEqual(
    await waitFor(async () => settled.get(answer.turnId) ?? undefined, 8_000),
    { status: 'completed' },
  )
  const decisions = db
    .query<
      {
        request_json: string
        decision_json: string
        consumption_id: string | null
      },
      []
    >(
      'SELECT request_json, decision_json, consumption_id FROM harness_tool_approvals WHERE decision_json IS NOT NULL',
    )
    .all()
  assert.equal(decisions.length, 1)
  const [decision] = decisions
  assert(decision)
  const pending = PendingApprovalSchema.parse(JSON.parse(decision.request_json))
  const receipt = ApprovalRespondResultSchema.parse(
    JSON.parse(decision.decision_json),
  )
  const { threadId, turnId, approvalId, invocationId } = pending
  const target = {
    threadId,
    turnId,
    approvalId,
    invocationId,
  }
  assert.deepEqual(answer, { ...target, decision: receipt.decision })
  assert(matchesApprovalTarget(receipt, target))
  assert.deepEqual(
    db
      .query(`SELECT seq FROM harness_events WHERE thread_id = ?
      AND json_extract(event_json, '$.type') = 'approval/decided'`)
      .all(threadId),
    [{ seq: receipt.decidedSeq }],
  )
  const children = db
    .query<{ child_turn_id: string; parent_invocation_id: string }, []>(
      'SELECT child_turn_id, parent_invocation_id FROM harness_delegations',
    )
    .all()
  if (answer.decision === 'reject') {
    assert.equal(decision.consumption_id, null)
    assert.equal(children.length, 0)
    assert.deepEqual(
      db.query('SELECT count(*) AS n FROM harness_turns').get(),
      {
        n: 1,
      },
    )
    assert.deepEqual(
      db
        .query(`SELECT dispatch_claimed,
        json_extract(snapshot_json, '$.error.code') AS error
        FROM harness_tool_invocations WHERE invocation_id = ?`)
        .get(invocationId),
      { dispatch_claimed: 0, error: 'approval-rejected' },
    )
    assert.deepEqual(readPresetTurn(path, turnId).dispatches, [])
    return receipt
  }
  assert(decision.consumption_id)
  assert.equal(children.length, 1)
  const child = children[0]
  assert.equal(child?.parent_invocation_id, invocationId)
  assert(child)
  assert.deepEqual(readPresetTurn(path, turnId).dispatches, ['delegate_agent'])
  assert.deepEqual(readPresetTurn(path, child.child_turn_id).dispatches, [
    'snapshot',
  ])
  const output = db
    .query<
      { text: string | null; status: string; error: string | null },
      [string]
    >(`
    SELECT json_extract(snapshot_json, '$.output.value.text') AS text,
           json_extract(snapshot_json, '$.status') AS status,
           json_extract(snapshot_json, '$.error.code') AS error
    FROM harness_tool_invocations WHERE turn_id = ?
      AND dispatch_claimed = 1 AND json_extract(snapshot_json, '$.tool.toolName') = 'snapshot'
  `)
    .get(child.child_turn_id)
  if (snapshotLimit) {
    assert.deepEqual(output, {
      text: null,
      status: 'failed',
      error: 'browser-snapshot-failed',
    })
  } else {
    assert(output?.status === 'succeeded')
    assert(output.text?.includes(marker))
  }
  return receipt
}

/** 正文内容以原根 Item 为准，对照发送记录核对断线后只读重查。 */
async function verifyBrowserSummaryCard(
  evaluate: EvaluateExtension,
  until: (expression: string) => Promise<unknown>,
  root: string,
  path: string,
  target: TurnReadParams,
  hasSummary: boolean,
  evidence: () => Promise<BrowserCardEvidence>,
) {
  const original = readPresetSummary(path, target.threadId, target.turnId)
  assert(original)
  assert.equal(original.text, browserPresetRootSummary)
  const button = `Array.from(${root}.querySelectorAll('button'))
    .find(button => button.textContent === '查看摘要')`
  async function request(expected: string, reads: number) {
    await until(`(${button})?.disabled === false`)
    await evaluate(
      `(() => { const read = ${button}; read.click(); read.click(); })()`,
    )
    await until(`harnessBrowserCard.evidence().summaryReads.length === ${reads}
      && (${button})?.disabled === false
      && ${root}.textContent.includes(${JSON.stringify(expected)})`)
  }
  if (hasSummary) {
    await evaluate('harnessBrowserCard.dropNextReceipt()')
    await request('暂时无法读取原网页摘要。', 1)
    assert.equal(
      await evaluate(
        `${root}.textContent.includes(${JSON.stringify(original.text)})`,
      ),
      false,
    )
    await request(original.text, 2)
    await request(original.text, 3)
  } else {
    await request('本次任务暂无网页摘要。', 1)
  }
  const { summaryReads, summaryResults } = await evidence()
  const reads = hasSummary ? 3 : 1
  assert.deepEqual(
    summaryReads,
    Array.from({ length: reads }, () => target),
  )
  assert.deepEqual(
    summaryResults.map((result) =>
      BrowserTurnResultReadResultSchema.parse(result),
    ),
    Array.from({ length: reads }, () => ({
      summary: hasSummary ? original : null,
    })),
  )
  for (const excluded of [browserPresetChildSummary, marker]) {
    assert.equal(
      await evaluate(
        `${root}.textContent.includes(${JSON.stringify(excluded)})`,
      ),
      false,
    )
  }
  console.log(
    `Signed Browser summary PASS (${hasSummary ? 'original root Item and receipt retry' : 'no eligible snapshot'})`,
  )
}

async function verifyBrowserApprovalCard(
  evaluate: EvaluateExtension,
  until: (expression: string) => Promise<unknown>,
  root: string,
  path: string,
  {
    mode,
    revokeTab,
    readStatus,
  }: {
    mode: BrowserApprovalCardMode
    revokeTab: () => Promise<void>
    readStatus: (expected: string, reads: number) => Promise<void>
  },
  evidence: () => Promise<BrowserCardEvidence>,
) {
  const dropReceipt =
    mode === 'drop-approval-receipt' || mode === 'drop-rejection-receipt'
  const withoutDecision = mode === 'approval-without-decision'
  const unconfirmed = dropReceipt || withoutDecision
  const rejecting = mode === 'reject' || mode === 'drop-rejection-receipt'
  const snapshotLimit = mode === 'snapshot-limit'
  const recordedLabel = rejecting ? '原审批已记录拒绝' : '已记录批准'
  const unconfirmedLabel = rejecting ? '拒绝结果未确认' : '批准结果未确认'
  const approve = `Array.from(${root}.querySelectorAll('button'))
    .find(button => button.textContent === '批准一次')`
  const reject = `Array.from(${root}.querySelectorAll('button'))
    .find(button => button.textContent === '拒绝')`
  await until(
    `(${approve})?.disabled === false && (${reject})?.disabled === false`,
  )
  if (dropReceipt) await evaluate('harnessBrowserCard.dropNextReceipt()')
  if (withoutDecision)
    await evaluate('harnessBrowserCard.dropNextApprovalSend()')
  // 同一任务内连点两个选项，只有首次选择可以写入。
  await evaluate(`(() => {
    const button = ${rejecting ? reject : approve};
    const opposite = ${rejecting ? approve : reject};
    button.click();
    button.click();
    opposite.click();
  })()`)
  await until(
    `${root}.textContent.includes(${JSON.stringify(
      unconfirmed ? unconfirmedLabel : recordedLabel,
    )})`,
  )
  const {
    approvalResponses,
    approvalReceipts,
    approvalReceiptReads,
    receipts,
    starts,
  } = await evidence()
  assert.equal(approvalResponses.length, 1)
  assert.equal(approvalReceipts.length, withoutDecision ? 0 : 1)
  assert.deepEqual(approvalReceiptReads, [])
  const answer = approvalResponses[0]
  assert(answer)
  const { decision, ...target } = answer
  assert.equal(decision, rejecting ? 'reject' : 'approve_once')
  const check = `Array.from(${root}.querySelectorAll('button'))
    .find(button => button.textContent === '核对审批回执')`
  async function checkReceipt(expected: string, reads: number) {
    await until(`(${check})?.disabled === false`)
    await evaluate(
      `(() => { const button = ${check}; button.click(); button.click(); })()`,
    )
    await until(`harnessBrowserCard.evidence().approvalReceiptReads.length === ${reads}
      && ${root}.textContent.includes(${JSON.stringify(expected)})`)
  }
  if (unconfirmed) {
    assert.equal(
      await evaluate(
        `${root}.textContent.includes(${JSON.stringify(recordedLabel)})`,
      ),
      false,
    )
  }
  if (withoutDecision) {
    await revokeTab()
    await readStatus('原任务状态 · 运行中', 2)
    await checkReceipt('当前尚未查到持久决定', 1)
    await checkReceipt('当前尚未查到持久决定', 2)
    const checked = await evidence()
    assert.deepEqual(checked.approvalReceiptReads, [target, target])
    assert.deepEqual(checked.approvalReceiptResults, [
      { receipt: null },
      { receipt: null },
    ])
    assert.equal(checked.approvalResponses.length, 1)
    assert.equal(
      await evaluate(`${root}.textContent.includes('批准结果未确认')`),
      true,
    )
    assert.equal(await evaluate(`(${approve}) === undefined`), true)
    assert.equal(await evaluate(`(${reject}) === undefined`), true)
    const start = starts[0]
    assert(start)
    await verifyBrowserAdmissionLedger(
      path,
      TurnStartResultSchema.parse(receipts[0]),
      start.clientRequestId,
    )
    console.log(
      'Signed Browser approval lookup PASS (no decision): original target retained, zero dispatch',
    )
    return
  }
  const recorded = await verifyBrowserApprovalLedger(
    path,
    answer,
    snapshotLimit,
  )
  assert.deepEqual(approvalReceipts[0], recorded)
  const receiptText = `${recordedLabel}（审批记录序号 ${recorded.decidedSeq}）`
  if (dropReceipt) await revokeTab()
  await readStatus('原任务状态 · 已完成', 2)
  if (dropReceipt) {
    assert.equal(
      await evaluate(
        `${root}.textContent.includes(${JSON.stringify(unconfirmedLabel)})`,
      ),
      true,
    )
    await checkReceipt(receiptText, 1)
    const checked = await evidence()
    assert.deepEqual(checked.approvalReceiptReads, [target])
    assert.deepEqual(checked.approvalReceiptResults, [{ receipt: recorded }])
  }
  if (mode === 'approve') {
    // 已显示的终态和审批回执在刷新断线后仍留在原页面。
    await evaluate('harnessBrowserCard.dropNextReceipt()')
    await readStatus('暂时无法查询原任务状态。', 3)
    assert.equal(
      await evaluate(`${root}.textContent.includes('原任务状态 · 已完成')
        && ${root}.textContent.includes(${JSON.stringify(receiptText)})`),
      true,
    )
    await readStatus('原任务状态 · 已完成', 4)
  }
  const { approvalReadResults } = await evidence()
  const terminal = BrowserTurnApprovalReadResultSchema.parse(
    approvalReadResults[1],
  )
  using db = new Database(path, { readonly: true })
  const row = db
    .query<{ turn_json: string; through_seq: number }, [string, string]>(
      `SELECT u.turn_json, t.through_seq FROM harness_turns u
       JOIN harness_threads t USING(profile_id, thread_id)
       WHERE u.thread_id = ? AND u.turn_id = ?`,
    )
    .get(answer.threadId, answer.turnId)
  assert(row)
  assert.deepEqual(terminal, {
    snapshot: { turn: JSON.parse(row.turn_json), throughSeq: row.through_seq },
    pendingApproval: null,
  })
  assert.equal(terminal.snapshot.turn.status, 'completed')
  await verifyBrowserSummaryCard(
    evaluate,
    until,
    root,
    path,
    { threadId: answer.threadId, turnId: answer.turnId },
    !rejecting && !snapshotLimit,
    evidence,
  )
  assert.deepEqual(
    await verifyBrowserApprovalLedger(path, answer, snapshotLimit),
    recorded,
  )
  assert.equal(
    await evaluate(
      `${root}.textContent.includes(${JSON.stringify(receiptText)})`,
    ),
    true,
  )
  assert.equal(await evaluate(`(${check}) === undefined`), true)
  assert.equal(await evaluate(`(${approve}) === undefined`), true)
  assert.equal(await evaluate(`(${reject}) === undefined`), true)
  console.log(
    `Signed Browser ${decision} PASS (${mode}): original decision and AX ledger`,
  )
}

/** 点击真实卡片，将原 Tab、页面状态和 SQLite 回执对在一起。 */
async function verifyBrowserTurnCard(
  evaluate: EvaluateExtension,
  pageUrl: string,
  path: string,
  mode: BrowserTurnCardMode,
) {
  const bundle = await Bun.build({
    entrypoints: [
      join(
        import.meta.dir,
        '../../../../../apps/app/screens/mcp-settings/HarnessBrowserTurnCard.probe.tsx',
      ),
    ],
    format: 'iife',
    target: 'browser',
  })
  assert(bundle.success && bundle.outputs[0])
  await evaluate(`${await bundle.outputs[0].text()}\n;void 0`)
  const root = "document.getElementById('harness-browser-card-probe')"
  const field = `${root}.querySelector('select')`
  const submit = `Array.from(${root}.querySelectorAll('button'))
    .find(button => button.textContent === '授权并提交网页摘要')`
  const readApproval = `Array.from(${root}.querySelectorAll('button'))
    .find(button => button.textContent === '查看任务状态')`
  const target = await evaluate('harnessSelectedSnapshotTab')
  assert(typeof target === 'number')
  function until(expression: string) {
    return waitFor(
      async () => (await evaluate(expression)) === true || undefined,
      8_000,
    )
  }
  async function readStatus(expected: string, reads: number) {
    await until(`(${readApproval})?.disabled === false`)
    await evaluate(
      `(() => { const button = ${readApproval}; button.click(); button.click(); })()`,
    )
    await until(`harnessBrowserCard.evidence().approvalReads.length === ${reads}
      && (${readApproval})?.disabled === false
      && ${root}.textContent.includes(${JSON.stringify(expected)})`)
  }
  async function select(tab: number) {
    await until(
      `Array.from(${field}?.options ?? []).some(option => option.value === '${tab}')`,
    )
    await evaluate(`(() => {
      const select = ${field};
      select.value = '${tab}';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await until(`${submit}?.disabled === false`)
  }
  async function openOther() {
    const url = new URL('/replacement', pageUrl).href
    const tab = await evaluate(
      `chrome.tabs.create({url: ${JSON.stringify(url)}, active: false}).then(tab => tab.id)`,
    )
    assert(typeof tab === 'number' && tab !== target)
    return tab
  }
  function evidence() {
    return evaluate(
      'harnessBrowserCard.evidence()',
    ) as Promise<BrowserCardEvidence>
  }
  const closed = await openOther()
  await until(`${submit}?.disabled === true`)
  await select(closed)
  await evaluate(`chrome.tabs.remove(${closed})`)
  await until(`${field}?.value === '' && ${submit}?.disabled === true`)
  assert.deepEqual(await evidence(), {
    grants: [],
    starts: [],
    receipts: [],
    createdThreads: 0,
    approvalReads: [],
    approvalReadResults: [],
    approvalResponses: [],
    approvalReceipts: [],
    approvalReceiptReads: [],
    approvalReceiptResults: [],
    summaryReads: [],
    summaryResults: [],
  })

  if (mode === 'receipt') {
    await select(target)
    await evaluate(
      `harnessBrowserCard.holdNextGrant(); (${submit}).click()`,
      1500,
      true,
    )
    await until('harnessBrowserCard.grantHeld === true')
    await evaluate(
      'harnessBrowserCard.unmount(); harnessBrowserCard.releaseGrant()',
    )
    await evaluate('harnessBrowserCard.mount()')
    await until(`${submit}?.disabled === true`)
    const abandoned = await evidence()
    assert.deepEqual(
      abandoned.grants.map(({ tabId }) => tabId),
      [target],
    )
    assert.equal(abandoned.createdThreads, 0)
    assert.deepEqual(abandoned.starts, [])
  }

  const other = await openOther()
  await select(target)
  assert.equal(
    await evaluate(
      `chrome.tabs.update(${other}, {active: true}).then(tab => tab.active)`,
    ),
    true,
  )
  if (mode === 'drop-receipt')
    await evaluate('harnessBrowserCard.dropNextReceipt()')
  await evaluate(
    `(() => {
    const button = ${submit};
    button.click();
    button.click();
  })()`,
    1500,
    true,
  )
  await until(
    `${root}.querySelector('[role="status"]')?.textContent.includes(${JSON.stringify(
      mode === 'drop-receipt' ? '接纳未确认' : '已接纳',
    )})`,
  )
  const { grants, starts, receipts, createdThreads } = await evidence()
  assert.deepEqual(
    grants.map(({ tabId }) => tabId),
    mode === 'receipt' ? [target, target] : [target],
  )
  assert.equal(createdThreads, 1)
  assert.equal(starts.length, 1)
  assert.equal(receipts.length, 1)
  const original = starts[0]
  assert(original && original.grantId === grants.at(-1)?.grantId)
  const receipt = TurnStartResultSchema.parse(receipts[0])
  assert.equal(receipt.threadId, original.threadId)
  const admission = await verifyBrowserAdmissionLedger(
    path,
    receipt,
    original.clientRequestId,
  )
  assert.equal(
    admission.browserGrantFingerprint,
    createHash('sha256')
      .update('browseros-browser-grant:v1\n')
      .update(original.grantId)
      .digest('hex'),
  )
  if (mode !== 'drop-receipt') {
    assert.equal(
      await evaluate(`${root}.querySelector('code')?.textContent`),
      receipt.turnId,
    )
    await readStatus('原任务状态 · 运行中', 1)
    await until(
      `['确认本次 Browser 委派', '委派一次浏览器任务', '读取当前已授予的 Tab', '有效期至']
        .every(text => ${root}.textContent.includes(text))`,
    )
    const initial = BrowserTurnApprovalReadResultSchema.parse(
      (await evidence()).approvalReadResults[0],
    )
    assert.equal(initial.snapshot.turn.status, 'running')
    assert.equal(initial.snapshot.turn.acceptedSeq, receipt.acceptedSeq)
    assert.equal(initial.snapshot.turn.turnId, receipt.turnId)
    const revokeTab = async () => {
      const url = new URL('/replacement', pageUrl).href
      await evaluate(
        `chrome.tabs.update(${target}, {url: ${JSON.stringify(url)}}).then(() => true)`,
      )
      await until(
        `chrome.tabs.get(${target}).then(tab => tab.url === ${JSON.stringify(url)} && tab.status === 'complete')`,
      )
    }
    if (mode !== 'receipt') {
      await verifyBrowserApprovalCard(
        evaluate,
        until,
        root,
        path,
        { mode, revokeTab, readStatus },
        evidence,
      )
      const afterApproval = await evidence()
      assert.deepEqual(
        afterApproval.approvalReads,
        Array.from({ length: mode === 'approve' ? 4 : 2 }, () => ({
          threadId: receipt.threadId,
          turnId: receipt.turnId,
        })),
      )
      assert.equal(afterApproval.approvalResponses.length, 1)
      assert.equal(afterApproval.starts.length, 1)
      assert.equal(afterApproval.grants.length, grants.length)
      return
    }
    await revokeTab()
    await readStatus('当前没有待审批的浏览器委派。', 2)
    assert.equal(
      await evaluate(`${root}.querySelector('code')?.textContent`),
      receipt.turnId,
    )
    assert.equal(
      await evaluate(`${root}.textContent.includes('确认本次 Browser 委派')`),
      false,
    )
    await verifyBrowserAdmissionLedger(path, receipt, original.clientRequestId)
    const originalTarget = {
      threadId: receipt.threadId,
      turnId: receipt.turnId,
    }
    const afterRead = await evidence()
    assert.deepEqual(afterRead.approvalReads, [originalTarget, originalTarget])
    assert.deepEqual(
      BrowserTurnApprovalReadResultSchema.parse(
        afterRead.approvalReadResults[1],
      ).pendingApproval,
      null,
    )
    assert.deepEqual(afterRead.approvalResponses, [])
    assert.equal(afterRead.starts.length, 1)
    assert.equal(afterRead.grants.length, grants.length)
    console.log(
      'Signed Browser approval read PASS: original Turn, fresh ticket, navigation removes pending approval',
    )
  } else {
    assert.equal(await evaluate(`${root}.querySelector('code') === null`), true)
    assert.equal(await evaluate(`${submit}?.disabled`), true)
    assert.equal((await evidence()).starts.length, 1)
    assert.equal(await evaluate(`(${readApproval}) === undefined`), true)
    assert.deepEqual((await evidence()).approvalReads, [])
  }
  console.log(
    `Signed Browser Turn card PASS (${mode}): selected Tab, one admission, approval pending`,
  )
}

/** 直接从已安装的签名页核对手势、主文档和 Host 授予回执。 */
async function verifySignedSnapshotGrant(
  evaluate: (
    expression: string,
    timeout?: number,
    userGesture?: boolean,
  ) => Promise<unknown>,
  { pageUrl, delayReceipt }: SignedSnapshotGrantProbe,
  {
    profile,
    sqlitePath,
    hostEpoch,
  }: { profile: string; sqlitePath: string; hostEpoch: string },
) {
  await evaluate(
    `(async () => {
    const selected = (await chrome.tabs.query({})).find(tab => tab.url === ${JSON.stringify(pageUrl)});
    const sender = await chrome.tabs.getCurrent();
    if (!selected?.id || !sender?.id || typeof chrome.browserOS.grantHarnessBrowserSnapshot !== 'function')
      throw new Error('Missing signed snapshot API or selected Tab');
    globalThis.harnessRequestSnapshotGrant = (tabId) => new Promise(resolve => {
      chrome.browserOS.grantHarnessBrowserSnapshot(tabId, grant => {
        resolve({grant, error: chrome.runtime.lastError?.message});
      });
    });
    globalThis.harnessSelectedSnapshotTab = selected.id;
    globalThis.harnessSnapshotSenderTab = sender.id;
  })()`,
    6000,
  )
  const request = 'harnessRequestSnapshotGrant(harnessSelectedSnapshotTab)'
  const unavailable = { error: 'Harness browser snapshot grant is unavailable' }
  assert.deepEqual(await evaluate(request, 6000, false), unavailable)
  assert.deepEqual(
    await evaluate(
      'harnessRequestSnapshotGrant(harnessSnapshotSenderTab)',
      6000,
      true,
    ),
    unavailable,
  )
  if (delayReceipt) {
    const started = performance.now()
    const original = evaluate(request, 6000, true)
    void original.catch(() => {})
    const marker = `${sqlitePath}.grant-held`
    const release = `${sqlitePath}.grant-release`
    let replacement: ReturnType<typeof evaluate>
    let oldId: string
    try {
      await Promise.race([
        waitFor(
          async () => (await Bun.file(marker).exists()) || undefined,
          2500,
        ),
        original.then((result) => {
          throw new Error(
            `Grant settled before receipt gate: ${JSON.stringify(result)}`,
          )
        }),
      ])
      oldId = await Bun.file(marker).text()
      const navigation = await navigateProbe(profile, pageUrl)
      try {
        assert.deepEqual(await original, unavailable)
        assert(
          performance.now() - started < 2900,
          'Grant failed after the expected navigation window',
        )
      } finally {
        navigation.close()
      }
      replacement = evaluate(request, 6000, true)
      void replacement.catch(() => {})
    } finally {
      await Bun.write(release, '')
    }
    assert.notEqual(readSignedGrant(await replacement, hostEpoch), oldId)
    console.log(
      'Signed extension grant race PASS: navigation before receipt rejected the old document, late receipt did not commit a replacement',
    )
    return
  }
  const first = readSignedGrant(await evaluate(request, 6000, true), hostEpoch)
  const second = readSignedGrant(await evaluate(request, 6000, true), hostEpoch)
  assert.notEqual(first, second)
  console.log(
    'Signed extension snapshot grant PASS: gesture and document required, two distinct Host receipts',
  )
}

function readSignedGrant(raw: unknown, hostEpoch: string) {
  const result = raw as { grant?: object }
  assert.deepEqual(Object.keys(result), ['grant'])
  const grant = NativeBrowserGrantReceiptSchema.parse({
    ...result.grant,
    hostEpoch,
  })
  assert(grant.expiresAt > Date.now() && grant.expiresAt <= Date.now() + 30_000)
  return grant.grantId
}

type StartupProfileGrants = { ticket: string; grantId: string }

const legacyEndpointPrefs = {
  cdp_port: 14941,
  mcp_port: 14942,
  proxy_port: 14943,
  proxy_https_port: 14944,
  server_port: 14942,
  restart_requested: false,
  allow_remote_in_mcp: false,
}

/** 固定扩展命令的产品边界与传统模式对照，状态从实际窗口和标签页读取。 */
async function verifyLegacyBrowserCommands(
  profile: string,
  evaluate: EvaluateExtension,
  mode: 'native' | 'legacy',
  pageTargetId: string,
) {
  const socket = await openBrowserDevToolsSocket(profile)
  const request = createDevToolsRequest(socket)
  try {
    const version = await request<{ product: string }>('Browser.getVersion')
    assert.equal(version.error, undefined)
    assert(version.result?.product)

    const state = () =>
      evaluate(`chrome.windows.getAll({populate: true}).then(windows =>
      windows.map(({id, focused, state, tabs}) => ({
        id, focused, state,
        tabs: tabs?.map(({id, index, active, pinned, groupId}) => ({
          id, index, active, pinned, groupId,
        })),
      })))`)
    const before = await state()
    if (mode === 'legacy') {
      const tabs = await request<{ tabs: object[] }>('Browser.getTabs')
      assert.equal(tabs.error, undefined)
      assert(tabs.result?.tabs.length)
      const created = await request<{ tab: { tabId: number } }>(
        'Browser.createTab',
        { url: 'about:blank' },
      )
      assert.equal(created.error, undefined)
      assert(typeof created.result?.tab.tabId === 'number')
      const closed = await request('Browser.closeTab', {
        tabId: created.result.tab.tabId,
      })
      assert.equal(closed.error, undefined)
      assert.deepEqual(closed.result, {})
      await waitFor(
        async () =>
          JSON.stringify(await state()) === JSON.stringify(before) || undefined,
        5000,
      )
      return
    }

    const current = (await evaluate('chrome.tabs.getCurrent()')) as {
      id: number
      windowId: number
    }
    assert(Number.isInteger(current.id) && Number.isInteger(current.windowId))
    const { id: tabId, windowId } = current
    const tab = { tabId }
    const window = { windowId }
    const group = { groupId: 'pr15-59-fixture-group' }
    const tabIds = [tabId]
    const commands: ReadonlyArray<readonly [string, object?]> = [
      ['activateTab', tab],
      ['activateWindow', window],
      ['addTabsToGroup', { ...group, tabIds }],
      ['closeTab', tab],
      ['closeTabGroup', group],
      ['closeWindow', window],
      ['createTab', { ...window, url: 'about:blank' }],
      ['createTabGroup', { tabIds }],
      ['createWindow', { url: 'about:blank' }],
      ['duplicateTab', tab],
      ['getActiveTab', window],
      ['getActiveWindow'],
      ['getTabForTarget'],
      ['getTabGroups', window],
      ['getTabInfo', tab],
      ['getTabs', window],
      ['getTargetForTab', tab],
      ['getWindows'],
      ['moveTab', { ...tab, ...window, index: 0 }],
      ['moveTabGroup', { ...group, ...window, index: 0 }],
      ['pinTab', tab],
      ['removeTabsFromGroup', { tabIds }],
      ['setWindowVisibility', { ...window, visible: false }],
      ['showTab', tab],
      ['unpinTab', tab],
      ['updateTabGroup', { ...group, title: 'Fixture' }],
    ]
    const denied = {
      code: -32000,
      message: 'BrowserOS Browser commands are unavailable in Native mode',
    }
    for (const [name, params] of commands) {
      const method = `Browser.${name}`
      const response = await request(method, params)
      assert.deepEqual(response.error, denied, method)
      assert.equal(response.result, undefined, method)
    }
    // 使用浏览器创建签名页时返回的目标 ID，避免按会变化的 URL 查找。
    const attached = await request<{ sessionId: string }>(
      'Target.attachToTarget',
      { targetId: pageTargetId, flatten: true },
    )
    assert.equal(attached.error, undefined)
    const sessionId = attached.result?.sessionId
    assert(sessionId)
    try {
      const response = await request('Browser.getTabInfo', tab, sessionId)
      assert.deepEqual(response.error, denied)
      assert.equal(response.result, undefined)
    } finally {
      const detached = await request('Target.detachFromTarget', { sessionId })
      assert.equal(detached.error, undefined)
    }
    assert.deepEqual(await state(), before)
  } finally {
    socket.close()
  }
}

type DevToolsRequest = ReturnType<typeof createDevToolsRequest>

/** 在同一含绑定的发行产物上，以真实签名页和合成凭据核对旧入口。 */
async function verifyLegacyTemporaryCredentials(
  profile: string,
  evaluate: EvaluateExtension,
  mode: 'native' | 'legacy',
  enabled: boolean | undefined,
) {
  if (!enabled) return
  const skillId = 'trigger-finance-audit'
  const account = 'pr15-63-fixture-account'
  const password = 'pr15-63-fixture-password'

  async function call(method: string, ...parameters: string[]) {
    return (await evaluate(`new Promise(resolve => {
      const api = chrome.browserOS
      api[${JSON.stringify(method)}](...${JSON.stringify(parameters)}, value => {
        resolve({ value, error: chrome.runtime.lastError?.message })
      })
    })`)) as { value?: unknown; error?: string }
  }

  if (mode === 'native') {
    const conversationId = crypto.randomUUID()
    const requestId = crypto.randomUUID()
    const commands = [
      ['getTemporaryCredentialContext'],
      ['getTemporaryCredentialRequest', conversationId],
      ['submitTemporaryCredentials', requestId, account, password],
      ['provideTemporaryCredentials', skillId, account, password],
      ['cancelTemporaryCredentialRequest', requestId],
      ['clearTemporaryCredentials', conversationId],
    ] as const
    for (const [method, ...params] of commands) {
      const response = await call(method, ...params)
      assert.equal(
        response.error,
        'Temporary credentials are unavailable in Native mode',
        method,
      )
      assert.equal(response.value, undefined, method)
    }
    return
  }

  const context = await call('getTemporaryCredentialContext')
  assert.equal(context.error, undefined)
  assert(typeof context.value === 'string' && context.value.length > 0)
  const binding = { credentialContextId: context.value }
  const socket = await openBrowserDevToolsSocket(profile)
  const request = createDevToolsRequest(socket)
  async function describeRequest(requestId: string) {
    const result = await request<{ status: string; credentialRef?: string }>(
      'Python.getCredentialRequest',
      { ...binding, requestId },
    )
    assert.equal(result.error, undefined)
    assert(result.result)
    return result.result
  }
  async function openPending(conversationId: string, replace = false) {
    const result = await request<{ requestId: string; status: string }>(
      'Python.requestCredentials',
      { ...binding, conversationId, skillId, replace },
    )
    assert.equal(result.error, undefined)
    assert.equal(result.result?.status, 'pending')
    assert(result.result.requestId)
    return result.result.requestId
  }

  try {
    const conversationId = crypto.randomUUID()
    const requestId = await openPending(conversationId)
    const pending = await call('getTemporaryCredentialRequest', conversationId)
    assert.equal(pending.error, undefined)
    assert.equal(
      (pending.value as { requestId?: string })?.requestId,
      requestId,
    )
    assert.deepEqual(
      await call('submitTemporaryCredentials', requestId, account, password),
      { value: true },
    )
    const submitted = await describeRequest(requestId)
    assert.equal(submitted.status, 'ready')
    assert(submitted.credentialRef)

    const cancel = await openPending(crypto.randomUUID(), true)
    assert.deepEqual(await call('cancelTemporaryCredentialRequest', cancel), {
      value: true,
    })
    assert.equal((await describeRequest(cancel)).status, 'cancelled')

    const clear = crypto.randomUUID()
    const cleared = await openPending(clear)
    assert.deepEqual(await call('clearTemporaryCredentials', clear), {
      value: true,
    })
    assert.equal((await describeRequest(cleared)).status, 'expired')

    assert.deepEqual(
      await call('provideTemporaryCredentials', skillId, account, password),
      { value: true },
    )
    const provided = await request<{ status: string; credentialRef?: string }>(
      'Python.requestCredentials',
      {
        ...binding,
        conversationId: crypto.randomUUID(),
        skillId,
        reuseOnly: true,
      },
    )
    assert.equal(provided.error, undefined)
    assert.equal(provided.result?.status, 'ready')
    assert(provided.result.credentialRef)
  } finally {
    socket.close()
  }
}

/** 同一发行产物的传统模式须先证明 Python 域确实注册。 */
async function verifyLegacyPythonDomain(
  profile: string,
  mode: 'native' | 'legacy',
) {
  const socket = await openBrowserDevToolsSocket(profile)
  const request = createDevToolsRequest(socket)
  const execution = { executionId: 'pr15-62-missing-execution' }
  const context = { credentialContextId: 'pr15-62-fixture-context' }
  const conversation = {
    ...context,
    conversationId: 'pr15-62-fixture-conversation',
  }
  const credentialRequest = { ...context, requestId: 'pr15-62-fixture-request' }
  try {
    if (mode === 'legacy') {
      const result = await request('Python.getResult', execution)
      assert.deepEqual(result.error, {
        code: -32602,
        message: 'Unknown Python executionId',
      })
      const terminated = await request('Python.terminate', execution)
      assert.equal(terminated.error, undefined)
      return
    }

    const commands: ReadonlyArray<readonly [string, object]> = [
      [
        'Python.start',
        {
          ...execution,
          scriptPath: join(profile, 'missing.py'),
          skillDirectory: profile,
          arguments: [],
        },
      ],
      ['Python.getResult', execution],
      ['Python.terminate', execution],
      [
        'Python.requestCredentials',
        { ...conversation, skillId: 'pr15-62-fixture-skill', reuseOnly: true },
      ],
      ['Python.getCredentialRequest', credentialRequest],
      ['Python.cancelCredentialRequest', credentialRequest],
      ['Python.clearConversationCredentials', conversation],
    ]
    for (const [method, params] of commands) {
      const response = await request(method, params)
      assert.equal(response.error?.code, -32601, method)
      assert.equal(response.result, undefined, method)
    }
  } finally {
    socket.close()
  }
}

async function openProfileFixtureTab(request: DevToolsRequest, url: string) {
  const target = await request<{ targetId: string }>('Target.createTarget', {
    url,
  })
  assert.equal(target.error, undefined)
  assert(target.result?.targetId)
  return target.result.targetId
}

/** 先关闭夹具 Tab，避免后续 Chromium 启动恢复该访问。 */
async function closeProfileFixtureTab(
  request: DevToolsRequest,
  targetId: string,
) {
  const closed = await request<{ success: boolean }>('Target.closeTarget', {
    targetId,
  })
  assert.equal(closed.error, undefined)
  assert.equal(closed.result?.success, true)
  await waitFor(async () => {
    const targets = await request<{ targetInfos: { targetId: string }[] }>(
      'Target.getTargets',
    )
    assert.equal(targets.error, undefined)
    return (
      targets.result?.targetInfos.every(
        (target) => target.targetId !== targetId,
      ) || undefined
    )
  }, 5000)
}

type ProfileTargetInfo = {
  targetId: string
  type: string
  url: string
  attached: boolean
  tabId?: number
  windowId?: number
}

/** 用签名页独立取得实际 Tab／窗口 ID，核对同一 CDP 目标的查询和事件。 */
async function verifyLegacyTargetInfo(
  profile: string,
  evaluate: EvaluateExtension,
  mode: 'native' | 'legacy',
) {
  const url = 'data:text/html,pr15-61-target'
  const nextUrl = 'data:text/html,pr15-61-navigated'
  const socket = await openBrowserDevToolsSocket(profile)
  const request = createDevToolsRequest(socket)
  try {
    const targetId = await openProfileFixtureTab(request, url)
    const tab = await waitFor(async () => {
      const current = await evaluate(`chrome.tabs.query({}).then(tabs =>
        tabs.find(tab => tab.url === ${JSON.stringify(url)}))`)
      return current as { id: number; windowId: number } | undefined
    }, 5000)
    assert(Number.isInteger(tab.id) && Number.isInteger(tab.windowId))

    const notifications = new Map<
      string,
      { targetInfo: ProfileTargetInfo; sessionId?: string }
    >()
    socket.addEventListener('message', ({ data }: MessageEvent<string>) => {
      const { method, params } = JSON.parse(data)
      if (method && params?.targetInfo?.targetId === targetId) {
        notifications.set(method, params)
      }
    })

    function checkInfo(
      info: ProfileTargetInfo | undefined,
      currentUrl: string,
    ) {
      assert(info)
      assert.equal(info.targetId, targetId)
      assert.equal(info.type, 'page')
      assert.equal(info.url, currentUrl)
      assert.equal(typeof info.attached, 'boolean')
      if (mode === 'native') {
        assert.equal(Object.hasOwn(info, 'tabId'), false)
        assert.equal(Object.hasOwn(info, 'windowId'), false)
      } else {
        assert.equal(info.tabId, tab.id)
        assert.equal(info.windowId, tab.windowId)
      }
    }

    const targets = await request<{ targetInfos: ProfileTargetInfo[] }>(
      'Target.getTargets',
    )
    assert.equal(targets.error, undefined)
    checkInfo(
      targets.result?.targetInfos.find((info) => info.targetId === targetId),
      url,
    )
    const target = await request<{ targetInfo: ProfileTargetInfo }>(
      'Target.getTargetInfo',
      { targetId },
    )
    assert.equal(target.error, undefined)
    checkInfo(target.result?.targetInfo, url)

    const discovery = await request('Target.setDiscoverTargets', {
      discover: true,
    })
    assert.equal(discovery.error, undefined)
    const created = await waitFor(
      async () => notifications.get('Target.targetCreated'),
      5000,
    )
    checkInfo(created.targetInfo, url)

    const attached = await request<{ sessionId: string }>(
      'Target.attachToTarget',
      { targetId, flatten: true },
    )
    assert.equal(attached.error, undefined)
    const sessionId = attached.result?.sessionId
    assert(sessionId)
    const attachedEvent = await waitFor(
      async () => notifications.get('Target.attachedToTarget'),
      5000,
    )
    assert.equal(attachedEvent.sessionId, sessionId)
    checkInfo(attachedEvent.targetInfo, url)

    const navigation = await request<{ frameId: string; errorText?: string }>(
      'Page.navigate',
      { url: nextUrl },
      sessionId,
    )
    assert.equal(navigation.error, undefined)
    assert(navigation.result?.frameId)
    assert.equal(navigation.result.errorText, undefined)
    const changed = await waitFor(async () => {
      const info = notifications.get('Target.targetInfoChanged')?.targetInfo
      return info?.url === nextUrl ? info : undefined
    }, 5000)
    checkInfo(changed, nextUrl)

    const detached = await request('Target.detachFromTarget', { sessionId })
    assert.equal(detached.error, undefined)
    await closeProfileFixtureTab(request, targetId)
  } finally {
    socket.close()
  }
}

type LegacyBookmark = {
  id: string
  parentId?: string
  title: string
  url?: string
}
type LegacyVisit = { id: string; url: string; lastVisitTime: number }

const legacyBookmarkTitle = 'PR15-60 bookmark fixture'
const deniedBookmarkTitle = 'PR15-60 prohibited bookmark'

async function readFixtureVisit(request: DevToolsRequest, url: string) {
  const { error, result } = await request<{ entries: LegacyVisit[] }>(
    'History.search',
    { query: new URL(url).pathname },
  )
  assert.equal(error, undefined)
  return result?.entries.find((entry) => entry.url === url)
}

/** 在 Chromium 退出后回读原访问。History 库的微秒时间基于 Windows epoch。 */
function readPersistedFixtureVisits(path: string, url: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<
      { visitId: number; urlId: number; visitTime: number; visitCount: number },
      [string]
    >(`SELECT visits.id AS visitId, urls.id AS urlId,
        (visits.visit_time - 11644473600000000) / 1000.0 AS visitTime,
        urls.visit_count AS visitCount
      FROM visits JOIN urls ON visits.url = urls.id
      WHERE urls.url = ? ORDER BY visits.visit_time DESC, visits.id`)
    .all(url)
}

/** 用传统入口在临时 Profile 创建样本并取得浏览器实际分配的 ID。 */
async function seedLegacyProfileData(request: DevToolsRequest, url: string) {
  const visit = await waitFor(() => readFixtureVisit(request, url), 5000)
  const bookmark = await request<{ node: LegacyBookmark }>(
    'Bookmarks.createBookmark',
    { title: legacyBookmarkTitle, url },
  )
  const folder = await request<{ node: LegacyBookmark }>(
    'Bookmarks.createBookmark',
    { title: `${legacyBookmarkTitle} destination` },
  )
  assert.equal(bookmark.error, undefined)
  assert.equal(folder.error, undefined)
  assert(bookmark.result?.node.id)
  assert(folder.result?.node.id)
  return { visit, bookmark: bookmark.result.node, folder: folder.result.node }
}

type LegacyProfileFixture = Awaited<ReturnType<typeof seedLegacyProfileData>>

/** 核对根连接和同一 Profile 的 Tab 会话都没有这两个旧域。 */
async function verifyNativeLegacyProfileData(
  profile: string,
  { bookmark, folder, visit }: LegacyProfileFixture,
) {
  const socket = await openBrowserDevToolsSocket(profile)
  const request = createDevToolsRequest(socket)
  try {
    const targetId = await openProfileFixtureTab(request, 'about:blank')
    const attached = await request<{ sessionId: string }>(
      'Target.attachToTarget',
      { targetId, flatten: true },
    )
    assert.equal(attached.error, undefined)
    const sessionId = attached.result?.sessionId
    assert(sessionId)
    const commands: ReadonlyArray<readonly [string, object?]> = [
      ['Bookmarks.getBookmarks'],
      ['Bookmarks.searchBookmarks', { query: legacyBookmarkTitle }],
      [
        'Bookmarks.createBookmark',
        { title: deniedBookmarkTitle, url: visit.url },
      ],
      [
        'Bookmarks.updateBookmark',
        { id: bookmark.id, title: deniedBookmarkTitle },
      ],
      [
        'Bookmarks.moveBookmark',
        { id: bookmark.id, parentId: folder.id, index: 0 },
      ],
      ['Bookmarks.removeBookmark', { id: bookmark.id }],
      ['History.search', { query: new URL(visit.url).pathname }],
      ['History.getRecent', { maxResults: 5 }],
      ['History.deleteUrl', { url: visit.url }],
      [
        'History.deleteRange',
        {
          startTime: visit.lastVisitTime - 1,
          endTime: visit.lastVisitTime + 1,
        },
      ],
    ]
    const sessions: ReadonlyArray<string | undefined> = [undefined, sessionId]
    for (const [method, params] of commands) {
      for (const session of sessions) {
        const response = await request(method, params, session)
        assert.equal(response.error?.code, -32601, method)
        assert.equal(response.result, undefined, method)
      }
    }
    const detached = await request('Target.detachFromTarget', { sessionId })
    assert.equal(detached.error, undefined)
    await closeProfileFixtureTab(request, targetId)
  } finally {
    socket.close()
  }
}

/** 重启为传统模式后回读原样本，再验证旧的删除入口。 */
async function verifyLegacyProfileDataUnchanged(
  request: DevToolsRequest,
  { bookmark, visit }: LegacyProfileFixture,
) {
  const nodes = await waitFor(async () => {
    const response = await request<{ nodes: LegacyBookmark[] }>(
      'Bookmarks.getBookmarks',
    )
    if (response.error?.message === 'Bookmark model not loaded') return
    assert.equal(response.error, undefined)
    return response.result?.nodes
  }, 5000)
  assert.deepEqual(
    nodes.find((node) => node.id === bookmark.id),
    bookmark,
  )
  assert(!nodes.some((node) => node.title === deniedBookmarkTitle))
  assert.equal((await readFixtureVisit(request, visit.url))?.id, visit.id)
  assert.equal(
    (await request('Bookmarks.removeBookmark', { id: bookmark.id })).error,
    undefined,
  )
  assert.equal(
    (await request('History.deleteUrl', { url: visit.url })).error,
    undefined,
  )
  await waitFor(
    async () =>
      (await readFixtureVisit(request, visit.url)) ? undefined : true,
    5000,
  )
}

/** 签名页实际读写旧端口和控制键，区分 Native 门禁与传统启动。 */
async function verifyLegacyEndpointPreferences(
  evaluate: EvaluateExtension,
  mode: 'native' | 'legacy',
) {
  const names = Object.keys(legacyEndpointPrefs).map(
    (key) => `browseros.server.${key}`,
  )
  const result = await evaluate(`(async () => {
    const get = name => new Promise(resolve => chrome.browserOS.getPref(name, pref =>
      resolve({ value: pref?.value ?? null, error: chrome.runtime.lastError?.message ?? null })));
    const set = (name, value) => new Promise(resolve => chrome.browserOS.setPref(name, value, written =>
      resolve({ value: written ?? null, error: chrome.runtime.lastError?.message ?? null })));
    const names = ${JSON.stringify(names)};
    const reads = await Promise.all(names.map(get));
    if (${mode === 'native'}) {
      const values = ${JSON.stringify(Object.values(legacyEndpointPrefs))};
      const writes = await Promise.all(names.map((name, index) =>
        set(name, typeof values[index] === 'boolean' ? !values[index] : values[index] + 1)));
      return { reads, writes };
    }
    const proxyPort = 'browseros.server.proxy_port';
    const write = await set(proxyPort, ${legacyEndpointPrefs.proxy_port + 1});
    const updated = await get(proxyPort);
    return { reads, write, updated };
  })()`)
  if (mode === 'native') {
    const denied = names.map((name) => ({
      value: null,
      error: `Preference not found: ${name}`,
    }))
    assert.deepEqual(result, { reads: denied, writes: denied })
  } else {
    assert.deepEqual(result, {
      reads: Object.values(legacyEndpointPrefs).map((value) => ({
        value,
        error: null,
      })),
      write: { value: true, error: null },
      updated: { value: legacyEndpointPrefs.proxy_port + 1, error: null },
    })
  }
}

const collectionServicePref = 'browseros.collection_service.status'

function readCollectionServicePreference(evaluate: EvaluateExtension) {
  return evaluate(`new Promise(resolve => chrome.browserOS.getPref(
    ${JSON.stringify(collectionServicePref)}, pref =>
      resolve({ value: pref?.value ?? null, error: chrome.runtime.lastError?.message ?? null })))`) as Promise<{
    value: { state?: string; error?: string; pid?: number } | null
    error: string | null
  }>
}

/** 通过真实签名页核对 Native 关闭了旧管理器状态。 */
async function verifyNativeCollectionPreference(evaluate: EvaluateExtension) {
  assert.deepEqual(await readCollectionServicePreference(evaluate), {
    value: null,
    error: `Preference not found: ${collectionServicePref}`,
  })
}

/** 只核对固定 IPv4 回环端口的监听者，进程退出由单独的 PID 探测证明。 */
function collectionListenerPid() {
  const result = Bun.spawnSync(['netstat.exe', '-ano', '-p', 'tcp'], {
    windowsHide: true,
  })
  assert.equal(result.exitCode, 0, result.stderr.toString())
  const listeners = result.stdout
    .toString()
    .matchAll(
      /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0):27084\s+0\.0\.0\.0:0\s+\S+\s+(\d+)\s*$/gm,
    )
  const owners = new Set(Array.from(listeners, (match) => Number(match[1])))
  assert(owners.size <= 1, 'Collection service port has ambiguous ownership')
  return owners.values().next().value
}

/** 从真实签名页核对 Native 启动偏好门禁和普通偏好的往返。 */
async function verifyStartupProfilePreferences(
  evaluate: EvaluateExtension,
  collectionServiceProbe?: boolean,
) {
  if (collectionServiceProbe) await verifyNativeCollectionPreference(evaluate)
  const result = (await evaluate(`(async () => {
    const get = name => new Promise(resolve => chrome.browserOS.getPref(name, pref =>
      resolve({ value: pref?.value ?? null, error: chrome.runtime.lastError?.message ?? null })));
    const set = (name, value) => new Promise(resolve => chrome.browserOS.setPref(name, value, written =>
      resolve({ value: written ?? null, error: chrome.runtime.lastError?.message ?? null })));

    const identity = 'browseros.harness_native_profile_id';
    const read = await get(identity);
    const write = await set(identity, crypto.randomUUID());
    const ordinary = 'browseros.show_toolbar_labels';
    const initial = await get(ordinary);
    if (initial.error || typeof initial.value !== 'boolean')
      throw new Error('Could not read ordinary BrowserOS preference');
    const changed = await set(ordinary, !initial.value);
    const afterChange = await get(ordinary);
    const restored = await set(ordinary, initial.value);
    const afterRestore = await get(ordinary);
    return { read, write, initial, changed, afterChange, restored, afterRestore };
  })()`)) as {
    initial: { value: boolean; error: null }
  }
  const denied = {
    value: null,
    error: 'Preference not found: browseros.harness_native_profile_id',
  }
  const written = { value: true, error: null }
  assert.deepEqual(result, {
    read: denied,
    write: denied,
    initial: { value: result.initial.value, error: null },
    changed: written,
    afterChange: { value: !result.initial.value, error: null },
    restored: written,
    afterRestore: { value: result.initial.value, error: null },
  })
}

/** 用同一个可信签名来源核对重启后 Host 对旧代凭据的结算。 */
async function verifyPreviousProfileGrants(
  evaluate: EvaluateExtension,
  port: number,
  { ticket, grantId }: StartupProfileGrants,
) {
  const protocols = [
    NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
    NATIVE_CLIENT_TICKET_PREFIX + ticket,
  ]
  assert.equal(
    await evaluate(`new Promise(resolve => {
      const socket = new WebSocket('ws://127.0.0.1:${port}/harness/ws', ${JSON.stringify(protocols)});
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onerror = () => resolve(false);
    })`),
    false,
  )
  assert.equal(
    await evaluate(
      `harnessVerifyPreviousSnapshotGrant(${JSON.stringify(grantId)})`,
    ),
    HARNESS_ERROR_CODES.STALE_RESOURCE,
  )
}

/** 保留未消费的签名票和现用主文档授予，供同一 Profile 重启后核对。 */
async function readStartupProfileGrants(
  evaluate: EvaluateExtension,
  hostEpoch: string,
): Promise<StartupProfileGrants> {
  const connection = NativeClientConnectionSchema.parse(
    await evaluate(
      'new Promise(resolve => chrome.browserOS.getHarnessConnection(resolve))',
    ),
  )
  assert.equal(connection.hostEpoch, hostEpoch)
  const grantId = readSignedGrant(
    await evaluate(
      'harnessRequestSnapshotGrant(harnessSelectedSnapshotTab)',
      6000,
      true,
    ),
    hostEpoch,
  )
  return { ticket: connection.ticket, grantId }
}

type ExtensionPage = { id: string; socket: WebSocket }

/** 签名页探针同时用于已就绪 Host 和启动失败的 Chromium。 */
async function createExtensionProbe(profile: string, extensionId: string) {
  const { port } = await devToolsAddress(profile)
  const devTools = `http://127.0.0.1:${port}`
  const page = `chrome-extension://${extensionId}/app.html`
  const pages = new Set<ExtensionPage>()
  async function openPage() {
    const response = await fetch(`${devTools}/json/new?${page}`, {
      method: 'PUT',
    })
    assert(response.ok)
    const target = (await response.json()) as {
      id: string
      webSocketDebuggerUrl: string
    }
    assert(target.id && target.webSocketDebuggerUrl)
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Chromium extension target timed out')),
          5000,
        )
        socket.addEventListener(
          'open',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
        socket.addEventListener(
          'error',
          () => {
            clearTimeout(timer)
            reject(new Error('Chromium extension target is unavailable'))
          },
          { once: true },
        )
      })
      const opened = { id: target.id, socket }
      pages.add(opened)
      return opened
    } catch (error) {
      socket.close()
      throw error
    }
  }

  // 重开验收先释放原文档与连接，同一签名扩展继续读取会话记录。
  async function closePage(page: ExtensionPage) {
    const closed = await fetch(`${devTools}/json/close/${page.id}`)
    assert(closed.ok)
    page.socket.close()
    pages.delete(page)
    await waitFor(async () => {
      const targets = (await (await fetch(`${devTools}/json/list`)).json()) as {
        id: string
      }[]
      return targets.every(({ id }) => id !== page.id) || undefined
    }, 10_000)
  }

  let sequence = 0
  async function evaluate(
    target: ExtensionPage,
    expression: string,
    timeout = 1500,
    userGesture = false,
  ): Promise<unknown> {
    const { socket } = target
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => finish(new Error('Chromium extension evaluation timed out')),
        timeout,
      )
      function finish(error?: Error, value?: unknown) {
        clearTimeout(timer)
        socket.removeEventListener('message', onMessage)
        if (error) reject(error)
        else resolve(value)
      }
      function onMessage(event: MessageEvent) {
        const response = JSON.parse(String(event.data))
        if (response.id !== id) return
        if (response.error || response.result?.exceptionDetails) {
          const reason =
            response.result?.exceptionDetails?.exception?.description ??
            response.error?.message
          const safeReason =
            typeof reason === 'string'
              ? ` (${reason
                  .split('\n')
                  .slice(0, 5)
                  .join(' ')
                  .replace(/[A-Za-z0-9_-]{43}/g, '[redacted]')
                  .slice(0, 550)})`
              : ''
          finish(
            new Error(
              `Chromium extension could not complete the Harness probe${safeReason}`,
            ),
          )
        } else finish(undefined, response.result?.result?.value)
      }
      socket.addEventListener('message', onMessage)
      socket.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true,
            userGesture,
            allowUnsafeEvalBlockedByCSP: false,
          },
        }),
      )
    })
  }
  async function waitForExtension(target: ExtensionPage) {
    await waitFor(
      async () =>
        (await evaluate(
          target,
          `globalThis.chrome?.runtime?.id === ${JSON.stringify(extensionId)} && typeof chrome.browserOS?.getHarnessConnection === 'function'`,
        )) === true || undefined,
      10_000,
    )
  }
  return {
    openPage,
    closePage,
    evaluate,
    waitForExtension,
    close() {
      for (const target of pages) target.socket.close()
    },
  }
}

/** 复用已有调试端口，仅让真实扩展页执行官方 Client 验收。 */
async function verifyExtensionClient(
  profile: string,
  sqlitePath: string,
  hostEpoch: string,
  extensionId: string,
  threads: ProductThreads | undefined,
  workspace?: WorkspaceFixture,
  grantProbe?: SignedSnapshotGrantProbe,
  startup?: {
    principal: { profileId: string; subjectId: string }
    previous?: StartupProfileGrants
    temporaryCredentialsProbe?: boolean
    collectionServiceProbe?: boolean
  },
) {
  const probe = await createExtensionProbe(profile, extensionId)
  const { openPage, closePage } = probe
  let opened = await openPage()
  const evaluate = (
    expression: string,
    timeout?: number,
    userGesture?: boolean,
    target = opened,
  ) => probe.evaluate(target, expression, timeout, userGesture)
  const waitForExtension = (target = opened) => probe.waitForExtension(target)
  try {
    await waitForExtension()
    if (startup) {
      await verifyStartupProfilePreferences(
        evaluate,
        startup.collectionServiceProbe,
      )
      await verifyLegacyEndpointPreferences(evaluate, 'native')
      await verifyLegacyBrowserCommands(profile, evaluate, 'native', opened.id)
      await verifyLegacyTargetInfo(profile, evaluate, 'native')
      await verifyLegacyTemporaryCredentials(
        profile,
        evaluate,
        'native',
        startup.temporaryCredentialsProbe,
      )
    }
    if (grantProbe) {
      await verifySignedSnapshotGrant(evaluate, grantProbe, {
        profile,
        sqlitePath,
        hostEpoch,
      })
      using db = new Database(sqlitePath, { readonly: true })
      assert.deepEqual(
        db
          .query(`SELECT
        (SELECT count(*) FROM harness_turns) AS turns,
        (SELECT count(*) FROM harness_model_attempts) AS attempts`)
          .get(),
        {
          turns: 0,
          attempts: 0,
        },
      )
    }
    const bundle = await Bun.build({
      entrypoints: [join(import.meta.dir, 'native-extension-page.ts')],
      format: 'iife',
      target: 'browser',
    })
    assert(bundle.success && bundle.outputs[0])
    const probeScript = await bundle.outputs[0].text()
    const evidence = (await evaluate(
      `globalThis.harnessProductThreads = ${JSON.stringify(threads)};\n${probeScript}\n;globalThis.harnessExtensionProbe`,
      20_000,
    )) as {
      port: number
      hostEpoch: string
      firstAccepted: boolean
      replayAccepted: boolean
      initial: {
        hostEpoch: string
        session: { connectionId: string; profileId: string; subjectId: string }
        serverInfo: { name: string }
        capabilities: { drivers: unknown[] }
      }
      resumed: { hostEpoch: string; session: { connectionId: string } }
      firstPing: { hostEpoch: string; status: string }
      secondPing: { hostEpoch: string; status: string }
      product?: unknown
    }
    assert(evidence.firstAccepted && !evidence.replayAccepted)
    assert.equal(evidence.hostEpoch, hostEpoch)
    assert.equal(
      evidence.initial.session.profileId,
      startup?.principal.profileId ?? 'integration-profile',
    )
    assert.equal(
      evidence.initial.session.subjectId,
      startup?.principal.subjectId ?? 'integration-subject',
    )
    assert.equal(evidence.initial.hostEpoch, hostEpoch)
    assert.equal(evidence.resumed.hostEpoch, hostEpoch)
    assert.notEqual(
      evidence.initial.session.connectionId,
      evidence.resumed.session.connectionId,
    )
    assert.deepEqual(evidence.firstPing, { status: 'ok', hostEpoch })
    assert.deepEqual(evidence.secondPing, { status: 'ok', hostEpoch })
    if (threads) {
      assert.equal(evidence.initial.serverInfo.name, 'browseros-harness-native')
      assert.deepEqual(evidence.initial.capabilities.drivers, [])
      assert.deepEqual(evidence.product, {
        ids: [threads.selectedId],
        nextCursor: null,
        id: threads.selectedId,
        title: threads.title,
        foreign: HARNESS_ERROR_CODES.STALE_RESOURCE,
        foreignAdmission: HARNESS_ERROR_CODES.STALE_RESOURCE,
        unrelatedAdmission: HARNESS_ERROR_CODES.STALE_RESOURCE,
        write: HARNESS_ERROR_CODES.PERMISSION_DENIED,
      })
    }
    if (grantProbe?.submitBrowserTurn) {
      const run = (await evaluate(
        'harnessSubmitBrowserTurnProbe(harnessSelectedSnapshotTab)',
        20_000,
        true,
      )) as { receipt: unknown; repeated: unknown; clientRequestId: string }
      const receipt = TurnStartResultSchema.parse(run.receipt)
      assert.deepEqual(run.repeated, receipt)
      await verifyBrowserAdmissionLedger(
        sqlitePath,
        receipt,
        run.clientRequestId,
      )
      console.log(
        'Signed Browser Turn PASS: original receipt confirmed in SQLite, approval pending',
      )
    }
    if (grantProbe?.browserTurnCard)
      await verifyBrowserTurnCard(
        evaluate,
        grantProbe.pageUrl,
        sqlitePath,
        grantProbe.browserTurnCard,
      )
    if (!threads && !workspace) {
      if (startup?.previous) {
        await verifyPreviousProfileGrants(
          evaluate,
          evidence.port,
          startup.previous,
        )
      }
      if (startup && grantProbe) {
        const startupEvidence = await readStartupProfileGrants(
          evaluate,
          hostEpoch,
        )
        return { port: evidence.port, startupEvidence }
      }
      return { port: evidence.port }
    }

    if (workspace?.mode === 'seeded-subscription-budget') {
      assert(threads)
      const run = (await evaluate(
        `globalThis.harnessWorkspaceSubscriptionBudgetProbe(${JSON.stringify({
          selectedId: threads.selectedId,
          foreignId: threads.foreignId,
          filename: workspace.filename,
        })})`,
        20_000,
        true,
      )) as Awaited<ReturnType<typeof verifyWorkspaceSubscriptionBudget>>
      assert.equal(run.transport.subscriptions, true)
      assert.equal(run.transport.maxSubscriptionsPerConnection, 2)
      assert.deepEqual(run.denied, {
        ordinary: HARNESS_ERROR_CODES.PERMISSION_DENIED,
        foreign: HARNESS_ERROR_CODES.STALE_RESOURCE,
        eventsRead: HARNESS_ERROR_CODES.PERMISSION_DENIED,
      })
      assert.equal(run.beforeWatch, HARNESS_ERROR_CODES.HOST_UNAVAILABLE)
      assert.deepEqual(run.watching, { status: 'watching' })
      assert.equal(run.overBudget, HARNESS_ERROR_CODES.HOST_UNAVAILABLE)
      const { receipt, binding, successor } = run
      const profileId = evidence.initial.session.profileId
      assert.equal(binding.profileId, profileId)
      assert.equal(binding.threadId, receipt.threadId)
      assert.equal(binding.afterSeq, run.primaryBoundary)
      assert.deepEqual(run.bindingAfterRevoke, binding)
      assert.equal(run.preview.text, workspace.contents)
      assert.equal(run.revoked, true)
      assert.deepEqual(run.afterRevoke, { workspaceId: null })
      assert.equal(run.previewDenied, HARNESS_ERROR_CODES.STALE_RESOURCE)
      assert.equal(run.settled.turn.turnId, receipt.turnId)
      assert.equal(run.settled.turn.acceptedSeq, receipt.acceptedSeq)
      assert.equal(run.settled.turn.status, 'completed')
      assert.deepEqual(
        run.notifications.filter(
          ({ method }) => method === 'workspace/read/grant/changed',
        ),
        [{ jsonrpc: '2.0', method: 'workspace/read/grant/changed' }],
      )
      assert(!JSON.stringify(run.notifications).includes(workspace.contents))
      const events = run.notifications
        .filter((notification) => notification.method === 'thread/event')
        .map(({ params }) => params)
      const primaryEvents = events.filter(
        ({ subscriptionId }) => subscriptionId === binding.subscriptionId,
      )
      let cursor = binding.afterSeq
      for (const { afterSeq, event } of primaryEvents) {
        assert.equal(afterSeq, cursor)
        assert.equal(event.profileId, profileId)
        assert.equal(event.threadId, receipt.threadId)
        assert(event.seq > cursor)
        cursor = event.seq
      }
      const settled = primaryEvents.at(-1)?.event
      assert(settled?.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED)
      assert.equal(settled.turnId, receipt.turnId)
      assert.equal(settled.payload.turn.status, 'completed')
      assert(successor)
      assert.notEqual(successor.threadId, binding.threadId)
      assert.equal(successor.profileId, profileId)
      const replay = events.slice(primaryEvents.length)
      assert.equal(replay.length, 1)
      assert.equal(replay[0]?.subscriptionId, successor.subscriptionId)
      assert.equal(replay[0]?.event.threadId, successor.threadId)
      assert.equal(
        replay[0]?.event.type,
        HARNESS_LIFECYCLE_EVENT_TYPES.THREAD_CREATED,
      )
      console.log(
        'Signed workspace subscriptions PASS: one connection, reserved grant slot, committed Turn events and exact Thread slot reuse',
      )
      return { port: evidence.port, workspaceTurnIds: [receipt.turnId] }
    }

    const card = await Bun.build({
      entrypoints: [
        join(
          import.meta.dir,
          '../../../../../apps/app/screens/mcp-settings/HarnessWorkspaceReadCard.probe.tsx',
        ),
      ],
      format: 'iife',
      target: 'browser',
    })
    assert(card.success && card.outputs[0])
    const cardScript = `${await card.outputs[0].text()}\n;void 0`
    const cardId = '#harness-workspace-card-probe'
    const button = (label: string) =>
      `Array.from(document.querySelectorAll('${cardId} button'))
        .find(button => button.textContent === ${JSON.stringify(label)} && !button.disabled)`
    function waitForCardText(label: string, target = opened) {
      return waitFor(
        async () =>
          (await evaluate(
            `document.querySelector('${cardId}')?.textContent.includes(${JSON.stringify(label)})`,
            1500,
            false,
            target,
          )) === true || undefined,
        10_000,
      )
    }

    async function clickCard(
      label: string,
      userGesture = false,
      page = opened,
    ) {
      const target = button(label)
      await waitFor(
        async () =>
          (await evaluate(`Boolean(${target})`, 1500, false, page)) === true ||
          undefined,
        10_000,
      )
      await evaluate(`(${target}).click()`, 1500, userGesture, page)
    }
    function calls(target = opened) {
      return evaluate(
        "globalThis.harnessWorkspaceCardCalls.filter(call => !['initialize', 'initialized', 'workspace/read/grant/watch'].includes(call.method))",
        1500,
        false,
        target,
      )
    }
    function grantWatches(target = opened) {
      return evaluate(
        "globalThis.harnessWorkspaceCardCalls.filter(call => call.method === 'workspace/read/grant/watch').length",
        1500,
        false,
        target,
      )
    }
    function clearCalls(target = opened) {
      return evaluate(
        'globalThis.harnessWorkspaceCardCalls.length = 0',
        1500,
        false,
        target,
      )
    }
    function shownPreview(target = opened) {
      return evaluate(
        `document.querySelector('${cardId} pre')?.textContent ?? null`,
        1500,
        false,
        target,
      )
    }
    async function disconnectCard(peer = opened) {
      await evaluate(
        'globalThis.harnessWorkspaceCardDisconnect()',
        8000,
        false,
        peer,
      )
      await waitForCardText('连接已断开', peer)
    }
    const previewMethod = 'workspace/read/result'
    const grantMethod = 'workspace/read/grant/current'
    const reconnectLabel = '重新连接并查询授权'

    if (!workspace) {
      // 无需目录选择器也能在真实签名页面核对断线及换票。
      await evaluate(cardScript)
      await waitForCardText('当前没有工作区授权')
      assert.equal(await grantWatches(), 1)
      await clearCalls()
      await disconnectCard()
      assert.equal(
        await evaluate('globalThis.harnessWorkspaceCardCalls.length'),
        0,
      )
      await clickCard(reconnectLabel)
      await waitForCardText('当前没有工作区授权')
      assert.deepEqual(await calls(), [{ method: grantMethod }])
      assert.equal(await grantWatches(), 1)
      assert.equal(await shownPreview(), null)
      console.log(
        'Signed workspace socket loss PASS (empty grant): explicit ticket renewal and one read-only query',
      )
      return { port: evidence.port }
    }

    const { filename, root: workspaceRoot, contents } = workspace
    if (workspace.mode === 'picker')
      console.log(
        `Select the test directory in the Chromium picker: ${workspaceRoot}`,
      )
    const workspaceId =
      workspace.mode !== 'picker'
        ? await evaluate('globalThis.harnessReadWorkspaceGrantProbe()', 20_000)
        : await evaluate(
            'globalThis.harnessChooseWorkspaceProbe()',
            180_000,
            true,
          )
    assert(typeof workspaceId === 'string')

    function fillPath(page = opened) {
      return evaluate(
        `{
        const path = document.querySelector('${cardId} input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
        .set.call(path, ${JSON.stringify(filename)});
        path.dispatchEvent(new Event('input', { bubbles: true }));
      }`,
        1500,
        false,
        page,
      )
    }

    async function readWorkspaceCompletion({
      threadId,
      turnId,
      acceptedSeq,
    }: Pick<TurnReadResult['turn'], 'threadId' | 'turnId' | 'acceptedSeq'>) {
      return TurnReadResultSchema.parse(
        await evaluate(
          `globalThis.harnessReadWorkspaceProbe(${JSON.stringify({
            threadId,
            turnId,
            status: 'created',
            acceptedSeq,
          })}, false)`,
          20_000,
        ),
      )
    }

    async function verifyParallelCancelTabs(
      first: TurnReadResult,
      mode:
        | 'seeded-cancel-parallel-turns'
        | 'seeded-cancel-select'
        | 'seeded-cancel-hide'
        | 'seeded-cancel-unhide',
    ) {
      const readMethod = 'turn/read'
      const cancelMethod = 'turn/interrupt'
      const pendingKey = JSON.stringify('harness.workspace.pending-interrupt')
      const pendingTurns = () =>
        evaluate(
          `chrome.storage.session.get(${pendingKey}).then(items =>
            (items[${pendingKey}]?.entries ?? []).map(entry => entry.target.receipt.turnId))`,
        )
      const firstTarget = {
        threadId: first.turn.threadId,
        turnId: first.turn.turnId,
      }
      await holdNextResponse(cancelMethod, opened)
      await clearCalls()
      await clickCard('取消本次读取')
      await waitForHeldResponse(cancelMethod, opened)
      assert.deepEqual(await calls(), [
        { method: cancelMethod, params: firstTarget },
      ])
      assert.deepEqual(await pendingTurns(), [firstTarget.turnId])
      // 保留原页和迟到回执，先释放其签名连接名额。
      await disconnectCard()
      await waitForCardText('取消结果未确认')

      const peer = await openSiblingCard()
      await fillPath(peer)
      await holdNextResponse(readMethod, peer)
      await clickCard('提交读取', false, peer)
      await waitForHeldResponse(readMethod, peer)
      const { turn } = TurnReadResultSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${readMethod}')`,
          1500,
          false,
          peer,
        ),
      )
      assert.notEqual(turn.turnId, firstTarget.turnId)
      assert.notEqual(turn.threadId, firstTarget.threadId)
      const second = await readWorkspaceCompletion(turn)
      assert.equal(second.turn.status, 'completed')
      const secondTarget = { threadId: turn.threadId, turnId: turn.turnId }
      await holdNextResponse(cancelMethod, peer)
      await clearCalls(peer)
      await clickCard('取消本次读取', false, peer)
      await waitForHeldResponse(cancelMethod, peer)
      assert.deepEqual(await calls(peer), [
        { method: cancelMethod, params: secondTarget },
      ])
      assert.deepEqual(await pendingTurns(), [
        secondTarget.turnId,
        firstTarget.turnId,
      ])

      await disconnectCard(peer)
      await waitForCardText('取消结果未确认', peer)
      if (mode !== 'seeded-cancel-parallel-turns') {
        let recovered = await openSiblingCard()
        const older = `核对第 2 条未确认的取消 · Turn ${firstTarget.turnId}`
        const newer = `核对第 1 条未确认的取消 · Turn ${secondTarget.turnId}`
        const remaining = '核对上次未确认的取消'
        const reveal = '已隐藏的取消'
        let selected = older
        let secondSelection = remaining
        await waitForCardText(newer, recovered)
        await waitForCardText(older, recovered)
        if (mode === 'seeded-cancel-hide' || mode === 'seeded-cancel-unhide') {
          const observer = await openSiblingCard()
          await waitForCardText(older, observer)
          await clearCalls(observer)
          await clearCalls(recovered)
          // 隐藏较早记录，只改变两页的默认列表，原尝试仍在共享槽内。
          await evaluate(
            `document.querySelector('${cardId} button[aria-label="隐藏第 2 条待核对取消"]').click()`,
            1500,
            false,
            recovered,
          )
          selected = `核对第 1 条已隐藏的取消 · Turn ${firstTarget.turnId}`
          async function verifyCollapsed(page: ExtensionPage) {
            await waitForCardText(remaining, page)
            await waitForCardText(reveal, page)
            assert.equal(
              await evaluate(
                `Boolean(${button(older)} || ${button(selected)})`,
                1500,
                false,
                page,
              ),
              false,
            )
          }
          await verifyCollapsed(recovered)
          await verifyCollapsed(observer)
          assert.deepEqual(await pendingTurns(), [
            secondTarget.turnId,
            firstTarget.turnId,
          ])
          assert.deepEqual(
            await evaluate(
              `chrome.storage.session.get(${pendingKey}).then(items =>
              items[${pendingKey}].entries.map(entry => entry.hiddenFromList === true))`,
            ),
            [false, true],
          )
          assert.deepEqual(await calls(recovered), [])
          assert.deepEqual(await calls(observer), [])

          const previous = recovered
          await closePage(previous)
          recovered = await openSiblingCard()
          assert.notEqual(recovered.id, previous.id)
          await verifyCollapsed(recovered)
          await clearCalls(recovered)
          await clickCard(reveal, false, recovered)
          await waitForCardText(selected, recovered)
          assert.deepEqual(await calls(recovered), [])

          if (mode === 'seeded-cancel-unhide') {
            // 将另一条也隐藏，再从展开区移回排在第二位的原尝试。
            await evaluate(
              `document.querySelector('${cardId} button[aria-label="隐藏第 1 条待核对取消"]').click()`,
              1500,
              false,
              recovered,
            )
            await waitForCardText(
              `核对第 2 条已隐藏的取消 · Turn ${firstTarget.turnId}`,
              recovered,
            )
            await waitFor(
              async () =>
                (await evaluate(
                  `Boolean(${button(remaining)})`,
                  1500,
                  false,
                  observer,
                )) === false || undefined,
              10_000,
            )
            const readLocalEntries = () =>
              evaluate(
                `chrome.storage.session.get(${pendingKey}).then(items => items[${pendingKey}].entries)`,
              )
            const before = await readLocalEntries()
            assert(Array.isArray(before) && before.length === 2)
            const [hiddenSecond, hiddenFirst] = before
            const { hiddenFromList, ...shownFirst } = hiddenFirst
            assert.equal(hiddenFromList, true)
            assert.equal(hiddenSecond.hiddenFromList, true)
            assert.equal(shownFirst.target.receipt.turnId, firstTarget.turnId)
            assert.equal(
              hiddenSecond.target.receipt.turnId,
              secondTarget.turnId,
            )

            await evaluate(
              `document.querySelector('${cardId} button[aria-label="将第 2 条已隐藏的取消移回默认列表"]').click()`,
              1500,
              false,
              recovered,
            )
            selected = remaining
            secondSelection = `核对第 1 条已隐藏的取消 · Turn ${secondTarget.turnId}`
            await waitForCardText(selected, recovered)
            await waitForCardText(secondSelection, recovered)
            await waitForCardText(selected, observer)
            await waitForCardText(reveal, observer)
            assert.deepEqual(await readLocalEntries(), [
              hiddenSecond,
              shownFirst,
            ])
            assert.deepEqual(await calls(recovered), [])
            assert.deepEqual(await calls(observer), [])

            const expanded = recovered
            await closePage(expanded)
            recovered = await openSiblingCard()
            assert.notEqual(recovered.id, expanded.id)
            await waitForCardText(selected, recovered)
            await waitForCardText(reveal, recovered)
            assert.equal(
              await evaluate(
                `Boolean(${button(secondSelection)})`,
                1500,
                false,
                recovered,
              ),
              false,
            )
            assert.deepEqual(await readLocalEntries(), [
              hiddenSecond,
              shownFirst,
            ])
          }
        }
        await clearCalls(recovered)
        // 较早记录仍排在第二位，点击时必须固定它自己的原 Turn。
        await clickCard(selected, false, recovered)
        await waitForCardText(`已完成 · Turn ${firstTarget.turnId}`, recovered)
        assert.deepEqual(await calls(recovered), [
          { method: readMethod, params: firstTarget },
        ])
        assert.deepEqual(await pendingTurns(), [secondTarget.turnId])
        await releaseResponse(cancelMethod, opened)
        assert.deepEqual(await pendingTurns(), [secondTarget.turnId])

        await clearCalls(recovered)
        await clickCard('返回待核对列表', false, recovered)
        if (mode === 'seeded-cancel-unhide')
          await clickCard(reveal, false, recovered)
        await waitForCardText(secondSelection, recovered)
        assert.deepEqual(await calls(recovered), [])
        await clickCard(secondSelection, false, recovered)
        await waitForCardText(`已完成 · Turn ${secondTarget.turnId}`, recovered)
        assert.deepEqual(await calls(recovered), [
          { method: readMethod, params: secondTarget },
        ])
        assert.deepEqual(await pendingTurns(), [])
        await releaseResponse(cancelMethod, peer)
        await clickCard('返回待核对列表', false, recovered)
        await waitForCardText('提交读取', recovered)
        assert.equal(
          await evaluate(
            `Boolean(${button(remaining)})`,
            1500,
            false,
            recovered,
          ),
          false,
        )
        assert.deepEqual(await calls(recovered), [
          { method: readMethod, params: secondTarget },
        ])
        assert.deepEqual(await pendingTurns(), [])
        const messages = {
          'seeded-cancel-select':
            'Signed workspace cancel selection PASS: older attempt selected first, return sends zero RPCs, both original Turns read once',
          'seeded-cancel-hide':
            'Signed workspace cancel hiding PASS: cross-tab and reopened defaults, zero hide and reveal RPCs, both original Turns read once',
          'seeded-cancel-unhide':
            'Signed workspace cancel unhiding PASS: one original attempt returned to defaults across tabs and reopen, zero visibility RPCs, both original Turns read once',
        }
        console.log(messages[mode])
        return {
          port: evidence.port,
          workspaceTurnIds: [firstTarget.turnId, secondTarget.turnId],
        }
      }

      await clearCalls(peer)
      await clickCard('核对原任务状态', false, peer)
      await waitForCardText(`已完成 · Turn ${secondTarget.turnId}`, peer)
      assert.deepEqual(await calls(peer), [
        { method: readMethod, params: secondTarget },
      ])
      assert.deepEqual(await pendingTurns(), [firstTarget.turnId])
      await releaseResponse(cancelMethod, peer)
      assert.deepEqual(await pendingTurns(), [firstTarget.turnId])

      // 先结清较新的 Turn 后，重开页仍能用原入口找回较早的 Turn。
      const recovered = await openSiblingCard()
      await clearCalls(recovered)
      await clickCard('核对上次未确认的取消', false, recovered)
      await waitForCardText(`已完成 · Turn ${firstTarget.turnId}`, recovered)
      assert.deepEqual(await calls(recovered), [
        { method: readMethod, params: firstTarget },
      ])
      assert.deepEqual(await pendingTurns(), [])
      await releaseResponse(cancelMethod, opened)
      assert.deepEqual(await pendingTurns(), [])
      assert.deepEqual(await calls(), [
        { method: cancelMethod, params: firstTarget },
        { method: readMethod, params: secondTarget },
      ])
      console.log(
        'Signed workspace parallel interrupts PASS: two Turn records, reverse settlement by original Turn, two original dispatches',
      )
      return {
        port: evidence.port,
        workspaceTurnIds: [firstTarget.turnId, secondTarget.turnId],
      }
    }

    async function verifyActiveCancelTabs(
      completed: TurnReadResult,
      refreshPeer: boolean,
    ) {
      const readMethod = 'turn/read'
      const cancelMethod = 'turn/interrupt'
      const { threadId, turnId, acceptedSeq } = completed.turn
      const target = { threadId, turnId }
      const binding = ThreadSubscribeResultSchema.parse(
        await evaluate(
          'globalThis.harnessWorkspaceCardEvidence.threadSubscription',
        ),
      )
      assert.equal(binding.threadId, threadId)
      assert.equal(binding.afterSeq, acceptedSeq)
      async function callsAfterUnsubscribe(page: ExtensionPage) {
        const frames = await waitFor(async () => {
          const frames = (await calls(page)) as { method: string }[]
          return frames.some(({ method }) => method === 'thread/unsubscribe')
            ? frames
            : undefined
        }, 10_000)
        return frames
      }
      const peer = await openSiblingCard()
      await holdNextResponse(readMethod, peer)
      await clickCard('查看上次读取', false, peer)
      await waitForHeldResponse(readMethod, peer)
      // 两张卡停在同一接纳水位。后续核对与取消响应来自真实 Host。
      const admitted = TurnReadResultSchema.parse({
        turn: {
          ...completed.turn,
          status: 'created',
          startedAt: null,
          completedAt: null,
          error: null,
        },
        throughSeq: acceptedSeq,
      })
      await holdNextResponse(readMethod, peer)
      await releaseResponse(readMethod, peer, admitted)
      await waitForHeldResponse(readMethod, peer)
      const peerBinding = ThreadSubscribeResultSchema.parse(
        await evaluate(
          'globalThis.harnessWorkspaceCardEvidence.threadSubscription',
          1500,
          false,
          peer,
        ),
      )
      assert.equal(peerBinding.threadId, threadId)
      assert.equal(peerBinding.afterSeq, admitted.throughSeq)
      const unsubscribe = (subscriptionId: string) => ({
        method: 'thread/unsubscribe',
        params: { threadId, subscriptionId },
      })
      async function assertSettledCalls(page: ExtensionPage, method: string) {
        // 接纳页和恢复页各自释放精确绑定。
        const ownBinding = page === opened ? binding : peerBinding
        assert.deepEqual(await callsAfterUnsubscribe(page), [
          { method, params: target },
          unsubscribe(ownBinding.subscriptionId),
        ])
      }
      if (refreshPeer) {
        // 让跟踪页拒绝一次不匹配的快照，退订后保留真实签名套接字。
        await releaseResponse(readMethod, peer, {
          ...admitted,
          turn: { ...admitted.turn, turnId: crypto.randomUUID() },
        })
        const failedPoll = '无法查询原任务状态。可重连并继续查询。'
        await waitForCardText(failedPoll, peer)
        assert.deepEqual(await callsAfterUnsubscribe(peer), [
          { method: grantMethod },
          { method: readMethod, params: target },
          {
            method: 'thread/subscribe',
            params: { threadId, afterSeq: admitted.throughSeq },
          },
          { method: readMethod, params: target },
          unsubscribe(peerBinding.subscriptionId),
        ])
        await holdNextResponse(cancelMethod, opened)
        await Promise.all([opened, peer].map(clearCalls))
        await clickCard('取消本次读取')
        await waitForHeldResponse(cancelMethod, opened)
        await waitForCardText('核对原任务状态', peer)
        assert.deepEqual(await calls(peer), [])

        // 发起页使用真实取消回执结清记录，另一页才会补查原 Turn。
        await holdNextResponse(readMethod, peer)
        await releaseResponse(cancelMethod, opened)
        const completedStatus = `已完成 · Turn ${turnId}`
        await waitForCardText(completedStatus)
        await waitForHeldResponse(readMethod, peer)
        assert.deepEqual(await calls(peer), [
          { method: readMethod, params: target },
        ])
        await releaseResponse(readMethod, peer)
        await waitForCardText(completedStatus, peer)
        await releaseResponse(readMethod, opened, admitted)
        await waitForCardText(completedStatus)
        await assertSettledCalls(opened, cancelMethod)
        // 这里核对原始帧，包括 initialize，确保补查沿用现有连接。
        assert.deepEqual(
          await evaluate(
            'globalThis.harnessWorkspaceCardCalls',
            1500,
            false,
            peer,
          ),
          [{ method: readMethod, params: target }],
        )
        assert.equal(
          await evaluate(
            `document.querySelector('${cardId}').textContent.includes(${JSON.stringify(failedPoll)})`,
            1500,
            false,
            peer,
          ),
          false,
        )
        console.log(
          'Signed workspace cancel peer refresh PASS: one original cancellation, one original read on the already connected paused observer, no reconnect',
        )
        return { port: evidence.port, workspaceTurnIds: [turnId] }
      }

      await Promise.all(
        [opened, peer].map((page) => holdNextResponse(cancelMethod, page)),
      )
      await Promise.all([opened, peer].map(clearCalls))

      // 先占锁再触发两个点击，确保两页都在收到共享槽通知前进入发送路径。
      const lockName = JSON.stringify(
        'session:harness.workspace.pending-interrupt',
      )
      await evaluate(`new Promise((ready, reject) => {
        navigator.locks.request(${lockName}, () => new Promise(release => {
          globalThis.harnessReleaseCancelSlot = release
          ready()
        })).catch(reject)
      })`)
      try {
        await clickCard('取消本次读取')
        await clickCard('取消本次读取', false, peer)
        await waitFor(
          async () =>
            (await evaluate(`navigator.locks.query().then(locks =>
              locks.pending.filter(lock => lock.name === ${lockName}).length)`)) ===
              2 || undefined,
          10_000,
        )
        assert.deepEqual(await calls(), [])
        assert.deepEqual(await calls(peer), [])
      } finally {
        await evaluate('globalThis.harnessReleaseCancelSlot()')
      }
      const sender = await waitFor(async () => {
        for (const page of [opened, peer]) {
          if (
            (await evaluate(
              `globalThis.harnessWorkspaceCardHasHeldResponse('${cancelMethod}')`,
              1500,
              false,
              page,
            )) === true
          )
            return page
        }
      }, 10_000)
      const reader = sender === opened ? peer : opened
      await waitForCardText('核对原任务状态', reader)
      assert.deepEqual(await calls(sender), [
        { method: cancelMethod, params: target },
      ])
      assert.deepEqual(await calls(reader), [])
      await clickCard('核对原任务状态', false, reader)
      const completedStatus = `已完成 · Turn ${turnId}`
      await waitForCardText(completedStatus, reader)
      await assertSettledCalls(reader, readMethod)
      await releaseResponse(readMethod, reader, admitted)
      await releaseResponse(cancelMethod, sender)
      await waitForCardText(completedStatus, sender)
      await releaseResponse(readMethod, sender, admitted)
      await waitForCardText(completedStatus, reader)
      await waitForCardText(completedStatus, sender)
      await assertSettledCalls(sender, cancelMethod)
      await assertSettledCalls(reader, readMethod)
      console.log(
        'Signed workspace active tabs PASS: two queued clicks, one interrupt frame, one original Turn read and stale snapshots discarded',
      )
      return { port: evidence.port, workspaceTurnIds: [turnId] }
    }

    /** 签名页点击取消后，在原帧进入 WebSocket 前截住它。 */
    async function dropWorkspaceInterrupt() {
      await evaluate('globalThis.harnessWorkspaceCardDropNextInterrupt()')
      await clickCard('取消本次读取')
      await waitFor(
        async () =>
          (await evaluate(
            'globalThis.harnessWorkspaceCardEvidence.droppedInterrupt',
          )) === true || undefined,
        10_000,
      )
    }

    async function verifyWorkspaceInterrupt(mode: WorkspaceFixture['mode']) {
      const reopen = mode.startsWith('seeded-cancel-reopen')
      const dropRequest = mode === 'seeded-cancel-reopen-request'
      const restoreInterrupt = '核对上次未确认的取消'
      await evaluate(cardScript)
      await waitForCardText('已有工作区授权')
      await fillPath()
      const readMethod = 'turn/read'
      const cancelMethod = 'turn/interrupt'
      await holdNextResponse(readMethod, opened)
      await clickCard('提交读取')
      await waitForHeldResponse(readMethod, opened)
      const { turn } = TurnReadResultSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${readMethod}')`,
        ),
      )
      const target = { threadId: turn.threadId, turnId: turn.turnId }
      // 让实际工具先完成，让正式卡片暂留在原接纳画面。
      const snapshot = await readWorkspaceCompletion(turn)
      assert.equal(snapshot.turn.status, 'completed')
      if (
        mode === 'seeded-cancel-active-tabs' ||
        mode === 'seeded-cancel-peer-refresh'
      )
        return await verifyActiveCancelTabs(
          snapshot,
          mode === 'seeded-cancel-peer-refresh',
        )
      if (
        mode === 'seeded-cancel-parallel-turns' ||
        mode === 'seeded-cancel-select' ||
        mode === 'seeded-cancel-hide' ||
        mode === 'seeded-cancel-unhide'
      )
        return await verifyParallelCancelTabs(snapshot, mode)
      const peer =
        mode === 'seeded-cancel-cross-tab' ? await openSiblingCard() : undefined
      if (peer) {
        assert.equal(
          await evaluate(
            `Boolean(${button(restoreInterrupt)})`,
            1500,
            false,
            peer,
          ),
          false,
        )
        await clearCalls(peer)
      }
      await clearCalls()
      if (dropRequest) {
        await dropWorkspaceInterrupt()
      } else {
        await holdNextResponse(cancelMethod, opened)
        await clickCard('取消本次读取')
        await waitForHeldResponse(cancelMethod, opened)
        const late = await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${cancelMethod}')`,
        )
        assert.deepEqual(late, {
          ...target,
          status: 'completed',
          throughSeq: snapshot.throughSeq,
        })
      }
      if (!reopen && !peer) {
        await disconnectCard()
        await waitForCardText('取消结果未确认')
      }
      assert.deepEqual(await calls(), [
        { method: cancelMethod, params: target },
      ])
      if (peer) {
        await waitForCardText(restoreInterrupt, peer)
        assert.deepEqual(await calls(peer), [])
        await holdNextResponse(readMethod, peer)
        await clickCard(restoreInterrupt, false, peer)
        await waitForHeldResponse(readMethod, peer)
        assert.deepEqual(await calls(peer), [
          { method: readMethod, params: target },
        ])

        // 模拟同一会话中另一页登记更新尝试，两个旧响应都不得删去它。
        const slot = JSON.stringify('harness.workspace.pending-interrupt')
        const replacement = crypto.randomUUID()
        const attemptId = () =>
          evaluate(
            `chrome.storage.session.get(${slot}).then(items => items[${slot}]?.entries?.[0]?.attemptId ?? null)`,
          )
        const previousAttempt = await attemptId()
        assert.equal(typeof previousAttempt, 'string')
        await evaluate(`(async () => {
          const key = ${slot}
          const { [key]: { entries } } = await chrome.storage.session.get(key)
          await chrome.storage.session.set({
            [key]: { entries: [{ ...entries[0], attemptId: ${JSON.stringify(replacement)} }, ...entries.slice(1)] },
          })
        })()`)
        assert.equal(await attemptId(), replacement)
        await releaseResponse(cancelMethod, opened)
        await releaseResponse(readMethod, peer)
        const originalStatus = `已完成 · Turn ${turn.turnId}`
        await waitForCardText(originalStatus)
        await waitForCardText(originalStatus, peer)
        assert.equal(await attemptId(), replacement)

        // 两页都回到空闲。发起页显式核对后，另一个页面自动收起入口。
        await clickCard('返回待核对列表', false, peer)
        await clickCard('新建读取')
        await waitForCardText(restoreInterrupt, peer)
        await waitForCardText(restoreInterrupt)
        await clearCalls(peer)
        await clearCalls()
        await clickCard(restoreInterrupt)
        await waitForCardText(originalStatus)
        await waitFor(
          async () =>
            (await evaluate(
              `Boolean(${button(restoreInterrupt)})`,
              1500,
              false,
              peer,
            )) === false || undefined,
          10_000,
        )
        assert.equal(await attemptId(), null)
        assert.deepEqual(await calls(peer), [])
        assert.deepEqual(await calls(), [
          { method: readMethod, params: target },
        ])
        console.log(
          'Signed workspace cross-tab interrupt PASS: passive entry update and cleanup, original reads, newer attempt survives old replies',
        )
        return { port: evidence.port, workspaceTurnIds: [turn.turnId] }
      }
      assert.equal(
        await evaluate(
          `globalThis.harnessWorkspaceRevokeProbe(${JSON.stringify(workspaceId)})`,
          20_000,
          true,
        ),
        true,
      )
      if (reopen) {
        // 在等待取消回执时关闭整个旧文档，重开后只能使用会话存储的记录。
        const noGrant = '当前没有工作区授权'
        await reopenCard(noGrant)
        await waitForCardText(restoreInterrupt)
        assert.deepEqual(await calls(), [{ method: grantMethod }])
        await clearCalls()
        await clickCard(dropRequest ? '查看上次读取' : restoreInterrupt)
        await waitForCardText(`已完成 · Turn ${turn.turnId}`)
        assert.deepEqual(await calls(), [
          { method: readMethod, params: target },
        ])
        assert.equal(await shownPreview(), null)
        assert.equal(await evaluate(`Boolean(${button('查看结果')})`), false)
        await reopenCard(noGrant)
        await waitForCardText('查看上次读取')
        assert.equal(
          await evaluate(`Boolean(${button(restoreInterrupt)})`),
          false,
        )
        console.log(
          `Signed workspace reopen interrupt PASS (${dropRequest ? 'unsent frame' : 'lost receipt'}): only one read of the original Turn after revoke`,
        )
        return { port: evidence.port, workspaceTurnIds: [turn.turnId] }
      }
      await clearCalls()
      await clickCard('核对原任务状态')
      await waitForCardText(`已完成 · Turn ${turn.turnId}`)
      await releaseResponse(readMethod, opened)
      await releaseResponse(cancelMethod, opened)
      assert.deepEqual(await calls(), [{ method: readMethod, params: target }])
      assert.equal(await grantWatches(), 0)
      await waitForCardText(`已完成 · Turn ${turn.turnId}`)
      assert.equal(await shownPreview(), null)
      assert.equal(
        await evaluate(`Boolean(${button('核对原任务状态')})`),
        false,
      )
      console.log(
        'Signed workspace lost interrupt receipt PASS: old replies discarded, original completed Turn read once after revoke',
      )
      return { port: evidence.port, workspaceTurnIds: [turn.turnId] }
    }

    if (workspace.mode.startsWith('seeded-cancel'))
      return await verifyWorkspaceInterrupt(workspace.mode)

    async function interruptedSubmit(mode: 'request' | 'receipt') {
      await fillPath()
      await evaluate(
        `globalThis.harnessWorkspaceCardInterruptStart(${JSON.stringify(mode)})`,
      )
      await clickCard('提交读取')
      try {
        await waitForCardText('未取得接纳回执')
      } catch (cause) {
        const state = await evaluate(`({
          messages: Array.from(document.querySelectorAll('${cardId} [role]'))
            .map(element => element.textContent),
          methods: globalThis.harnessWorkspaceCardCalls.map(call => call.method),
          intercepted: Boolean(globalThis.harnessWorkspaceCardEvidence.receipt)
        })`)
        throw new Error(
          `Unconfirmed workspace start (${mode}): ${JSON.stringify(state)}`,
          { cause },
        )
      }
      const original = WorkspaceReadStartParamsSchema.parse(
        await evaluate(
          "globalThis.harnessWorkspaceCardCalls.find(call => call.method === 'workspace/read/start')?.params",
        ),
      )
      assert.equal(original.workspaceId, workspaceId)
      return original
    }

    // 每次关闭原文档和连接，再在同一签名扩展内挂载正式卡片。
    async function reopenCard(
      grantLabel = '已有工作区授权',
      probeConnection = true,
    ) {
      const previous = opened
      await closePage(previous)
      opened = await openPage()
      assert.notEqual(opened.id, previous.id)
      await waitForExtension()
      if (probeConnection)
        await evaluate(
          `${probeScript}\n;globalThis.harnessExtensionProbe`,
          20_000,
        )
      await evaluate(cardScript)
      await waitForCardText(grantLabel)
      assert.deepEqual(await calls(), [
        { method: 'workspace/read/grant/current' },
      ])
    }

    async function verifySubmittedTurnEvents(workspaceId: string) {
      const startMethod = 'workspace/read/start'
      const readMethod = 'turn/read'
      const subscribeMethod = 'thread/subscribe'
      const unsubscribeMethod = 'thread/unsubscribe'
      await evaluate('globalThis.harnessWorkspaceCardHoldThreadEvents()')
      await holdNextResponse(startMethod, opened)
      await holdNextResponse(readMethod, opened)
      await fillPath()
      await clickCard('提交读取')
      await waitForHeldResponse(startMethod, opened)
      const receipt = TurnStartResultSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${startMethod}')`,
        ),
      )
      const { threadId, turnId, acceptedSeq } = receipt
      // 用 SQLite 核对原结算，验收页始终只打开卡片自己的套接字。
      using db = new Database(sqlitePath, { readonly: true })
      const status = db.query<{ status: string }, [string]>(
        'SELECT status FROM harness_turns WHERE turn_id = ?',
      )
      await waitFor(
        async () => status.get(turnId)?.status === 'completed' || undefined,
        10_000,
      )
      await releaseResponse(startMethod, opened)
      const admitted = `已接纳 · Turn ${turnId}`
      await waitForCardText(admitted)
      const settled = await waitFor(async () => {
        const frames = await evaluate(
          'globalThis.harnessWorkspaceCardHeldThreadEvents()',
        )
        assert(Array.isArray(frames))
        return frames
          .map((frame) => ThreadEventNotificationSchema.parse(frame).params)
          .find(
            ({ event }) =>
              event.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
          )
      }, 10_000)
      assert.equal(settled.event.threadId, threadId)
      assert('turnId' in settled.event && settled.event.turnId === turnId)
      const binding = ThreadSubscribeResultSchema.parse(
        await evaluate(
          'globalThis.harnessWorkspaceCardEvidence.threadSubscription',
        ),
      )
      assert.equal(binding.subscriptionId, settled.subscriptionId)

      // 同一连接仍能接收撤权提示，保持原订阅直到交付待发事实。
      await evaluate(
        `globalThis.harnessWorkspaceCardDropNativeRevokeReceipt(${JSON.stringify(workspaceId)})`,
        1500,
        true,
      )
      await waitForCardText('当前没有工作区授权')
      await Bun.sleep(1_000)
      const wireCalls = async () =>
        (await evaluate('globalThis.harnessWorkspaceCardCalls')) as {
          method: string
          params?: object
        }[]
      assert.deepEqual(
        (await wireCalls()).filter(({ method }) => method === subscribeMethod),
        [
          {
            method: subscribeMethod,
            params: { threadId, afterSeq: acceptedSeq },
          },
        ],
      )
      assert(!(await wireCalls()).some(({ method }) => method === readMethod))
      await evaluate('globalThis.harnessWorkspaceCardReleaseThreadEvents()')
      await waitForHeldResponse(readMethod, opened)
      await waitForCardText(admitted)
      const snapshot = TurnReadResultSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${readMethod}')`,
        ),
      )
      assert.equal(snapshot.turn.threadId, threadId)
      assert.equal(snapshot.turn.turnId, turnId)
      assert.equal(snapshot.turn.acceptedSeq, acceptedSeq)
      assert.equal(snapshot.turn.status, 'completed')
      assert(snapshot.throughSeq >= settled.event.seq)
      await releaseResponse(readMethod, opened)
      await waitForCardText(`已完成 · Turn ${turnId}`)
      await waitFor(
        async () =>
          (await wireCalls()).some(
            ({ method }) => method === unsubscribeMethod,
          ) || undefined,
        10_000,
      )
      const frames = await wireCalls()
      assert.deepEqual(
        frames.filter(
          ({ method }) => method === readMethod || method === unsubscribeMethod,
        ),
        [
          { method: readMethod, params: { threadId, turnId } },
          {
            method: unsubscribeMethod,
            params: { threadId, subscriptionId: settled.subscriptionId },
          },
        ],
      )
      for (const method of [
        'initialize',
        'workspace/read/grant/watch',
        startMethod,
        subscribeMethod,
      ])
        assert.equal(frames.filter((call) => call.method === method).length, 1)
      assert.equal(await evaluate(`Boolean(${button('查看结果')})`), false)
      console.log(
        'Signed workspace Turn events PASS: one socket, no periodic reads, committed replay triggers the exact Turn read and unsubscribe',
      )
      return { port: evidence.port, workspaceTurnIds: [turnId] }
    }

    async function verifyRestoredTurnEvents(entry: RestoredTurnEntry) {
      const gate = join(dirname(workspaceRoot), 'workspace-dispatch.gate')
      const startMethod = 'workspace/read/start'
      const readMethod = 'turn/read'
      const subscribeMethod = 'thread/subscribe'
      const unsubscribeMethod = 'thread/unsubscribe'
      const grantLabel = '已有工作区授权'
      const interruptLabel = restoredTurnLabels['pending-interrupt']
      const checksAdmission = entry === 'check-admission'
      const samePage =
        checksAdmission || entry === 'resume' || entry === 'resume-interrupt'
      const checksInterrupt =
        entry === 'pending-interrupt' || entry === 'resume-interrupt'
      using db = new Database(sqlitePath, { readonly: true })
      const status = db.query<{ status: string }, [string]>(
        'SELECT status FROM harness_turns WHERE turn_id = ?',
      )
      async function submitForRecovery() {
        if (entry === 'pending-admission' || checksAdmission) {
          const original = await interruptedSubmit('receipt')
          const receipt = TurnStartResultSchema.parse(
            await evaluate('globalThis.harnessWorkspaceCardEvidence.receipt'),
          )
          assert.equal(receipt.threadId, original.threadId)
          return { receipt, original }
        }
        await holdNextResponse(startMethod, opened)
        await fillPath()
        await clickCard('提交读取')
        await waitForHeldResponse(startMethod, opened)
        const receipt = TurnStartResultSchema.parse(
          await evaluate(
            `globalThis.harnessWorkspaceCardHeldResult('${startMethod}')`,
          ),
        )
        await releaseResponse(startMethod, opened)
        await waitForCardText(`读取中 · Turn ${receipt.turnId}`)
        if (checksInterrupt) {
          await dropWorkspaceInterrupt()
          const firstPageCalls = (await calls()) as { method: string }[]
          assert.deepEqual(
            firstPageCalls.filter(({ method }) => method === 'turn/interrupt'),
            [
              {
                method: 'turn/interrupt',
                params: { threadId: receipt.threadId, turnId: receipt.turnId },
              },
            ],
          )
        }
        return { receipt }
      }

      function waitForSubscription(previousId?: string) {
        return waitFor(async () => {
          const result = ThreadSubscribeResultSchema.safeParse(
            await evaluate(
              'globalThis.harnessWorkspaceCardEvidence.threadSubscription',
            ),
          )
          if (result.success && result.data.subscriptionId !== previousId)
            return result.data
        }, 10_000)
      }

      async function prepareRecovery() {
        if (!samePage) {
          await reopenCard(grantLabel, false)
          return
        }
        // 截住接纳回执的页面尚未订阅，探针已关闭它的原套接字。
        const previous = checksAdmission
          ? undefined
          : await waitForSubscription()
        if (checksAdmission) await waitForCardText('连接已断开')
        else await disconnectCard()
        await clearCalls()
        await clickCard(reconnectLabel)
        await waitForCardText(grantLabel)
        // 显式换票只查授予，点击续查才读取原 Turn 并建立新订阅。
        assert.deepEqual(await calls(), [{ method: grantMethod }])
        return previous?.subscriptionId
      }

      try {
        const {
          receipt: { threadId, turnId, acceptedSeq },
          original,
        } = await submitForRecovery()
        const runningLabel = `读取中 · Turn ${turnId}`
        const previousSubscriptionId = await prepareRecovery()
        assert.equal(await grantWatches(), 1)

        const originalRead = {
          method: readMethod,
          params: { threadId, turnId },
        }
        await holdNextResponse(readMethod, opened)
        const recoveryLabel = restoredTurnLabels[entry]
        await clickCard(recoveryLabel)
        await waitForHeldResponse(readMethod, opened)
        const start = TurnReadResultSchema.parse(
          await evaluate(
            `globalThis.harnessWorkspaceCardHeldResult('${readMethod}')`,
          ),
        )
        assert.equal(start.turn.threadId, threadId)
        assert.equal(start.turn.turnId, turnId)
        assert.equal(start.turn.acceptedSeq, acceptedSeq)
        assert.equal(start.turn.status, 'running')
        assert(start.throughSeq > acceptedSeq)
        // 恢复页只读核对原请求或原 Turn，零重发接纳或取消。
        const recoveryCalls = [
          { method: grantMethod },
          ...(original
            ? [{ method: 'workspace/read/admission', params: original }]
            : []),
          originalRead,
        ]
        assert.deepEqual(await calls(), recoveryCalls)

        const beforeReplay = [
          ...recoveryCalls,
          {
            method: subscribeMethod,
            params: { threadId, afterSeq: start.throughSeq },
          },
        ]
        await evaluate('globalThis.harnessWorkspaceCardHoldThreadEvents()')
        if (entry === 'resume-interrupt') {
          await releaseResponse(readMethod, opened)
          await waitForSubscription(previousSubscriptionId)
          // 活跃观察中再次核对原 Turn，仍只占用原订阅。
          await holdNextResponse(readMethod, opened)
          await clickCard(recoveryLabel)
          await waitForHeldResponse(readMethod, opened)
          await releaseResponse(readMethod, opened)
          beforeReplay.push(originalRead)
        }
        // 普通续查在交付运行快照前结算。取消续查在活跃观察中结算。
        await rm(gate)
        await waitFor(
          async () => status.get(turnId)?.status === 'completed' || undefined,
          10_000,
        )
        if (entry !== 'resume-interrupt')
          await releaseResponse(readMethod, opened)
        await waitForCardText(runningLabel)
        const settled = await waitFor(async () => {
          const frames = await evaluate(
            'globalThis.harnessWorkspaceCardHeldThreadEvents()',
          )
          assert(Array.isArray(frames))
          return frames
            .map((frame) => ThreadEventNotificationSchema.parse(frame).params)
            .find(
              ({ event }) =>
                event.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
            )
        }, 10_000)
        assert.equal(settled.event.threadId, threadId)
        assert('turnId' in settled.event && settled.event.turnId === turnId)
        assert(settled.event.seq > start.throughSeq)
        const subscription = await waitForSubscription(previousSubscriptionId)
        assert.equal(subscription.afterSeq, start.throughSeq)
        assert.equal(subscription.subscriptionId, settled.subscriptionId)
        await Bun.sleep(900)
        assert.deepEqual(await calls(), beforeReplay)
        if (checksInterrupt) {
          // 非终态快照与暂缓的事件都不能提前结清原尝试。
          assert.equal(
            await evaluate(`chrome.storage.session.get('harness.workspace.pending-interrupt')
              .then(items => items['harness.workspace.pending-interrupt']?.entries?.length)`),
            1,
          )
        }
        await evaluate('globalThis.harnessWorkspaceCardReleaseThreadEvents()')
        const completedLabel = `已完成 · Turn ${turnId}`
        await waitForCardText(completedLabel)
        const frames = await waitFor(async () => {
          const frames = (await calls()) as { method: string }[]
          return frames.some(({ method }) => method === unsubscribeMethod)
            ? frames
            : undefined
        }, 10_000)
        assert.deepEqual(frames, [
          ...beforeReplay,
          originalRead,
          {
            method: unsubscribeMethod,
            params: { threadId, subscriptionId: subscription.subscriptionId },
          },
        ])
        const allCalls = (await evaluate(
          'globalThis.harnessWorkspaceCardCalls',
        )) as { method: string }[]
        assert.equal(
          allCalls.filter(({ method }) => method === 'initialize').length,
          1,
        )

        await reopenCard(grantLabel, false)
        if (checksInterrupt) {
          assert.equal(
            await evaluate(`Boolean(${button(interruptLabel)})`),
            false,
          )
          assert.equal(
            await evaluate(`chrome.storage.session.get('harness.workspace.pending-interrupt')
              .then(items => Object.hasOwn(items, 'harness.workspace.pending-interrupt'))`),
            false,
          )
        }
        await clickCard('查看上次读取')
        await waitForCardText(completedLabel)
        assert.deepEqual(await calls(), [{ method: grantMethod }, originalRead])
        console.log(
          `Signed workspace restored Turn events PASS (${entry}): original snapshot cursor, replay across the handoff, one exact refresh and unsubscribe`,
        )
        return { port: evidence.port, workspaceTurnIds: [turnId] }
      } finally {
        await rm(gate, { force: true })
      }
    }

    await evaluate(cardScript)
    await waitForCardText('已有工作区授权')
    if (workspace.mode === 'seeded-turn-events')
      return await verifySubmittedTurnEvents(workspaceId)
    const restoredEntry = restoredTurnEntries[workspace.mode]
    if (restoredEntry) return await verifyRestoredTurnEvents(restoredEntry)

    if (workspace.mode === 'seeded-admission-dismiss') {
      const accepted = await interruptedSubmit('receipt')
      const receipt = TurnStartResultSchema.parse(
        await evaluate('globalThis.harnessWorkspaceCardEvidence.receipt'),
      )
      assert.equal(receipt.threadId, accepted.threadId)
      await reopenCard()
      const unsent = await interruptedSubmit('request')
      assert.notEqual(accepted.threadId, unsent.threadId)
      await reopenCard()
      const peer = await openSiblingCard()
      const dismissButtons = `document.querySelectorAll('${cardId} button[aria-label$="条待核对记录"]')`
      function waitForRows(count: number, page = opened) {
        return waitFor(
          async () =>
            (await evaluate(`${dismissButtons}.length`, 1500, false, page)) ===
              count || undefined,
          10_000,
        )
      }
      const readLocalRegistry = () =>
        evaluate(`{
          const key = 'harness.workspace.pending-admission';
          chrome.storage.session.get(key).then(stored => stored[key]);
        }`)
      assert.deepEqual(
        await evaluate(`{
          const key = 'harness.workspace.pending-admission';
          chrome.storage.session.get(key).then(stored =>
            stored[key]?.entries.map(entry => entry.request));
        }`),
        [unsent, accepted],
      )
      await waitForRows(2)
      await waitForRows(2, peer)
      await clearCalls()
      await clearCalls(peer)
      // 首行是最新登记，先移除真实未送达的请求。
      await evaluate(`${dismissButtons}[0].click()`)
      await waitForRows(1)
      await waitForRows(1, peer)
      assert.deepEqual(await readLocalRegistry(), {
        entries: [
          {
            hostEpoch,
            profileId: evidence.initial.session.profileId,
            subjectId: evidence.initial.session.subjectId,
            request: accepted,
            admissionOrder: 1,
          },
        ],
        lastAdmissionOrder: 2,
      })
      assert.deepEqual(await calls(), [])
      assert.deepEqual(await calls(peer), [])

      // 另一页可移除已接纳但未取得回执的记录，原执行由 Host 收尾。
      await evaluate(`${dismissButtons}[0].click()`, 1500, false, peer)
      await waitForRows(0)
      await waitForRows(0, peer)
      assert.deepEqual(await readLocalRegistry(), {
        entries: [],
        lastAdmissionOrder: 2,
      })
      assert.deepEqual(await calls(), [])
      assert.deepEqual(await calls(peer), [])
      await reopenCard()
      await waitForRows(0)
      assert.deepEqual(await readLocalRegistry(), {
        entries: [],
        lastAdmissionOrder: 2,
      })
      return {
        port: evidence.port,
        workspaceTurnIds: [receipt.turnId],
        unsentWorkspaceThreadId: unsent.threadId,
      }
    }
    if (
      workspace.mode === 'seeded-admission-retry' ||
      workspace.mode === 'seeded-admission-retry-race'
    ) {
      const grantMethod = 'workspace/read/grant/current'
      const startMethod = 'workspace/read/start'
      const admissionMethod = 'workspace/read/admission'
      const original = await interruptedSubmit('request')
      await reopenCard()

      async function recoverBeforeRetry(page = opened) {
        await clearCalls(page)
        await clickCard('核对上次未确认的读取', false, page)
        await waitForCardText('当前未查到上次接纳回执', page)
        assert.deepEqual(await calls(page), [
          { method: admissionMethod, params: original },
        ])
        assert.deepEqual(
          await evaluate(
            `{
              const input = document.querySelector('${cardId} input');
              ({ path: input.value, locked: input.disabled });
            }`,
            1500,
            false,
            page,
          ),
          { path: original.path, locked: true },
        )
      }
      const readOriginalTurns = () => {
        using db = new Database(sqlitePath, { readonly: true })
        return db
          .query<{ turn_id: string }, [string]>(
            'SELECT turn_id FROM harness_turns WHERE thread_id = ?',
          )
          .all(original.threadId)
      }
      await recoverBeforeRetry()
      const racing = workspace.mode === 'seeded-admission-retry-race'
      let sender = opened
      if (racing) {
        sender = await openSiblingCard()
        await recoverBeforeRetry(sender)
        // 第一页的授予回执在途，第二页先以同一原请求完成接纳。
        await clearCalls()
        await holdNextResponse(grantMethod, opened)
        await clickCard('重试原请求')
        await waitForHeldResponse(grantMethod, opened)
        assert.deepEqual(await calls(), [{ method: grantMethod }])
      } else {
        await clearCalls()
        await clickCard('返回待核对列表')
        await recoverBeforeRetry()
      }
      assert.deepEqual(readOriginalTurns(), [])
      await clearCalls(sender)
      await holdNextResponse(startMethod, sender)
      await clickCard('重试原请求', false, sender)
      await waitForHeldResponse(startMethod, sender)
      assert.deepEqual(await calls(sender), [
        { method: grantMethod },
        { method: startMethod, params: original },
      ])
      const receipt = TurnStartResultSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${startMethod}')`,
          1500,
          false,
          sender,
        ),
      )
      assert.equal(receipt.threadId, original.threadId)
      await releaseResponse(startMethod, sender)
      const complete = `已完成 · Turn ${receipt.turnId}`
      await waitForCardText(complete, sender)
      assert.deepEqual(readOriginalTurns(), [{ turn_id: receipt.turnId }])
      if (racing) {
        await releaseResponse(grantMethod, opened)
        await waitForCardText(complete)
        assert.deepEqual(await calls(), [
          { method: grantMethod },
          { method: admissionMethod, params: original },
          {
            method: 'turn/read',
            params: { threadId: original.threadId, turnId: receipt.turnId },
          },
        ])
      }
      console.log(
        `Signed workspace admission retry PASS (${racing ? 'other page confirmed' : 'unsent original'}): original inputs, zero Turns before retry, one original Turn`,
      )
      return { port: evidence.port, workspaceTurnIds: [receipt.turnId] }
    }
    if (workspace.mode === 'seeded-admission-parallel') {
      const startMethod = 'workspace/read/start'
      const admissionMethod = 'workspace/read/admission'
      const first = await interruptedSubmit('receipt')
      const firstReceipt = TurnStartResultSchema.parse(
        await evaluate('globalThis.harnessWorkspaceCardEvidence.receipt'),
      )
      assert.equal(firstReceipt.threadId, first.threadId)
      // 用独立签名读确认 A 终态，让重开页只需一次原 Turn 快照。
      assert.equal(
        (await readWorkspaceCompletion(firstReceipt)).turn.status,
        'completed',
      )

      const peer = await openSiblingCard()
      await fillPath(peer)
      await holdNextResponse(startMethod, peer)
      await clickCard('提交读取', false, peer)
      await waitForHeldResponse(startMethod, peer)
      const second = WorkspaceReadStartParamsSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardCalls.find(call => call.method === '${startMethod}')?.params`,
          1500,
          false,
          peer,
        ),
      )
      const secondReceipt = TurnStartResultSchema.parse(
        await evaluate(
          `globalThis.harnessWorkspaceCardHeldResult('${startMethod}')`,
          1500,
          false,
          peer,
        ),
      )
      assert.equal(secondReceipt.threadId, second.threadId)
      assert.notEqual(first.threadId, second.threadId)
      assert.notEqual(first.clientRequestId, second.clientRequestId)

      // 两个真实 Host 接纳都已发生，B 回执交付前先核对两份原输入并存。
      const pendingRequests = () =>
        evaluate(`{
          const key = 'harness.workspace.pending-admission';
          chrome.storage.session.get(key).then(stored =>
            (stored[key]?.entries ?? []).map(entry => entry.request));
        }`)
      assert.deepEqual(await pendingRequests(), [second, first])
      await releaseResponse(startMethod, peer)
      const completedLabel = (turnId: string) => `已完成 · Turn ${turnId}`
      await waitForCardText(completedLabel(secondReceipt.turnId), peer)
      assert.deepEqual(await pendingRequests(), [first])

      await reopenCard()
      await clearCalls()
      await clickCard('核对上次未确认的读取')
      await waitForCardText(completedLabel(firstReceipt.turnId))
      const turnTarget = ({ threadId, turnId }: typeof firstReceipt) => ({
        threadId,
        turnId,
      })
      assert.deepEqual(await calls(), [
        { method: admissionMethod, params: first },
        { method: 'turn/read', params: turnTarget(firstReceipt) },
      ])
      assert.deepEqual(await pendingRequests(), [])

      // 核对的是较早接纳，最近确认入口仍定位已经确认的 B。
      await reopenCard()
      await clearCalls()
      await clickCard('查看上次读取')
      await waitForCardText(completedLabel(secondReceipt.turnId))
      assert.deepEqual(await calls(), [
        { method: 'turn/read', params: turnTarget(secondReceipt) },
      ])
      console.log(
        'Signed workspace parallel admission PASS: two original requests, older receipt recovered after reopen, newer receipt retained',
      )
      return {
        port: evidence.port,
        workspaceTurnIds: [firstReceipt.turnId, secondReceipt.turnId],
      }
    }
    const unsent = await interruptedSubmit('request')
    await clearCalls()
    await clickCard('核对原回执')
    await waitForCardText('当前未查到原接纳回执')
    assert.deepEqual(await calls(), [
      { method: 'workspace/read/admission', params: unsent },
    ])
    await reopenCard()
    await clearCalls()
    await clickCard('核对上次未确认的读取')
    await waitForCardText('当前未查到上次接纳回执')
    assert.deepEqual(await calls(), [
      { method: 'workspace/read/admission', params: unsent },
    ])
    await clickCard('返回待核对列表')

    await clearCalls()
    const original = await interruptedSubmit('receipt')
    const receipt = TurnStartResultSchema.parse(
      await evaluate('globalThis.harnessWorkspaceCardEvidence.receipt'),
    )
    assert.equal(receipt.threadId, original.threadId)
    assert.notEqual(original.threadId, unsent.threadId)
    const read = (await evaluate(
      `globalThis.harnessReadWorkspaceProbe(${JSON.stringify(receipt)})`,
      20_000,
    )) as {
      snapshot: TurnReadResult
      preview: WorkspaceReadResult
      repeatedPreview: WorkspaceReadResult
    }
    const target = { threadId: receipt.threadId, turnId: receipt.turnId }
    assert.equal(read.snapshot.turn.turnId, receipt.turnId)
    assert.equal(read.snapshot.turn.acceptedSeq, receipt.acceptedSeq)
    assert.equal(read.snapshot.turn.status, 'completed')
    assert(!JSON.stringify(read.snapshot).includes(workspace.contents))
    assert.deepEqual(read.preview, {
      ...target,
      text: workspace.contents,
      bytes: Buffer.byteLength(workspace.contents),
      omittedBytes: 0,
    })
    assert.deepEqual(read.repeatedPreview, read.preview)
    // 真实文件改写后，跨页预览仍只读取原 Turn 已经提交的正文。
    await writeFile(join(workspaceRoot, filename), 'Later file revision')

    async function previewRestoredTurn() {
      assert.equal(await shownPreview(), null)
      await clearCalls()
      await clickCard('查看结果')
      await waitForCardText('结果预览')
      assert.equal(await shownPreview(), contents)
      assert.deepEqual(await calls(), [
        { method: 'workspace/read/result', params: target },
      ])
    }

    await reopenCard()
    await clearCalls()
    await clickCard(`核对第 1 条未确认的读取 · ${filename}`)
    const completedStatus = `已完成 · Turn ${receipt.turnId}`
    await waitForCardText(completedStatus)
    assert.deepEqual(await calls(), [
      { method: 'workspace/read/admission', params: original },
      { method: 'turn/read', params: target },
    ])
    await previewRestoredTurn()

    // 提升后再次重开，已确认回执独立恢复同一份预览。
    await reopenCard()
    await clearCalls()
    await clickCard('核对上次未确认的读取')
    await waitForCardText('当前未查到上次接纳回执')
    assert.deepEqual(await calls(), [
      { method: 'workspace/read/admission', params: unsent },
    ])
    await clickCard('返回待核对列表')
    await clearCalls()
    await clickCard('查看上次读取')
    await waitForCardText(completedStatus)
    assert.deepEqual(await calls(), [{ method: 'turn/read', params: target }])
    await previewRestoredTurn()

    // 两个接收页分别显示旧正文和等待旧结果，由独立设置页更换和撤销授予。
    async function openSiblingCard() {
      const peer = await openPage()
      await waitForExtension(peer)
      await evaluate(cardScript, 1500, false, peer)
      await waitForCardText('已有工作区授权', peer)
      return peer
    }
    function holdNextResponse(method: string, peer: ExtensionPage) {
      return evaluate(
        `globalThis.harnessWorkspaceCardHoldNextResponse(${JSON.stringify(method)})`,
        1500,
        false,
        peer,
      )
    }
    function waitForHeldResponse(
      method: string,
      peer: ExtensionPage,
      timeout = 10_000,
    ) {
      return waitFor(
        async () =>
          (await evaluate(
            `globalThis.harnessWorkspaceCardHasHeldResponse(${JSON.stringify(method)})`,
            1500,
            false,
            peer,
          )) === true || undefined,
        timeout,
      )
    }
    async function releaseResponse(
      method: string,
      peer: ExtensionPage,
      replay?: TurnReadResult,
    ) {
      assert.equal(
        await evaluate(
          `globalThis.harnessWorkspaceCardReleaseResponse(${JSON.stringify(method)}, ${JSON.stringify(replay)})`,
          1500,
          false,
          peer,
        ),
        true,
      )
    }
    // 保持签名设置页打开，验证连接结束先清理已展示正文及旧授予。
    await clearCalls()
    await disconnectCard()
    assert.equal(await shownPreview(), null)
    assert.equal(await evaluate(`Boolean(${button('查看结果')})`), false)
    assert.equal(
      await evaluate('globalThis.harnessWorkspaceCardCalls.length'),
      0,
    )
    await waitForCardText(completedStatus)

    await holdNextResponse(grantMethod, opened)
    await clickCard(reconnectLabel)
    await waitForHeldResponse(grantMethod, opened)
    assert.deepEqual(await calls(), [{ method: grantMethod }])
    await disconnectCard()
    await releaseResponse(grantMethod, opened)
    await waitForCardText('连接已断开')
    assert.equal(await evaluate(`Boolean(${button('查看结果')})`), false)

    async function reconnectReadOnly() {
      await clearCalls()
      await clickCard(reconnectLabel)
      await waitForCardText('已有工作区授权')
      assert.equal(await shownPreview(), null)
      assert.deepEqual(await calls(), [{ method: grantMethod }])
      assert.equal(
        await evaluate(
          "globalThis.harnessWorkspaceCardCalls.filter(call => call.method === 'initialize').length",
        ),
        1,
      )
    }
    await reconnectReadOnly()
    await previewRestoredTurn()
    await clearCalls()
    await holdNextResponse(previewMethod, opened)
    await clickCard('查看结果')
    await waitForHeldResponse(previewMethod, opened)
    await disconnectCard()
    await releaseResponse(previewMethod, opened)
    assert.equal(await shownPreview(), null)
    assert.deepEqual(await calls(), [{ method: previewMethod, params: target }])
    await reconnectReadOnly()
    await previewRestoredTurn()
    console.log(
      'Signed workspace socket loss PASS: displayed and pending previews cleared, stale grant dropped, read-only ticket renewal',
    )

    const actor = await openSiblingCard()
    await disconnectCard(actor)
    const waiting = await openSiblingCard()
    await clickCard('查看上次读取', false, waiting)
    await waitForCardText(completedStatus, waiting)
    await holdNextResponse(previewMethod, waiting)
    await clickCard('查看结果', false, waiting)
    await waitForHeldResponse(previewMethod, waiting)
    await holdNextResponse(grantMethod, waiting)

    const revoke = `globalThis.harnessWorkspaceRevokeProbe(${JSON.stringify(workspaceId)})`
    await assert.rejects(evaluate(revoke, 20_000), /撤销工作区授权未确认/)
    await clearCalls()
    await clearCalls(waiting)
    let grantToRevoke = workspaceId
    if (workspace.mode === 'picker') {
      console.log(
        `Select the test directory in the Chromium picker: ${workspaceRoot}`,
      )
      await clickCard('选择工作区', true, actor)
      // 目录对话框由桌面确认，等待期限仅适用于交互式验收。
      await waitForHeldResponse(grantMethod, waiting, 180_000)
      await waitFor(
        async () => (await shownPreview()) === null || undefined,
        10_000,
      )
      await waitForCardText('已有工作区授权')
      assert.deepEqual(await calls(), [{ method: grantMethod }])
      assert.deepEqual(await calls(waiting), [{ method: grantMethod }])
      assert.equal(await evaluate(`Boolean(${button('查看结果')})`), false)
      await waitForCardText('正在查询工作区授权', waiting)
      await releaseResponse(previewMethod, waiting)
      assert.equal(await shownPreview(waiting), null)
      const replacementId = await evaluate(
        `globalThis.harnessWorkspaceCardHeldResult(${JSON.stringify(grantMethod)}).workspaceId`,
        1500,
        false,
        waiting,
      )
      assert(typeof replacementId === 'string')
      assert.notEqual(replacementId, workspaceId)
      grantToRevoke = replacementId
      await clearCalls()
      await clearCalls(waiting)
    }
    await clearCalls(actor)
    // 发起页丢弃原生回执和 WXT 提示，两个签名连接仍能感知撤权。
    await evaluate(
      `globalThis.harnessWorkspaceCardDropNativeRevokeReceipt(${JSON.stringify(grantToRevoke)})`,
      20_000,
      true,
      actor,
    )
    await waitForCardText('当前没有工作区授权')
    assert.equal(await shownPreview(), null)
    if (workspace.mode === 'seeded') {
      await waitForHeldResponse(grantMethod, waiting)
      await waitForCardText('正在查询工作区授权', waiting)
      await releaseResponse(previewMethod, waiting)
      assert.equal(await shownPreview(waiting), null)
    } else await waitForCardText('当前没有工作区授权', waiting)
    await releaseResponse(grantMethod, waiting)
    await waitForCardText('当前没有工作区授权', waiting)
    assert.deepEqual(await calls(), [{ method: grantMethod }])
    assert.deepEqual(await calls(waiting), [{ method: grantMethod }])
    assert.deepEqual(await calls(actor), [])
    await waitForCardText(completedStatus)
    await waitForCardText(completedStatus, waiting)
    assert.equal(await shownPreview(waiting), null)
    await disconnectCard(waiting)
    await clearCalls(waiting)
    await clickCard(reconnectLabel, false, waiting)
    await waitForCardText('当前没有工作区授权', waiting)
    await waitForCardText(completedStatus, waiting)
    assert.equal(
      await evaluate(`Boolean(${button('查看结果')})`, 1500, false, waiting),
      false,
    )
    assert.deepEqual(await calls(waiting), [{ method: grantMethod }])
    await disconnectCard(waiting)
    assert.equal(await evaluate(revoke, 20_000, true), false)
    const readOriginal = `globalThis.harnessWorkspaceAfterRevokeProbe(${JSON.stringify(original)}, ${JSON.stringify(receipt)})`
    assert.deepEqual(await evaluate(readOriginal, 20_000), {
      preview: HARNESS_ERROR_CODES.STALE_RESOURCE,
      turnId: receipt.turnId,
      status: 'completed',
      admission: receipt,
      workspaceId: null,
    })
    console.log(
      'Cross-tab workspace grant PASS: Host notification without native callback, displayed and late previews cleared, stale grant reply dropped',
    )
    return {
      port: evidence.port,
      workspaceTurnIds: [receipt.turnId],
      unsentWorkspaceThreadId: unsent.threadId,
    }
  } finally {
    probe.close()
  }
}

/** 用公开 RPC 在原审批处断线再续接，核对父子 Turn 与原子工具 Item。 */
async function verifyClientSnapshot(
  wire: ReturnType<typeof connectWire>,
  hostEpoch: string,
  turnInput: object,
) {
  const initialization = await wire.initialize()
  assert.equal(initialization.hostEpoch, hostEpoch)
  assert.equal(initialization.session.profileId, 'integration-profile')
  assert.equal(initialization.session.subjectId, 'integration-subject')
  const request = { signal: AbortSignal.timeout(12_000) }
  const {
    thread: { threadId },
  } = await wire.result('thread/create', {}, request)
  const { turnId } = await wire.result(
    'turn/start',
    TurnStartParamsSchema.parse({ ...turnInput, threadId }),
    request,
  )
  const target = { threadId, turnId }
  const readEvents = (id: string) =>
    wire.result('events/read', { threadId: id, afterSeq: 0 }, request)
  const approval = await waitFor(async () => {
    const { events } = await readEvents(threadId)
    return events.find((event) => event.type === 'approval/requested')?.payload
      .approval
  }, 4_000)
  assert.equal(approval.turnId, turnId)

  await wire.disconnect()
  const resumed = await wire.client.reconnect()
  assert.equal(resumed.hostEpoch, hostEpoch)
  assert.notEqual(
    resumed.session.connectionId,
    initialization.session.connectionId,
  )
  const { events } = await readEvents(threadId)
  assert.deepEqual(
    events.find((event) => event.type === 'approval/requested')?.payload
      .approval,
    approval,
  )
  const { approvalId, invocationId } = approval
  const decision = await wire.result(
    'approval/respond',
    { ...target, approvalId, invocationId, decision: 'approve_once' },
    request,
  )
  assert.equal(decision.invocationId, invocationId)
  assert.equal(decision.approvalId, approvalId)
  assert.equal(decision.decision, 'approve_once')
  const settled = await waitFor(async () => {
    const { events } = await readEvents(threadId)
    return events.find((event) => event.type === 'turn/settled') && events
  }, 8_000)
  const parent = settled.find((event) => event.type === 'turn/settled')
  assert.equal(parent?.turnId, turnId)
  assert.equal(parent?.payload.turn.status, 'completed')
  const edge = settled.find((event) => event.type === 'delegation/settled')
  assert.equal(edge?.payload.invocationId, invocationId)
  assert.equal(edge?.payload.status, 'completed')
  assert(edge)
  const { childThreadId, childTurnId } = edge.payload.delegation
  const child = await readEvents(childThreadId)
  const snapshots = child.events.flatMap((event) => {
    if (event.type !== 'item/completed' || event.turnId !== childTurnId)
      return []
    const { payload } = event.payload.item
    return payload.type === 'tool_call' && payload.toolName === 'snapshot'
      ? [payload]
      : []
  })
  assert.equal(snapshots.length, 1)
  assert(snapshots[0])
  assert.equal(snapshots[0].status, 'succeeded')
  return snapshots[0].invocationId
}

function probeDocument(page: string, probe?: Probe) {
  // 主文档标记在 iframe 加载后才出现，确保成功用例确实越过了该竞态。
  const selected =
    probe === 'snapshot' ||
    probe === 'client-snapshot' ||
    probe === 'product-snapshot'
      ? `<h1 id="marker"></h1><iframe src="/iframe" onload="document.getElementById('marker').textContent='${marker}'"></iframe>`
      : `<h1>${probe === 'limit' ? '大'.repeat(3000) : marker}</h1>`
  return page === '/iframe'
    ? `<h1>${iframeMarker}</h1>`
    : page === '/replacement'
      ? '<h1>PR15 another document</h1>'
      : `<meta charset="utf-8">${selected}`
}

/** 读取扩展或原编译探针各自的公开 Client 证据。 */
async function verifyClientProbe(
  probe: Probe | undefined,
  profile: string,
  path: string,
  hostEpoch: string,
  extensionId: string | undefined,
  credential: string,
  threads?: ProductThreads,
  workspace?: WorkspaceFixture,
  grantProbe?: SignedSnapshotGrantProbe,
): Promise<{
  port?: number
  wire?: ReturnType<typeof connectWire>
  invocation?: string
  workspaceTurnIds?: readonly string[]
  unsentWorkspaceThreadId?: string
}> {
  if (extensionId) {
    const evidence = await verifyExtensionClient(
      profile,
      path,
      hostEpoch,
      extensionId,
      threads,
      workspace,
      grantProbe,
    )
    assert.equal(await Bun.file(`${path}.client`).exists(), false)
    return evidence
  }
  if (probe !== 'client-snapshot') return {}
  const { url, turnInput } = (await Bun.file(`${path}.client`).json()) as {
    url: string
    turnInput: object
  }
  const endpoint = new URL(url)
  const port = Number(endpoint.port)
  assert.equal(endpoint.hostname, '127.0.0.1')
  assert(port > 0)
  const wire = connectWire(endpoint, credential)
  try {
    const invocation = await verifyClientSnapshot(wire, hostEpoch, turnInput)
    return { port, wire, invocation }
  } catch (error) {
    await wire.close()
    throw error
  }
}

/** 通过 Chromium 的退出流程释放扩展和渲染进程句柄。 */
async function closeChromium(child: Bun.Subprocess, profile: string) {
  if (child.exitCode !== null) return
  let socket: WebSocket | undefined
  const deadline = setTimeout(() => child.kill(), 8000)
  try {
    const { port, endpoint } = await devToolsAddress(profile)
    socket = await sendCommand(
      `ws://127.0.0.1:${port}${endpoint}`,
      'Browser.close',
    )
  } catch {
    child.kill()
  }
  try {
    await child.exited
  } finally {
    socket?.close()
    clearTimeout(deadline)
  }
}

/** 从同一次启动的原生握手日志取得进程和 Host 身份。 */
async function waitForNativeHost(
  child: Bun.Subprocess,
  log: () => Promise<string>,
) {
  const [, pid, hostEpoch] = await waitFor(async () => {
    if (child.exitCode !== null)
      throw new Error(`Chromium exited ${child.exitCode}`)
    return (
      /Harness Native Host ready; generation=\d+ pid=(\d+) hostEpoch=([0-9a-f-]+)/.exec(
        await log(),
      ) ?? undefined
    )
  }, 25_000)
  assert(pid && hostEpoch)
  return { pid, hostEpoch }
}

/** 等待本轮 Profile、原生 Host 和调试入口同时就绪。 */
async function waitForChromiumReady(
  child: Bun.Subprocess,
  log: () => Promise<string>,
  {
    profile,
    path,
    probeDb,
    probe,
  }: {
    profile: string
    path: string
    probeDb: string
    probe: Probe | undefined
  },
) {
  const { pid, hostEpoch } = await waitForNativeHost(child, log)
  if (probe !== 'profile-close') {
    assert.deepEqual(readOwner(path), { host_epoch: hostEpoch })
    process.kill(Number(pid), 0)
  }
  if (probe) assert.equal(await Bun.file(probeDb).exists(), false)
  await waitFor(
    async () =>
      (await Bun.file(join(profile, 'DevToolsActivePort')).exists()) ||
      undefined,
    5_000,
  )
  return { pid, hostEpoch }
}

function extensionIdFor(probe: Probe | undefined) {
  if (probe !== 'extension-client') return undefined
  const id = process.env.HARNESS_C6_NATIVE_EXTENSION_ID
  assert(id && /^[a-p]{32}$/.test(id))
  return id
}

interface ProductThreads {
  readonly selectedId: string
  readonly foreignId: string
  readonly title: string
}

function readOwner(path: string) {
  using db = new Database(path, { readonly: true })
  return db.query('SELECT host_epoch FROM harness_host_ownership').get()
}

/** 从独立连接核对原根 Turn 的主体和已提交摘要。 */
function readStartupProfileSummary(path: string) {
  using db = new Database(path, { readonly: true })
  const target = db
    .query<TurnReadParams, []>(`
    SELECT parent_thread_id AS threadId, parent_turn_id AS turnId
    FROM harness_delegations`)
    .get()
  assert(target)
  const summary = readPresetSummary(path, target.threadId, target.turnId)
  assert(summary)
  const { admission } = readPresetTurn(path, target.turnId)
  return { summary, principal: admission.context.principal }
}

/** 真实签名产品走启动 Profile，验收页只是用户打开的普通 Tab。 */
export async function verifyStartupProfileChromium({
  executable,
  host,
  extensionId,
  directory,
  pythonDomainProbe = false,
  temporaryCredentialsProbe = false,
  collectionServiceProbe = false,
  prepareEnvironment,
}: {
  executable: string
  host: string
  extensionId: string
  directory: string
  pythonDomainProbe?: boolean
  temporaryCredentialsProbe?: boolean
  collectionServiceProbe?: boolean
  prepareEnvironment: (
    path: string,
  ) => Promise<Record<string, string | undefined>>
}) {
  const profile = join(directory, 'profile')
  const selected = 'Profile 2'
  const foreign = 'Profile 3'
  const sqlite = (name: string) =>
    join(profile, name, '.browseros', 'harness-native.sqlite')
  const localState = Bun.file(join(profile, 'Local State'))
  await mkdir(profile, { recursive: true })
  const install = dirname(resolve(executable))
  const hasCollectionService = await Bun.file(
    join(install, 'CollectionService', 'launcher.py'),
  ).exists()
  if (collectionServiceProbe) {
    assert(
      hasCollectionService,
      'Packaged CollectionService/launcher.py required',
    )
    assert(
      await Bun.file(join(install, 'python_runtime', 'python.exe')).exists(),
    )
    assert.equal(collectionListenerPid(), undefined, 'Port 27084 is in use')
  }
  const collectionState = join(profile, 'CollectionService')
  // 沿用取数 smoke_test.py 的离线配置契约，启动真实发行服务。
  const configIni =
    '[remote_logging]\nenabled=false\n[audit_database]\nenabled=false\n'
  const envFile = 'POSTGRES_LOOKUP_ENABLED=false\n'
  const version = createHash('sha256')
    .update(`${configIni}\0${envFile}`)
    .digest('hex')
  let collectionConfigRequests = 0
  using collectionConfig = hasCollectionService
    ? Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (request) => {
          if (
            request.method !== 'POST' ||
            new URL(request.url).pathname !== '/config'
          )
            return new Response(null, { status: 404 })
          collectionConfigRequests++
          return Response.json({
            code: 200,
            data: { config_ini: configIni, env_file: envFile, version },
          })
        },
      })
    : undefined

  function verifyNoCollectionService() {
    assert.equal(
      existsSync(collectionState),
      false,
      'Old service created state or logs',
    )
    assert.equal(
      collectionListenerPid(),
      undefined,
      'Old service opened port 27084',
    )
  }

  async function verifyCollectionReady(evaluate: EvaluateExtension) {
    return waitFor(async () => {
      const { value, error } = await readCollectionServicePreference(evaluate)
      assert.equal(error, null)
      if (value?.state === 'failed' || value?.state === 'port_conflict')
        assert.fail(
          `Legacy collection service reported ${value.state}: ${value.error}`,
        )
      if (value?.state !== 'ready') return
      const pid = value.pid
      assert(pid && Number.isSafeInteger(pid) && pid > 0)
      assert.equal(collectionListenerPid(), pid)
      assert(process.kill(pid, 0), 'Legacy collection process must exist')
      assert(existsSync(join(collectionState, 'logs', 'bootstrap.log')))
      return pid
    }, 120_000)
  }

  async function readLegacyEndpointPrefs() {
    const state = (await localState.json()).browseros?.server
    return Object.fromEntries(
      Object.keys(legacyEndpointPrefs).map((key) => [key, state?.[key]]),
    )
  }
  const isolatedHost = join(directory, 'Harness Host.exe')
  await copyFile(resolve(host), isolatedHost)
  const env = await prepareEnvironment(sqlite(selected))
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) =>
      new Response(probeDocument(new URL(request.url).pathname), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
  })
  const pageUrl = new URL('/selected', server.url).href
  const legacyVisitUrl = new URL('/legacy-history-fixture', server.url).href

  async function launch(
    name: string,
    label: string,
    startupArgs: string[],
    nativeHost: string | null = isolatedHost,
  ) {
    const logPath = join(directory, `${name}-${label}.log`)
    await rm(join(profile, 'DevToolsActivePort'), { force: true })
    const child = Bun.spawn(
      [
        resolve(executable),
        ...(nativeHost
          ? [
              `--harness-native-host=${nativeHost}`,
              '--harness-native-browser-gateway',
            ]
          : ['--disable-browseros-server']),
        `--profile-directory=${name}`,
        `--user-data-dir=${profile}`,
        '--enable-logging=stderr',
        '--remote-debugging-port=0',
        '--disable-background-networking',
        '--no-first-run',
        '--headless',
        ...startupArgs,
      ],
      {
        cwd: dirname(resolve(executable)),
        env: {
          ...env,
          ...(collectionConfig && {
            UNIFIED_CONFIG_SERVICE_URL: new URL('/config', collectionConfig.url)
              .href,
            UNIFIED_CONFIG_SERVICE_TIMEOUT_SECONDS: '2',
            UNIFIED_CONFIG_SERVICE_MAX_ATTEMPTS: '1',
          }),
        },
        stderr: Bun.file(logPath),
        stdout: 'ignore',
        windowsHide: true,
      },
    )
    return { child, log: () => Bun.file(logPath).text() }
  }

  async function waitForStartupDebugging(child: Bun.Subprocess) {
    await waitFor(async () => {
      if (child.exitCode !== null)
        throw new Error(`Chromium exited ${child.exitCode}`)
      return (
        (await Bun.file(join(profile, 'DevToolsActivePort')).exists()) ||
        undefined
      )
    }, 10_000)
  }

  async function seedProfileData() {
    const { child, log } = await launch(
      selected,
      'legacy-data-seed',
      ['about:blank'],
      null,
    )
    try {
      await waitForStartupDebugging(child)
      if (pythonDomainProbe) await verifyLegacyPythonDomain(profile, 'legacy')
      const socket = await openBrowserDevToolsSocket(profile)
      try {
        const request = createDevToolsRequest(socket)
        const targetId = await openProfileFixtureTab(request, legacyVisitUrl)
        const data = await seedLegacyProfileData(request, legacyVisitUrl)
        await closeProfileFixtureTab(request, targetId)
        return data
      } finally {
        socket.close()
      }
    } catch (error) {
      console.error((await log()).split('\n').slice(-35).join('\n'))
      throw error
    } finally {
      await closeChromium(child, profile)
      assert.equal(child.exitCode, 0)
    }
  }

  async function run(
    name: string,
    first = false,
    previous?: StartupProfileGrants,
  ) {
    const path = sqlite(name)
    const { child, log } = await launch(name, first ? 'first' : 'next', [
      first ? pageUrl : 'about:blank',
    ])
    try {
      const { pid, hostEpoch } = await waitForChromiumReady(child, log, {
        profile,
        path,
        probeDb: sqlite('Default'),
        probe: undefined,
      })
      if (first) await verifyNativeLegacyProfileData(profile, legacyData)
      if (first && pythonDomainProbe)
        await verifyLegacyPythonDomain(profile, 'native')
      const preferences = await Bun.file(
        join(profile, name, 'Preferences'),
      ).json()
      const profileId = preferences.browseros
        ?.harness_native_profile_id as unknown
      assert(typeof profileId === 'string')
      assert.match(
        profileId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
      const client = await verifyExtensionClient(
        profile,
        path,
        hostEpoch,
        extensionId,
        undefined,
        undefined,
        first
          ? { pageUrl, delayReceipt: false, browserTurnCard: 'approve' }
          : undefined,
        {
          principal: { profileId, subjectId: `local:${profileId}` },
          ...(previous && { previous }),
          temporaryCredentialsProbe: first && temporaryCredentialsProbe,
          collectionServiceProbe: first && collectionServiceProbe,
        },
      )
      if (first && collectionServiceProbe) verifyNoCollectionService()
      await closeChromium(child, profile)
      assert.equal(child.exitCode, 0)
      if (first && collectionServiceProbe) verifyNoCollectionService()
      await verifyNativeExit(await log(), pid, path, client, undefined, 0)
      return { hostEpoch, profileId, previous: client.startupEvidence }
    } catch (error) {
      console.error((await log()).split('\n').slice(-35).join('\n'))
      throw error
    } finally {
      await closeChromium(child, profile)
    }
  }

  // 私密窗口会先加载普通 Profile，检查该 Profile 没有获得主体或 SQLite。
  async function verifyPrivateStartup(
    mode: '--incognito' | '--guest',
    name: string,
  ) {
    const { child, log } = await launch(name, mode.slice(2), [
      mode,
      'about:blank',
    ])
    try {
      await waitForStartupDebugging(child)
      await closeChromium(child, profile)
      assert.equal(child.exitCode, 0)
      assert.doesNotMatch(await log(), /Harness Native Host ready/)
      for (const target of [name, 'Default', 'Guest Profile']) {
        const preferences = Bun.file(join(profile, target, 'Preferences'))
        if (await preferences.exists()) {
          assert.equal(
            (await preferences.json()).browseros?.harness_native_profile_id,
            undefined,
          )
        }
        assert.equal(await Bun.file(sqlite(target)).exists(), false)
      }
    } catch (error) {
      console.error((await log()).split('\n').slice(-35).join('\n'))
      throw error
    } finally {
      await closeChromium(child, profile)
    }
  }

  // 启动失败和传统模式共用同一份预置旧配置及已安装的签名页。
  async function verifyEndpointStartup(mode: 'native' | 'legacy') {
    const missingHost = join(directory, 'Missing Harness Host.exe')
    let collectionPid: number | undefined
    const { child, log } = await launch(
      selected,
      `endpoints-${mode}`,
      mode === 'legacy'
        ? [
            `--browseros-cdp-port=${legacyEndpointPrefs.cdp_port}`,
            `--browseros-server-port=${legacyEndpointPrefs.server_port}`,
            `--browseros-proxy-port=${legacyEndpointPrefs.proxy_port}`,
            'about:blank',
          ]
        : ['about:blank'],
      mode === 'native' ? missingHost : null,
    )
    try {
      await waitForStartupDebugging(child)
      if (mode === 'native') {
        await waitFor(async () => {
          if (child.exitCode !== null)
            throw new Error(`Chromium exited ${child.exitCode}`)
          return (
            /Failed to launch Harness Native Host/.test(await log()) ||
            undefined
          )
        }, 10_000)
      }
      const probe = await createExtensionProbe(profile, extensionId)
      try {
        const page = await probe.openPage()
        await probe.waitForExtension(page)
        const evaluate: EvaluateExtension = (expression, timeout, gesture) =>
          probe.evaluate(page, expression, timeout, gesture)
        if (collectionServiceProbe) {
          if (mode === 'native') {
            await verifyNativeCollectionPreference(evaluate)
            verifyNoCollectionService()
          } else {
            collectionPid = await verifyCollectionReady(evaluate)
          }
        }
        await verifyLegacyEndpointPreferences(evaluate, mode)
        await verifyLegacyBrowserCommands(profile, evaluate, mode, page.id)
        await verifyLegacyTargetInfo(profile, evaluate, mode)
        await verifyLegacyTemporaryCredentials(
          profile,
          evaluate,
          mode,
          temporaryCredentialsProbe,
        )
        if (mode === 'legacy') {
          const socket = await openBrowserDevToolsSocket(profile)
          try {
            await verifyLegacyProfileDataUnchanged(
              createDevToolsRequest(socket),
              legacyData,
            )
          } finally {
            socket.close()
          }
        }
        await probe.closePage(page)
      } finally {
        probe.close()
      }
      if (mode === 'native')
        await verifyNativeLegacyProfileData(profile, legacyData)
      if (pythonDomainProbe) await verifyLegacyPythonDomain(profile, mode)
      await closeChromium(child, profile)
      assert.equal(child.exitCode, 0)
      assert.doesNotMatch(await log(), /Harness Native Host ready/)
      if (collectionServiceProbe && mode === 'native')
        verifyNoCollectionService()
      const stoppedCollectionPid = collectionPid
      if (stoppedCollectionPid !== undefined) {
        assert.equal(collectionListenerPid(), undefined)
        assert.throws(() => process.kill(stoppedCollectionPid, 0), {
          code: 'ESRCH',
        })
      }
    } catch (error) {
      console.error((await log()).split('\n').slice(-35).join('\n'))
      throw error
    } finally {
      await closeChromium(child, profile)
    }
  }

  const seededData = await seedProfileData()
  const seededCollectionConfigRequests = collectionConfigRequests
  if (collectionServiceProbe) {
    // 原传统启动用于预置书签历史，隔离它的旧服务产物再检查 Native。
    if (existsSync(collectionState))
      await rename(collectionState, join(directory, 'collection-seed'))
    verifyNoCollectionService()
  }
  const historyPath = join(profile, selected, 'History')
  const historyBefore = readPersistedFixtureVisits(historyPath, legacyVisitUrl)
  const lastVisit = historyBefore[0]
  assert(lastVisit)
  assert.equal(String(lastVisit.urlId), seededData.visit.id)
  const legacyData = {
    ...seededData,
    visit: { ...seededData.visit, lastVisitTime: lastVisit.visitTime },
  }
  // 传统模式即使跳过 Sidecar 也会保存探测到的端口。建好样本后再设定门禁基线。
  const seededState = await localState.json()
  await Bun.write(
    localState,
    JSON.stringify({
      ...seededState,
      browseros: {
        ...seededState.browseros,
        server: { ...seededState.browseros?.server, ...legacyEndpointPrefs },
      },
    }),
  )
  assert.equal(await Bun.file(sqlite(selected)).exists(), false)
  const first = await run(selected, true)
  assert(first.previous)
  const original = readStartupProfileSummary(sqlite(selected))
  assert.deepEqual(original.principal, {
    profileId: first.profileId,
    subjectId: `local:${first.profileId}`,
  })
  assert.equal(original.summary.text, browserPresetRootSummary)
  const restarted = await run(selected, false, first.previous)
  assert.equal(restarted.profileId, first.profileId)
  assert.notEqual(restarted.hostEpoch, first.hostEpoch)
  assert.deepEqual(readStartupProfileSummary(sqlite(selected)), original)
  const other = await run(foreign)
  assert.notEqual(other.profileId, first.profileId)
  assert.notEqual(other.hostEpoch, restarted.hostEpoch)
  await verifyPrivateStartup('--incognito', 'Profile 4')
  await verifyPrivateStartup('--guest', 'Profile 5')
  assert.deepEqual(await readLegacyEndpointPrefs(), legacyEndpointPrefs)
  await verifyEndpointStartup('native')
  if (collectionServiceProbe)
    assert.equal(collectionConfigRequests, seededCollectionConfigRequests)
  assert.deepEqual(await readLegacyEndpointPrefs(), legacyEndpointPrefs)
  assert.deepEqual(
    readPersistedFixtureVisits(historyPath, legacyVisitUrl),
    historyBefore,
  )
  await verifyEndpointStartup('legacy')
  if (collectionServiceProbe)
    assert(collectionConfigRequests > seededCollectionConfigRequests)
  assert.deepEqual(readPersistedFixtureVisits(historyPath, legacyVisitUrl), [])
  assert.equal(
    (await readLegacyEndpointPrefs()).proxy_port,
    legacyEndpointPrefs.proxy_port + 1,
  )
  for (const name of ['Default', '']) {
    assert.equal(await Bun.file(sqlite(name)).exists(), false)
  }
  using db = new Database(sqlite(selected), { readonly: true })
  using otherDb = new Database(sqlite(foreign), { readonly: true })
  assert.deepEqual(
    db.query('SELECT count(*) AS count FROM harness_turns').get(),
    { count: 2 },
  )
  assert.deepEqual(
    otherDb.query('SELECT count(*) AS count FROM harness_turns').get(),
    { count: 0 },
  )
  console.log(
    'Chromium startup Profile PASS: signed summary, same-Profile restart, old grants denied, separate ordinary Profile, no Host in incognito or guest',
  )
  console.log(
    'Chromium Profile preference PASS: signed read and write denied, ordinary preference round-tripped, original principal and summary preserved on restart',
  )
  console.log(
    'Chromium legacy endpoints PASS: Native ready and launch failure keep stored legacy settings private, legacy mode reads and edits the original settings',
  )
  console.log(
    'Chromium BrowserOS commands PASS: 26 commands and flattened session denied, browser state preserved, legacy tabs and standard DevTools available',
  )
  console.log(
    'Chromium Profile data domains PASS: all 10 commands unavailable on root and Tab sessions at Native ready and failed startup, legacy records preserved and deletable',
  )
  console.log(
    'Chromium TargetInfo PASS: queries and three target events omit legacy IDs at Native ready and failed startup, legacy IDs match the actual Tab and window',
  )
  if (pythonDomainProbe)
    console.log(
      'Chromium Python domain PASS: seven methods unavailable at Native ready and failed startup, legacy handler answers on the same build',
    )
  if (temporaryCredentialsProbe)
    console.log(
      'Chromium temporary credentials PASS: six signed extension methods rejected at Native ready and failed startup, legacy credential lifecycle verified on the same build',
    )
  if (collectionServiceProbe)
    console.log(
      'Chromium collection service PASS: no Native state or listener at ready and failed startup, signed preference denied, legacy launch and reaping verified',
    )
}

/** 核对原进程、管道、Client 端口和 SQLite 的退出证据。 */
async function verifyNativeExit(
  logs: string,
  pid: string,
  path: string,
  client: Awaited<ReturnType<typeof verifyClientProbe>>,
  probe: Probe | undefined,
  expectedStderr: number,
  workspace?: WorkspaceFixture,
) {
  assert.match(logs, /Harness Native Host exit code=0 eof=1/)
  const drained =
    /Harness Native Host pipes closed; stderr bytes=(\d+) stdout clean=1/.exec(
      logs,
    )
  assert(drained)
  assert.equal(Number(drained[1]), expectedStderr)
  assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' })
  assert.deepEqual(readOwner(path), { host_epoch: null })
  if (workspace) {
    assert(client.workspaceTurnIds?.length)
    verifyWorkspaceLedger(path, client.workspaceTurnIds, workspace.contents)
    if (
      workspace.mode === 'seeded' ||
      workspace.mode === 'picker' ||
      workspace.mode === 'seeded-admission-dismiss'
    ) {
      assert(client.unsentWorkspaceThreadId)
      using db = new Database(path, { readonly: true })
      assert.deepEqual(
        db
          .query(
            'SELECT COUNT(*) AS count FROM harness_turns WHERE thread_id = ?',
          )
          .get(client.unsentWorkspaceThreadId),
        { count: 0 },
      )
      console.log(
        workspace.mode === 'seeded-admission-dismiss'
          ? 'Signed workspace admission dismiss PASS: two tabs, zero removal RPCs, one original dispatch and zero unsent Turns'
          : 'Signed extension pending admission PASS: reopened both requests, one original dispatch and zero unsent Turns',
      )
    }
  }
  if (probe && probe !== 'extension-client')
    verifyBrowserLedger(path, logs, probe, client.invocation)
  if (client.wire) {
    let closed = false
    void client.wire.closed.then(() => {
      closed = true
    })
    await waitFor(async () => closed || undefined, 4_000)
  }
  if (client.port !== undefined) {
    using rebound = Bun.serve({
      hostname: '127.0.0.1',
      port: client.port,
      fetch: () => new Response(),
    })
    assert.equal(rebound.port, client.port)
  }
  const successor = await createSqliteStorage(
    sqliteOptions(path, 'chromium-successor'),
  )
  try {
    assert.deepEqual(readOwner(path), { host_epoch: 'chromium-successor' })
  } finally {
    await successor.owner.close()
  }
}

/** 复用真实 Profile 启动、扩展连接和 EOF 后的资源交接验收。 */
export function verifyProductChromium(
  executable: string,
  host: string,
  extensionId: string,
  seed: (path: string) => Promise<ProductThreads>,
  workspaceMode?: WorkspaceFixture['mode'],
  launch?: {
    environment: Record<string, string | undefined>
    grantFromExtension?: boolean
    delayGrantReceipt?: boolean
    submitBrowserTurn?: boolean
    browserTurnCard?: BrowserTurnCardMode
  },
) {
  return verifyChromium(executable, host, 'extension-client', {
    extensionId,
    seed,
    workspaceMode,
    ...launch,
  })
}

/** 真实 Chromium manager 持有的进程和管道必须先退出，SQLite 才能交接。 */
async function verifyChromium(
  executable: string,
  host: string,
  probe?: Probe,
  product?: {
    extensionId: string
    seed: (path: string) => Promise<ProductThreads>
    workspaceMode?: WorkspaceFixture['mode'] | undefined
    environment?: Record<string, string | undefined>
    grantFromExtension?: boolean
    delayGrantReceipt?: boolean
    submitBrowserTurn?: boolean
    browserTurnCard?: BrowserTurnCardMode
  },
) {
  // 产品场景由签名扩展发起授予，旧 C6 探针保留原自动授予路径。
  const nativeProbe = product ? undefined : probe
  const verifyGrantNavigation =
    product?.grantFromExtension &&
    !product.delayGrantReceipt &&
    // 已经在设置页内跨文档撤销过授权的场景不重复导航。
    product.browserTurnCard !== 'receipt' &&
    product.browserTurnCard !== 'drop-approval-receipt' &&
    product.browserTurnCard !== 'drop-rejection-receipt' &&
    product.browserTurnCard !== 'approval-without-decision'
      ? verifySignedGrantNavigation
      : undefined
  const label = product?.browserTurnCard
    ? `signed Browser Turn card (${product.browserTurnCard})`
    : product?.submitBrowserTurn
      ? 'signed Browser Turn product'
      : product?.grantFromExtension
        ? 'signed snapshot grant product'
        : product
          ? 'read-only product'
          : (probe ?? 'v1 ping')
  await withSqliteFile(async (unusedFixturePath) => {
    const directory = dirname(unusedFixturePath)
    const isolatedHost = join(directory, 'Harness Host.exe')
    await copyFile(resolve(host), isolatedHost)
    const profile = join(directory, 'profile')
    const probeDb = join(profile, '.browseros', 'harness-native.sqlite')
    const path = probe
      ? join(
          profile,
          probe === 'profile-close' ? 'Harness Profile Probe' : 'Default',
          '.browseros',
          'harness-native.sqlite',
        )
      : probeDb
    const logPath = join(directory, 'chrome.log')
    using server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const page = new URL(request.url).pathname
        // 走真实 Chromium 的 AX 容量拒绝，父模型仍可生成说明文字。
        const html = probeDocument(
          page,
          product?.browserTurnCard === 'snapshot-limit' ? 'limit' : probe,
        )
        return new Response(html, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      },
    })
    const pageUrl = new URL('/selected', server.url).href
    const extensionId = product?.extensionId ?? extensionIdFor(probe)
    const threads = await product?.seed(path)
    const workspace = product?.workspaceMode
      ? await createWorkspaceFixture(directory, product.workspaceMode)
      : undefined
    const credential =
      probe === 'client-snapshot' ? `Bearer ${crypto.randomUUID()}` : ''
    const child = Bun.spawn(
      [
        resolve(executable),
        `--harness-native-host=${isolatedHost}`,
        `--user-data-dir=${profile}`,
        '--enable-logging=stderr',
        '--remote-debugging-port=0',
        '--disable-background-networking',
        '--no-first-run',
        ...(workspace?.mode === 'picker' ? [] : ['--headless']),
        ...probeArgs(probe, pageUrl, product?.grantFromExtension),
      ],
      {
        cwd: dirname(resolve(executable)),
        env: product
          ? (product.environment ?? process.env)
          : {
              ...process.env,
              HARNESS_C6_NATIVE_STDERR_STRESS: '1',
              HARNESS_C6_NATIVE_BROWSER_PROBE: probe ?? '',
              HARNESS_C6_NATIVE_CLIENT_CREDENTIAL: credential,
              HARNESS_C6_NATIVE_EXTENSION_ID: extensionId ?? '',
            },
        stderr: Bun.file(logPath),
        stdout: 'ignore',
        windowsHide: workspace?.mode !== 'picker',
      },
    )
    // Windows 的官方构建使用 stderr 模式，将 Chromium 日志直接重定向到验收文件。
    const log = async () => {
      const file = Bun.file(logPath)
      return (await file.exists()) ? file.text() : ''
    }
    let shutdown: WebSocket | undefined
    let wire: ReturnType<typeof connectWire> | undefined
    try {
      const { pid, hostEpoch } = await waitForChromiumReady(child, log, {
        profile,
        path,
        probeDb,
        probe,
      })
      if (nativeProbe)
        await waitForProbe(profile, path, pageUrl, nativeProbe, log)
      const client = await verifyClientProbe(
        probe,
        profile,
        path,
        hostEpoch,
        extensionId,
        credential,
        threads,
        workspace,
        product?.grantFromExtension
          ? {
              pageUrl,
              delayReceipt: product.delayGrantReceipt === true,
              ...(product.submitBrowserTurn && { submitBrowserTurn: true }),
              browserTurnCard: product.browserTurnCard,
            }
          : undefined,
      )
      wire = client.wire
      await verifyGrantNavigation?.(profile, pageUrl, log)
      const { port, endpoint } = await devToolsAddress(profile)
      shutdown = await sendCommand(
        `ws://127.0.0.1:${port}${endpoint}`,
        'Browser.close',
      )
      const deadline = setTimeout(() => child.kill(), 20_000)
      const exitCode = await child.exited.finally(() => clearTimeout(deadline))
      assert.equal(exitCode, 0)
      await verifyNativeExit(
        await log(),
        pid,
        path,
        client,
        probe,
        product
          ? 0
          : 128 * 1024 + Buffer.byteLength('\nHarness Native Host ready\n'),
        workspace,
      )
      console.log(
        `Chromium Native IPC PASS (${host}, ${label}): hostEpoch ${hostEpoch}, stderr drained, stdout clean, EOF exit 0, SQLite owner handed off`,
      )
    } catch (error) {
      console.error(
        error instanceof Error ? error.message : 'Chromium probe failed',
      )
      console.error(
        (await log())
          .split('\n')
          .filter((line) => line.length < 4096)
          .slice(-40)
          .join('\n'),
      )
      throw error
    } finally {
      await wire?.close()
      shutdown?.close()
      await closeChromium(child, profile)
    }
  })
}

/** 检查只派发一次，正文只出现在原生读取的持久账本里。 */
export function verifyWorkspaceLedger(
  path: string,
  turnIds: readonly string[],
  contents: string,
) {
  using db = new Database(path, { readonly: true })
  const rows = db
    .query<{ json: string; claimed: number }, []>(`
    SELECT snapshot_json AS json, dispatch_claimed AS claimed
    FROM harness_tool_invocations
    WHERE json_extract(snapshot_json, '$.tool.toolName') = 'workspace_read_text'
  `)
    .all()
  assert.equal(rows.length, turnIds.length)
  const actual = new Set(
    rows.map(({ json, claimed }) => {
      assert.equal(claimed, 1)
      const snapshot = JSON.parse(json)
      assert.equal(snapshot.status, 'succeeded')
      assert.equal(snapshot.output.value.text, contents)
      return snapshot.origin.turn.turnId
    }),
  )
  assert.deepEqual(actual, new Set(turnIds))
}

/** 私有进入回执和持久账本核对同一 invocation，断线后计数仍只能为一。 */
function verifyBrowserLedger(
  path: string,
  logs: string,
  probe: Exclude<Probe, 'extension-client'>,
  clientInvocation?: string,
) {
  using db = new Database(path, { readonly: true })
  const rows = db
    .query<{ invocationId: string; json: string; claimed: number }, []>(`
    SELECT invocation_id AS invocationId, snapshot_json AS json, dispatch_claimed AS claimed
    FROM harness_tool_invocations
    WHERE json_extract(snapshot_json, '$.tool.toolName') = 'snapshot'
  `)
    .all()
  const entries = [
    ...logs.matchAll(/Harness Native AX entered invocation=([^\s]+)/g),
  ]
  if (
    probe === 'foreign' ||
    probe === 'navigate' ||
    probe === 'profile-close'
  ) {
    if (probe === 'foreign')
      assert.match(logs, /Harness Native AX wrong Profile refused/)
    assert.deepEqual(rows, [])
    assert.deepEqual(entries, [])
    assert.deepEqual(
      db.query('SELECT count(*) AS count FROM harness_delegations').get(),
      { count: 0 },
    )
    return
  }
  assert.equal(rows.length, 1)
  assert.equal(entries.length, 1)
  const row = rows[0]
  assert(row)
  assert.equal(entries[0]?.[1], row.invocationId)
  assert.equal(row.claimed, 1)
  const snapshot = JSON.parse(row.json)
  if (
    probe === 'snapshot' ||
    probe === 'client-snapshot' ||
    probe === 'product-snapshot'
  ) {
    if (probe === 'client-snapshot')
      assert.equal(row.invocationId, clientInvocation)
    assert.equal(snapshot.status, 'succeeded')
    assert.match(row.json, new RegExp(marker))
    assert.match(row.json, /UNTRUSTED_PAGE_CONTENT/)
    assert(!row.json.includes(iframeMarker))
    if (probe === 'product-snapshot') {
      const edges = db
        .query<{ parent: string; child: string }, []>(
          'SELECT parent_turn_id AS parent, child_turn_id AS child FROM harness_delegations',
        )
        .all()
      assert.equal(edges.length, 1)
      const edge = edges[0]
      assert(edge)
      const parent = readPresetTurn(path, edge.parent)
      const child = readPresetTurn(path, edge.child)
      assert.deepEqual(parent.dispatches, ['delegate_agent'])
      assert.deepEqual(child.dispatches, ['snapshot'])
      assert.equal(
        parent.admission.configuration.preset?.presetId,
        'orchestrator',
      )
      assert.equal(child.admission.configuration.preset?.presetId, 'browser')
      assert.equal(
        child.admission.context.budget.accountId,
        parent.admission.context.budget.accountId,
      )
      for (const { admission, requests } of [parent, child]) {
        assert.equal(admission.configuration.driver.kind, 'native-loop')
        assert.match(
          admission.configuration.driver.model.providerRevision,
          /^v1-[a-f0-9]{64}$/,
        )
        assert.equal(
          admission.configuration.driver.model.modelId,
          'DeepSeek-V4.1-Flash-1017',
        )
        assert.equal(requests.length, 2)
      }
      assert.deepEqual(
        parent.admission.configuration.driver.model,
        child.admission.configuration.driver.model,
      )
      const reservations = db
        .query<{ input_upper_bound_tokens: number | null }, []>(
          'SELECT input_upper_bound_tokens FROM harness_model_attempts',
        )
        .all()
        .map(({ input_upper_bound_tokens }) => input_upper_bound_tokens)
      assert.equal(reservations.length, 4)
      assert(reservations.every((tokens) => tokens !== null && tokens > 0))
      assert(new Set(reservations).size > 1)
    }
  } else {
    assert.equal(
      snapshot.status,
      {
        revoke: 'cancelled',
        limit: 'failed',
        disconnect: 'indeterminate',
      }[probe],
    )
    assert(!row.json.includes(marker))
  }
}

if (import.meta.main) {
  const [browser, ...hosts] = process.argv.slice(2)
  assert(
    process.platform === 'win32' && browser && hosts.length,
    'Specify chrome.exe and compiled Harness Host exe paths',
  )
  for (const host of hosts) {
    if (process.env.HARNESS_C6_NATIVE_EXTENSION_ONLY === '1') {
      await verifyChromium(browser, host, 'extension-client')
      continue
    }
    await verifyChromium(browser, host)
    for (const probe of [
      'snapshot',
      'client-snapshot',
      'product-snapshot',
      'foreign',
      'navigate',
      'revoke',
      'limit',
      'disconnect',
      'profile-close',
    ] as const)
      await verifyChromium(browser, host, probe)
    if (process.env.HARNESS_C6_NATIVE_EXTENSION_ID)
      await verifyChromium(browser, host, 'extension-client')
  }
}
