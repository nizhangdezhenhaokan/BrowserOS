import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  BACKGROUND_AGENT,
  isFinalJob,
  type JobAddress,
  type SignedJobSubmit,
} from '@browseros/harness-protocol/app/jobs'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { readNativeInspection } from '../../../../../apps/server/src/harness/native-product-diagnostics'
import { readNativeProductJobs } from '../../../../../apps/server/src/harness/native-product-jobs-config'
import { turnTextDigest } from '../../../core/src/runtime/text-digest'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { historyWriteScope, seedThread } from '../fixtures/history-projection'
import { seedDiagnostics } from '../fixtures/native-diagnostics'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { seedNativeJobs } from '../fixtures/native-jobs'
import { openThreadEventStorage } from '../fixtures/sqlite-thread-event-storage'
import type { connectWire } from '../fixtures/wire-client'

function request(
  revision: string,
  text = '原后台文本 <private-job>',
): SignedJobSubmit {
  return {
    revision,
    target: 'new-root',
    jobRequestId: crypto.randomUUID(),
    text,
  }
}
function locate({ text, ...address }: SignedJobSubmit) {
  return { ...address, textDigest: turnTextDigest(text) }
}
function key({ threadId, jobId }: JobAddress) {
  return { threadId, jobId }
}
type Wire = ReturnType<typeof connectWire>
async function final(wire: Wire, target: JobAddress) {
  const signal = AbortSignal.timeout(12000)
  while (true) {
    const detail = await wire.result('jobs/read', key(target))
    if (isFinalJob(detail.job.status)) return detail
    signal.throwIfAborted()
    await Bun.sleep(15)
  }
}
function rows(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query(
      'SELECT job_id, thread_id, turn_id, status, seq FROM harness_jobs ORDER BY ordinal',
    )
    .all()
}
for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 专用根同事务接纳、双页只读核对、事件续读、跨代换版与重启`,
    () =>
      withSqliteFile(async (path) => {
        using env = await seedNativeJobs(path, profileBinding)
        const start = async () => {
          const jobs = await readNativeProductJobs(
            env.environment,
            profileBinding,
          )
          assert(jobs)
          const inspection = await readNativeInspection(
            (await seedDiagnostics(path, profileBinding)).environment,
            profileBinding,
          )
          assert(inspection)
          const host = startProduct(
            composition,
            prepare(
              path,
              undefined,
              undefined,
              undefined,
              undefined,
              profileBinding,
              { jobs, inspection },
            ),
          )
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          return host
        }
        for (const principal of [
          { ...profileBinding, profileId: 'other' },
          { ...profileBinding, subjectId: 'other' },
        ])
          expect(
            await readNativeProductJobs(env.environment, principal),
          ).toBeUndefined()
        const host = await start()
        const gate = Promise.withResolvers<void>()
        env.model.hold(gate.promise)
        let original!: SignedJobSubmit, first!: JobAddress, cursor!: string
        try {
          const a = await host.connect(),
            b = await host.connect()
          for (const wire of [a, b]) {
            expect(await wire.result('jobs/watch', {})).toEqual({
              status: 'watching',
            })
            await wire.result('thread/list/watch', {})
            expect(
              (await wire.call('jobs/watch', {})).error.data,
            ).toMatchObject({ code: 'HOST_UNAVAILABLE' })
          }
          const page = await a.result('jobs/list', {})
          const revision = page.submitRevision
          assert(revision)
          expect(page.items).toEqual([])
          original = request(revision)
          expect(
            await a.result('jobs/admission/read', locate(original)),
          ).toEqual({ receipt: null })
          const [one, two] = await Promise.all([
            a.result('jobs/submit', original),
            b.result('jobs/submit', original),
          ])
          expect(one).toEqual(two)
          first = key(one)
          expect(
            await b.result('jobs/admission/read', locate(original)),
          ).toEqual({ receipt: one })
          expect(
            (await b.call('jobs/submit', { ...original, text: '不相同' })).error
              .data,
          ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          expect(
            (
              await a.call('jobs/admission/read', {
                ...locate(original),
                textDigest: '0'.repeat(64),
              })
            ).error.data,
          ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
          expect(
            (await b.call('jobs/read', { ...first, threadId: 'bad' })).error
              .data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(rows(path)).toHaveLength(1)
          expect(
            (await a.result('thread/list', {})).items.some(
              (item) => item.threadId === first.threadId,
            ),
          ).toBe(false)
          expect(
            (await a.call('thread/read', { threadId: first.threadId })).error
              .data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          await a.waitFor(() => env.model.received[0])
          expect((await b.result('jobs/read', first)).job.status).toBe(
            'running',
          )
          const second = await a.result(
            'jobs/submit',
            request(revision, '等待'),
          )
          expect((await b.result('jobs/read', key(second))).job.status).toBe(
            'queued',
          )
          const top = await a.result('jobs/list', { limit: 1 })
          assert(top.nextCursor)
          cursor = top.nextCursor
          const third = await b.result('jobs/submit', request(revision, '插入'))
          expect(
            (await a.result('jobs/list', { cursor })).items.map((x) => x.jobId),
          ).toEqual([first.jobId])
          expect(
            (await a.call('jobs/list', { cursor: `${cursor}x` })).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          for (const receipt of [second, third])
            expect((await b.result('jobs/cancel', key(receipt))).status).toBe(
              'cancelled',
            )
          gate.resolve()
          const settled = await final(a, first)
          expect(settled).toMatchObject({
            job: { status: 'completed' },
            execution: { status: 'completed' },
            canCancel: false,
          })
          assert(settled.execution)
          const { acceptedSeq, turnId } = settled.execution
          const target = {
            threadId: first.threadId,
            execution: { acceptedSeq, turnId },
          }
          expect(
            (await a.result('diagnostics/access', target)).rolloutExport,
          ).toBe(false)
          expect(
            (await b.result('context/read', target)).latestAttempt?.evidence
              ?.version,
          ).toBe(1)
          expect(
            (await b.result('diagnostics/read', target)).entries.length,
          ).toBeGreaterThan(0)
          expect(
            (await b.call('diagnostics/read', { threadId: first.threadId }))
              .error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          const events = await b.result('jobs/events/read', {
            ...first,
            afterSeq: 0,
            limit: 2,
          })
          expect(events.items.map((x) => x.status)).toEqual([
            'queued',
            'claimed',
          ])
          const tail = await a.result('jobs/events/read', {
            ...first,
            afterSeq: 2,
          })
          expect(tail.items.map((x) => x.status)).toEqual([
            'running',
            'completed',
          ])
          expect(tail.throughSeq).toBe(settled.job.seq)
          for (const wire of [a, b]) {
            expect(JSON.stringify(wire.frames)).toContain('jobs/changed')
            expect(JSON.stringify(wire.frames)).not.toMatch(
              /private-job|claimToken|fixture-key|request_json|endpoint/iu,
            )
            expect(Math.max(...wire.sizes)).toBeLessThanOrEqual(8192)
          }
          await env.update('background-v2')
          await a.waitFor(() =>
            JSON.stringify(a.frames).includes('unavailable') ? true : undefined,
          )
          expect((await b.call('jobs/list', {})).error.data).toMatchObject({
            code: 'PERMISSION_DENIED',
          })
        } finally {
          gate.resolve()
          await host.close()
        }
        expect(owner(path)).toBeNull()
        const reopened = await start()
        try {
          const wire = await reopened.connect()
          expect((await wire.result('jobs/list', {})).items).toHaveLength(3)
          expect(
            (await wire.call('jobs/list', { cursor })).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect(
            (await wire.result('jobs/admission/read', locate(original)))
              .receipt,
          ).toMatchObject(first)
          expect(
            (await wire.call('jobs/submit', original)).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expect((await final(wire, first)).job.status).toBe('completed')
        } finally {
          await reopened.close()
        }
        expect(rows(path)).toHaveLength(3)
        expect(env.model.received).toHaveLength(1)
        expect(env.model.rejected).toBe(0)
        expect(owner(path)).toBeNull()
      }),
    30000,
  )
  test(
    `${composition} 执行中取消等待原 Turn 退出，重开只读授权不能提交或中断`,
    () =>
      withSqliteFile(async (path) => {
        using env = await seedNativeJobs(path, profileBinding)
        const jobs = await readNativeProductJobs(
          env.environment,
          profileBinding,
        )
        assert(jobs)
        const host = startProduct(
          composition,
          prepare(
            path,
            undefined,
            undefined,
            undefined,
            undefined,
            profileBinding,
            { jobs },
          ),
        )
        const gate = Promise.withResolvers<void>()
        env.model.hold(gate.promise)
        let first!: JobAddress
        try {
          await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
          const a = await host.connect(),
            b = await host.connect()
          first = key(await a.result('jobs/submit', request(jobs.revision)))
          await a.waitFor(() => env.model.received[0])
          expect((await b.result('jobs/cancel', first)).status).toBe(
            'cancelling',
          )
          gate.resolve()
          expect(await final(a, first)).toMatchObject({
            job: { status: 'cancelled' },
            execution: { status: 'cancelled' },
          })
        } finally {
          gate.resolve()
          await host.close()
        }
        for (const principal of [
          profileBinding,
          { ...profileBinding, profileId: 'other' },
          { ...profileBinding, subjectId: 'other' },
        ]) {
          using readonly = await seedNativeJobs(path, principal, [
            'jobs/list',
            'jobs/read',
          ])
          const view = await readNativeProductJobs(
            readonly.environment,
            principal,
          )
          assert(view)
          const reader = startProduct(
            composition,
            prepare(
              path,
              undefined,
              undefined,
              undefined,
              undefined,
              principal,
              { jobs: view },
            ),
          )
          try {
            await reader.request(HOST_IPC_HANDSHAKE_METHOD, reader.handshake)
            const wire = await reader.connect()
            const page = await wire.result('jobs/list', {})
            expect(page.items).toHaveLength(
              principal === profileBinding ? 1 : 0,
            )
            expect(page.submitRevision).toBeNull()
            expect(
              (await wire.call('jobs/watch', {})).error.data,
            ).toMatchObject({ code: 'PERMISSION_DENIED' })
            expect(
              (await wire.call('jobs/cancel', first)).error.data,
            ).toMatchObject({ code: 'PERMISSION_DENIED' })
            expect(
              (await wire.call('jobs/submit', request(jobs.revision))).error
                .data,
            ).toMatchObject({ code: 'PERMISSION_DENIED' })
            if (principal !== profileBinding)
              expect(
                (await wire.call('jobs/read', first)).error.data,
              ).toMatchObject({ code: 'STALE_RESOURCE' })
            // 无观察许可的只读面板没有订阅可用；配置撤销时连接应失效。
            await readonly.update('read-revoked')
            await wire.closed
          } finally {
            await reader.close()
          }
        }
        expect(rows(path)).toHaveLength(1)
        expect(env.model.received).toHaveLength(1)
      }),
    30000,
  )
}

test('仅 Job 提交唤醒原主体。回滚、重复入队、其他主体和退订后不交付', async () => {
  const scope = historyWriteScope
  const db = await openThreadEventStorage({
    hostEpoch: scope.hostEpoch,
    resolveAccess: async () => ({ type: 'profile' }),
    validateCommits: true,
  })
  try {
    const threadId = 'background-test'
    await seedThread(db, threadId)
    const onJob = mock(() => {}),
      foreign = mock(() => {}),
      onThread = mock(() => {})
    const listen = db.watchBackgroundCommits
    assert(listen)
    const release = listen(scope.principal, onJob)
    const other = listen(
      { ...scope.principal, subjectId: 'unrelated' },
      foreign,
    )
    const closeDirectory = db.watchThreadDirectoryCommits?.(
      scope.principal.profileId,
      onThread,
    )
    const target = { threadId, jobId: 'original' }
    const enqueue = (commit: boolean) =>
      db.write(scope, async (tx) => {
        assert(tx.writeJobs)
        const value = await tx.writeJobs.enqueue({
          request: {
            threadId,
            jobRequestId: 'request',
            priority: 0,
            input: [{ type: 'text', text: '任务' }],
          },
          jobId: target.jobId,
          turnRequestId: 'turn-request',
          maxQueued: 3,
        })
        if (!commit) throw new Error('roll back')
        return { action: 'commit', value }
      })
    expect((await enqueue(false)).status).toBe('failed')
    expect(onJob).not.toHaveBeenCalled()
    expect((await enqueue(true)).status).toBe('committed')
    expect(onJob).toHaveBeenCalledWith(target)
    expect((await enqueue(true)).status).toBe('committed')
    expect(onJob).toHaveBeenCalledTimes(1)
    release()
    release()
    const cancelled = await db.write(scope, async (tx) => ({
      action: 'commit',
      value: await tx.writeJobs?.cancel(target),
    }))
    assert(cancelled.status === 'committed')
    expect(cancelled.value?.status).toBe('cancelled')
    expect(onJob).toHaveBeenCalledTimes(1)
    expect(onThread).not.toHaveBeenCalled()
    expect(foreign).not.toHaveBeenCalled()
    other()
    closeDirectory?.()
  } finally {
    await db.close()
  }
})

test('同时间戳按 ordinal 决胜，SQL 先隔离来源和主体。旧游标拒绝跨主体、过期或换代', async () => {
  let now = 0
  const scope = historyWriteScope
  const db = await openThreadEventStorage({
    hostEpoch: scope.hostEpoch,
    cursorClock: () => now,
    resolveAccess: async () => ({ type: 'profile' }),
    validateCommits: true,
  })
  try {
    const owner = scope.principal
    const other = { ...owner, subjectId: 'other' }
    async function add(
      key: string,
      principal: { profileId: string; subjectId: string } = owner,
      agent = BACKGROUND_AGENT,
    ) {
      const bound = { ...scope, principal }
      await seedThread(db, key, { scope: bound, agentDefinitionId: agent })
      const receipt = await db.write(bound, async (tx) => {
        assert(tx.writeJobs)
        const result = await tx.writeJobs.enqueue({
          request: {
            threadId: key,
            jobRequestId: `request-${key}`,
            priority: 0,
            input: [{ type: 'text', text: '任务' }],
          },
          jobId: key,
          turnRequestId: `req-${key}`,
          maxQueued: 12,
        })
        return { action: 'commit', value: result }
      })
      assert(receipt.status === 'committed')
    }
    const page = (
      cursor?: string,
      principal: { profileId: string; subjectId: string } = owner,
    ) =>
      db.read({ ...scope, access: 'read', principal }, async (view) => {
        assert(view.jobs)
        return view.jobs.listRoots(BACKGROUND_AGENT, {
          limit: 2,
          ...(cursor && { cursor }),
        })
      })
    await add('c')
    await add('b')
    await add('a')
    await add('foreign', other)
    await add('hidden', owner, 'ordinary')
    const top = await page()
    expect(top.items.map((x) => x.snapshot.jobId)).toEqual(['a', 'b'])
    expect(top.items[0]?.snapshot.createdAt).toBe(
      top.items[1]?.snapshot.createdAt,
    )
    const cursor = top.nextCursor
    assert(cursor)
    await add('fresh')
    expect((await page(cursor)).items.map((x) => x.snapshot.jobId)).toEqual([
      'c',
    ])
    expect((await page()).items.map((x) => x.snapshot.jobId)).toEqual([
      'fresh',
      'a',
    ])
    expect(
      (await page(undefined, other)).items.map((x) => x.snapshot.jobId),
    ).toEqual(['foreign'])
    await assert.rejects(page(cursor, other))
    await assert.rejects(page(`${cursor}x`))
    now = 15 * 60 * 1000
    await assert.rejects(page(cursor))
  } finally {
    await db.close()
  }
})
