import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile as readBytes, readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DiagnosticsExportPackageSchema } from '@browseros/harness-protocol/app/diagnostics'
import { ARTIFACT_CHUNK_BYTES } from '@browseros/harness-protocol/app/inspection'
import {
  isPublicChatEvent,
  RolloutManifestSchema,
} from '@browseros/harness-protocol/app/rollout'
import {
  type ArtifactRef,
  ArtifactRefSchema,
} from '@browseros/harness-protocol/artifacts/reference'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { openChat, reply, write } from './sidebar-chat-submit'
import { mountSignedProgress, verifyRiskEscape } from './sidebar-progress'
import { verifySignedCapacity } from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

type Inspect = HistoryTestPanel['inspect']
const container = "document.querySelector('#harness-sidebar-progress-probe')"
const calls = 'harnessWorkspaceCardCalls'
const history = `${container}.querySelector('.thread-history')`
const live = `harnessWorkspaceSocketCount()===1 && ${history}?.textContent.includes('自动更新')`
const thread = `${container}.querySelector('[data-inspection="thread"]')`
const turn = `${container}.querySelector('[data-inspection="execution"]')`
const row = `${container}.querySelector('.thread-turn[data-turn-state=completed]')`
const rootButton = `${container}.querySelector('.thread-turns > .harness-inspection [data-disclosure-row]')`
const issued = `${thread}?.textContent.includes('下载文件')`
const started = `${thread}?.textContent.includes('已交给浏览器保存')`
const text = `固定水位与真实文件 🔔 <b>可读文本</b> ${'诊断'.repeat(465)}`
const button = (label: string, root = thread) =>
  `Array.from(${root}?.querySelectorAll('button')??[]).find(x=>x.textContent===${JSON.stringify(label)})`

async function inspectThread(p: HistoryTestPanel) {
  await p.until(`!!${rootButton}`)
  await p.inspect(`${rootButton}.click()`)
  await p.until(
    `${thread}?.textContent.includes('实际用量') && ${thread}?.textContent.includes('模型请求')`,
  )
}
async function inspectTurn(p: HistoryTestPanel) {
  await p.until(`!!${row}`)
  const detail = `${row}?.querySelector('.harness-inspection [data-disclosure-row]')`
  if (!(await p.inspect(`!!${detail}`)))
    await p.inspect(`${row}.querySelector('[data-disclosure-row]').click()`)
  await p.until(`!!${detail}`)
  await p.inspect(`${detail}.click()`)
  await p.until(
    `${turn}?.textContent.includes('实际用量') && ${turn}?.textContent.includes('模型请求')`,
  )
  assert.equal(
    await p.inspect(`${turn}.textContent.includes('导出会话 JSONL')`),
    false,
  )
}
async function issue(p: HistoryTestPanel, log: boolean) {
  const method = log ? 'rollout/export' : 'diagnostics/export'
  const trigger = button(log ? '导出会话 JSONL' : '导出诊断 JSON')
  const dialog = `document.querySelector('[role=dialog][aria-label="${log ? '导出会话日志' : '导出诊断'}"]')`
  const confirm = button('确认导出', dialog)
  await p.until(`${trigger}?.disabled===false`)
  await p.inspect(`${trigger}.click()`)
  await p.until(`${confirm}?.disabled===true`)
  await verifyRiskEscape(p.inspect, dialog, trigger, method)
  await p.inspect(`${trigger}.click()`)
  await p.until(`${confirm}?.disabled===true`)
  await p.inspect(`${dialog}.querySelector('input[type=checkbox]').click()`)
  await p.until(`${confirm}?.disabled===false`)
  await p.hold(method, () => p.inspect(`${confirm}.click()`))
  const ref = ArtifactRefSchema.parse(
    await p.inspect(`harnessWorkspaceCardHeldResult('${method}').artifact`),
  )
  await p.release(method)
  await p.until(issued)
  return ref
}
type SignedDownload = {
  threadId: string
  throughSeq?: number
  sha256: string
}

async function readFile(
  path: string,
  ref: ArtifactRef,
  signed: SignedDownload,
) {
  const log = ref.kind === 'thread-rollout'
  const directory = join(dirname(path), 'signed-downloads')
  const file = join(
    directory,
    log ? 'gensideai-rollout.jsonl' : 'gensideai-diagnostics.json',
  )
  const timeout = AbortSignal.timeout(12000)
  while ((await stat(file).catch(() => undefined))?.size !== ref.byteLength) {
    if (timeout.aborted)
      throw Error(
        `Chromium 下载未就绪 (${ref.kind},${ref.byteLength} 字节)，隔离目录 ${(await readdir(directory)).join(',')}`,
      )
    await Bun.sleep(50)
  }
  const bytes = await readBytes(file)
  const digest = createHash('sha256').update(bytes).digest('hex')
  assert.equal(digest, signed.sha256)
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  assert.equal(Buffer.byteLength(raw, 'utf8'), ref.byteLength)
  assert(
    !/local-chat-fixture|127\.0\.0\.1|request_json|systemPrompt|claimToken|HARNESS_NATIVE/u.test(
      raw,
    ),
  )
  if (!log) {
    const payload = DiagnosticsExportPackageSchema.parse(JSON.parse(raw))
    assert.equal(payload.diagnostics.threadId, signed.threadId)
    assert(
      payload.diagnostics.entries.some((e) => e.operation === 'model/request'),
    )
    assert(!raw.includes('固定水位与真实文件'))
  } else {
    assert(raw.endsWith('\n') && raw.includes('固定水位与真实文件'))
    const [head, ...lines] = raw.slice(0, -1).split('\n')
    assert(head)
    const manifest = RolloutManifestSchema.parse(JSON.parse(head))
    assert.equal(manifest.threadId, signed.threadId)
    assert.equal(manifest.throughSeq, signed.throughSeq)
    assert.equal(manifest.configurationVersions.length, 1)
    assert.equal(lines.length, manifest.throughSeq)
    using db = new Database(path, { readonly: true })
    const rows = db
      .query<{ event_json: string }, [string, string, number]>(
        'SELECT event_json FROM harness_events WHERE profile_id=? AND thread_id=? AND seq<=? ORDER BY seq',
      )
      .all(manifest.profileId, manifest.threadId, manifest.throughSeq)
    assert.equal(rows.length, lines.length)
    for (const [i, line] of lines.entries()) {
      const event = HarnessLifecycleEventSchema.parse(JSON.parse(line))
      assert(isPublicChatEvent(event))
      assert.equal(event.seq, i + 1)
      assert.deepEqual(event, JSON.parse(rows[i]?.event_json ?? 'null'))
    }
    assert.deepEqual((await readdir(directory)).sort(), [
      'gensideai-diagnostics.json',
      'gensideai-rollout.jsonl',
    ])
  }
  console.log('Signed disk SHA-256', ref.kind, digest, signed.throughSeq ?? '-')
  console.log('Verified real Chromium download', ref.kind, ref.byteLength)
}
/** 暂缓每个原应答，仅取身份、偏移和尾片摘要。原帧继续交给正式客户端，绝不另发读取。 */
async function verifyTransfer(
  p: HistoryTestPanel,
  ref: ArtifactRef,
  log: boolean,
): Promise<SignedDownload> {
  const method = log ? 'rollout/export' : 'diagnostics/export'
  const target = (await p.inspect(
    `${calls}.findLast(c=>c.method==='${method}').params`,
  )) as Omit<SignedDownload, 'sha256'>
  const read = 'artifact/read'
  await p.hold(read, () => p.inspect(`${button('下载文件')}.click()`))
  for (
    let offset = 0;
    offset < ref.byteLength;
    offset += ARTIFACT_CHUNK_BYTES
  ) {
    const meta = (await p.inspect(
      `(({artifactId,threadId,offset,byteLength,sha256})=>({artifactId,threadId,offset,byteLength,sha256}))(harnessWorkspaceCardHeldResult('artifact/read'))`,
    )) as { sha256: string | null }
    const final = offset + ARTIFACT_CHUNK_BYTES >= ref.byteLength
    assert.deepEqual(meta, {
      artifactId: ref.artifactId,
      threadId: target.threadId,
      offset,
      byteLength: ref.byteLength,
      sha256: final ? meta.sha256 : null,
    })
    if (final) {
      assert(meta.sha256 && /^[0-9a-f]{64}$/.test(meta.sha256))
      await p.release(read)
      return { ...target, sha256: meta.sha256 }
    }
    await p.hold(read, () => p.release(read))
  }
  throw new Error('未收到原下载的末片')
}

async function save(p: HistoryTestPanel, path: string, log: boolean) {
  const ref = await issue(p, log)
  const signed = await verifyTransfer(p, ref, log)
  await p.until(started)
  assert.equal(await p.inspect('harnessOutstandingUrls()'), 0)
  await readFile(path, ref, signed)
  if (log) assert(ref.byteLength > 4096)
}
async function recover(p: HistoryTestPanel) {
  await p.hold('context/read', () => p.inspect(`${button('刷新诊断')}.click()`))
  await p.inspect('harnessWorkspaceCardDisconnect()')
  await p.until(`${live} && !${thread}`)
  await p.release('context/read')
  await inspectThread(p)
  for (let i = 0; i < 2; i++) {
    await p.close()
    await p.press('打开历史')
    await p.until(live)
    await inspectThread(p)
  }
}
async function stopTransfer(p: HistoryTestPanel) {
  const ref = await issue(p, true)
  assert(ref.byteLength > 4096)
  await p.hold('artifact/read', () =>
    p.inspect(`${button('下载文件')}.click()`),
  )
  await p.until(`!!${button('停止下载')}`)
  await p.hold('artifact/release', () =>
    p.inspect(`${button('停止下载')}.click()`),
  )
  const first = await p.inspect(
    "harnessWorkspaceCardHeldResult('artifact/read').threadId",
  )
  assert.deepEqual(
    await p.inspect("harnessWorkspaceCardHeldResult('artifact/release')"),
    { threadId: first, artifactId: ref.artifactId, released: true },
  )
  await p.release('artifact/release')
  await p.release('artifact/read')
  await p.until(`${live} && ${thread}?.textContent.includes('已停止交付')`)
  assert.equal(
    await p.inspect(
      `${calls}.filter(x=>x.method==='artifact/read' && x.params.artifactId===${JSON.stringify(ref.artifactId)}).length`,
    ),
    1,
  )
  assert.equal(await p.inspect('harnessOutstandingUrls()'), 0)
}
async function revokeDuringDownload(
  p: HistoryTestPanel,
  revoke: () => Promise<void>,
) {
  await issue(p, true)
  await p.hold('artifact/read', () =>
    p.inspect(`${button('下载文件')}.click()`),
  )
  await revoke()
  await p.until(`!${thread}?.textContent.includes('实际用量')`)
  await p.release('artifact/read')
  assert.equal(await p.inspect('harnessOutstandingUrls()'), 0)
}
export function signedDiagnostics(
  kind: 'diagnostics' | 'artifact-download',
  revoke: () => Promise<void>,
) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const a = page(left),
      b = page(right),
      panels = [a, b]
    await Promise.all(
      panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
    )
    try {
      await openChat(a, b)
      await write(a, text)
      await a.press('发送')
      await Promise.all(panels.map((p) => reply(p, 1)))
      await Promise.all(panels.map((p) => p.until(`${live} && !!${row}`)))
      const before = ledger(path)
      assert(before)
      assert.deepEqual([before.turns, before.models, before.tools], [1, 1, 0])
      await Promise.all([inspectThread(a), inspectTurn(b)])
      if (kind === 'diagnostics') {
        await recover(a)
        await revoke()
      } else {
        await save(a, path, false)
        await save(a, path, true)
        await stopTransfer(a)
        await revokeDuringDownload(a, revoke)
      }
      for (const p of panels) {
        await p.until(
          `!${container}.querySelector('[data-inspection]')?.textContent.includes('实际用量')`,
        )
        const counts = (await p.inspect(
          `${calls}.map(r=>r.method)`,
        )) as string[]
        assert.equal(
          counts.filter((m) => m === 'diagnostics/export').length,
          p === a && kind === 'artifact-download' ? 1 : 0,
        )
        assert.equal(
          counts.filter((m) => m === 'rollout/export').length,
          p === a && kind === 'artifact-download' ? 3 : 0,
        )
        assert.equal(
          counts.filter((m) => m === 'artifact/release').length,
          p === a && kind === 'artifact-download' ? 1 : 0,
        )
        assert(!counts.includes('events/read'))
        assert.equal(await p.inspect('harnessOutstandingUrls()'), 0)
        console.log('Signed inspection capacity', await verifySignedCapacity(p))
      }
      if (kind === 'artifact-download')
        assert.deepEqual(
          (await readdir(join(dirname(path), 'signed-downloads'))).sort(),
          ['gensideai-diagnostics.json', 'gensideai-rollout.jsonl'],
        )
      assert.deepEqual(ledger(path), before)
    } finally {
      await Promise.all(
        panels.map(async (p) => {
          await p.inspect('unmountHarnessProgress()')
          await p.until('harnessWorkspaceSocketCount()===0')
        }),
      )
    }
  }
}
