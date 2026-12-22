import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { isFinalJob } from '@browseros/harness-protocol/app/jobs'
import {
  isFinalWorkflow,
  type SignedWorkflowReceipt,
  type SignedWorkflowSubmit,
  type WorkflowAddress,
  type WorkflowChoice,
  WorkflowChoiceSchema,
  type WorkflowNode,
} from '@browseros/harness-protocol/app/workflow'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { readNativeInspection } from '../../../../../apps/server/src/harness/native-product-diagnostics'
import { readNativeProductJobs } from '../../../../../apps/server/src/harness/native-product-jobs-config'
import { turnTextDigest } from '../../../core/src/runtime/text-digest'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { historyWriteScope } from '../fixtures/history-projection'
import { seedDiagnostics } from '../fixtures/native-diagnostics'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { seedNativeWorkflow } from '../fixtures/native-workflow'
import { openThreadEventStorage } from '../fixtures/sqlite-thread-event-storage'
import type { connectWire } from '../fixtures/wire-client'

type Wire = ReturnType<typeof connectWire>
type Fixture = Awaited<ReturnType<typeof seedNativeWorkflow>>
function request(
  revision: string,
  choice: WorkflowChoice,
): SignedWorkflowSubmit {
  return {
    choice,
    revision,
    requestId: crypto.randomUUID(),
    text: '受控输入 <private-flow>',
  }
}
function locate({ text, ...id }: SignedWorkflowSubmit) {
  return { ...id, textDigest: turnTextDigest(text) }
}
function target({ threadId, workflowRunId }: WorkflowAddress) {
  return { threadId, workflowRunId }
}
async function finish(wire: Wire, receipt: SignedWorkflowReceipt) {
  const limit = AbortSignal.timeout(16000)
  while (true) {
    limit.throwIfAborted()
    let id: WorkflowAddress | undefined
    if (receipt.mode === 'queue') {
      const { threadId, jobId } = receipt
      const { job } = await wire.result('jobs/read', { threadId, jobId })
      expect(job.kind).toBe('workflow')
      if (isFinalJob(job.status)) {
        expect(job.status).toBe('completed')
        assert(job.workflowRunId)
        id = { threadId, workflowRunId: job.workflowRunId }
      }
    } else id = target(receipt)
    if (id) {
      const result = await wire.result('workflow/read', id)
      expect(result.run).toMatchObject({
        ...id,
        workflowId: receipt.choice,
        revision: receipt.definitionRevision,
        parentJobId: receipt.mode === 'queue' ? receipt.jobId : null,
      })
      if (isFinalWorkflow(result.run.status)) return result
    }
    await Bun.sleep(20)
  }
}
function verifyShape(
  nodes: WorkflowNode[],
  choice: WorkflowChoice,
  matched: boolean,
) {
  const [first, next] = nodes
  assert(first)
  const kinds = nodes.map((n) => n.kind).join('>')
  expect(kinds).toBe(
    (
      {
        summary: 'agent',
        review: 'agent>agent',
        measure: 'tool-task',
        'summary-measure': 'agent>tool-task',
        'measure-report': 'tool-task>agent',
        conditional: 'agent>tool-task',
        'queued-summary': 'agent',
        'queued-review': 'agent>agent',
      } as const
    )[choice],
  )
  expect(first.execution?.status).toBe('completed')
  if (next) {
    expect(next.threadId === first.threadId).toBe(next.kind === first.kind)
    expect(next.checkpoint).toMatchObject(
      first.job
        ? { jobSeq: first.job.seq, turnId: first.execution?.turnId }
        : {
            invocationId: first.invocation?.invocationId,
            turnId: first.execution?.turnId,
            invocationRevision: first.invocation?.revision,
          },
    )
    if (choice === 'conditional') {
      expect(next.status).toBe(matched ? 'completed' : 'skipped')
      expect(next.condition).toBe(matched ? 'matched' : 'not_matched')
    }
  }
}
async function verifyNodes(a: Wire, b: Wire, nodes: WorkflowNode[]) {
  for (const node of nodes) {
    if (node.execution) {
      const { turnId, acceptedSeq } = node.execution
      const target = {
        threadId: node.threadId,
        execution: { turnId, acceptedSeq },
      }
      const access = await a.result('diagnostics/access', target)
      expect(access.rolloutExport).toBe(false)
      expect(access.throughSeq).toBe(node.throughSeq)
      const context = await b.result('context/read', target)
      expect(context.latestAttempt?.evidence?.version ?? null).toBe(
        node.kind === 'agent' ? 1 : null,
      )
      expect(
        (await b.result('diagnostics/read', target)).entries.every(
          (e) => e.turnId === turnId,
        ),
      ).toBe(true)
      expect(
        (
          await b.call('rollout/export', {
            threadId: node.threadId,
            throughSeq: node.throughSeq,
          })
        ).error.data,
      ).toMatchObject({ code: 'STALE_RESOURCE' })
    }
    if (node.kind === 'agent') {
      expect(node.job?.status).toBe('completed')
      expect(
        (
          await b.call('jobs/read', {
            threadId: node.threadId,
            jobId: node.job?.jobId ?? 'missing',
          })
        ).error.data,
      ).toMatchObject({ code: 'STALE_RESOURCE' })
    } else {
      expect(node.job).toBeNull()
      if (node.status === 'skipped') expect(node.invocation).toBeNull()
      else
        expect(node.invocation).toMatchObject({
          dispatch: 'dispatched',
          claimed: true,
          status: 'succeeded',
        })
    }
    expect(
      (await a.call('thread/read', { threadId: node.threadId })).error.data,
    ).toMatchObject({ code: 'STALE_RESOURCE' })
  }
}
async function restrictedDirectory(path: string, target: WorkflowAddress) {
  const db = await openThreadEventStorage({
    path,
    hostEpoch: historyWriteScope.hostEpoch,
    resolveAccess: async () => ({
      type: 'threads',
      threadIds: [target.threadId],
    }),
    validateCommits: true,
  })
  try {
    for (const principal of [
      profileBinding,
      { ...profileBinding, profileId: 'foreign' },
      { ...profileBinding, subjectId: 'foreign' },
    ]) {
      await db.read(
        { ...historyWriteScope, access: 'read', principal },
        async (view) => {
          assert(view.workflows)
          expect(await view.workflows.listRoots({})).toEqual({
            items: [],
            nextCursor: null,
          })
          expect(await view.workflows.readRoot(target)).toBeNull()
        },
      )
    }
  } finally {
    await db.close()
  }
}
for (const composition of ['static', 'cordis'] as const) {
  const start = async (path: string, env: Fixture, withoutModel = false) => {
    const jobs = await readNativeProductJobs(
      withoutModel
        ? { HARNESS_NATIVE_JOBS_CONFIG: env.config }
        : env.environment,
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
  test(
    `${composition} 无模型只授权本地统计，无 Agent 或父任务、无自动监听授权`,
    () =>
      withSqliteFile(async (path) => {
        using env = await seedNativeWorkflow(path, profileBinding, [
          'workflow/list',
          'workflow/read',
          'workflow/submit',
          'workflow/admission/read',
        ])
        const host = await start(path, env, true)
        try {
          const wire = await host.connect()
          const page = await wire.result('workflow/list', {})
          expect(page.choices).toEqual(['measure'])
          expect(page.canObserve).toBeFalse()
          expect((await wire.call('jobs/watch', {})).error.data).toMatchObject({
            code: 'PERMISSION_DENIED',
          })
          assert(page.submitRevision)
          for (const type of [
            'summary',
            'queued-review',
            'measure-report',
          ] as const)
            expect(
              (
                await wire.call(
                  'workflow/submit',
                  request(page.submitRevision, type),
                )
              ).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          const input = request(page.submitRevision, 'measure')
          const receipt = await wire.result('workflow/submit', input)
          const finished = await finish(wire, receipt)
          expect(finished.run.status).toBe('completed')
          expect(finished.nodes[0]?.invocation?.status).toBe('succeeded')
          expect((await wire.result('workflow/list', {})).items).toHaveLength(1)
          expect(env.model.received).toHaveLength(0)
          await env.update('background-revoked')
          await wire.closed
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
      }),
    15000,
  )
  test(
    `${composition} 五种定义与父任务、同请求、条件两侧、跨代原图、检查点和独立工具结算`,
    () =>
      withSqliteFile(async (path) => {
        using env = await seedNativeWorkflow(path, profileBinding)
        const host = await start(path, env)
        const saved: {
          input: SignedWorkflowSubmit
          receipt: SignedWorkflowReceipt
          run: WorkflowAddress
        }[] = []
        try {
          const a = await host.connect(),
            b = await host.connect()
          await b.result('jobs/watch', {})
          const page = await a.result('workflow/list', {})
          const revision = page.submitRevision
          assert(revision)
          expect(page.choices).toEqual(WorkflowChoiceSchema.options)
          expect(page.items).toHaveLength(0)
          for (const choice of [
            'measure',
            'summary',
            'review',
            'measure-report',
            'summary-measure',
            'conditional',
            'conditional',
            'queued-summary',
            'queued-review',
          ] as const) {
            const input = request(revision, choice)
            const matched =
              choice === 'conditional' &&
              saved.at(-1)?.input.choice === 'conditional'
            env.model.answer(matched ? '处理' : undefined)
            const startAt = b.frames.length
            expect(
              await a.result('workflow/admission/read', locate(input)),
            ).toEqual({ receipt: null })
            const [one, two] = await Promise.all([
              a.result('workflow/submit', input),
              b.result('workflow/submit', input),
            ])
            expect(one).toEqual(two)
            expect(
              await b.result('workflow/admission/read', locate(input)),
            ).toEqual({ receipt: one })
            expect(
              (
                await b.call('workflow/submit', {
                  ...input,
                  text: '另一份输入',
                })
              ).error.data,
            ).toMatchObject({ code: 'REQUEST_ID_CONFLICT' })
            const { nodes, run, canCancel } = await finish(b, one)
            saved.push({ input, receipt: one, run: target(run) })
            expect(run.status).toBe('completed')
            expect(canCancel).toBeFalse()
            verifyShape(nodes, choice, matched)
            await verifyNodes(a, b, nodes)
            expect(
              (
                await b.call('workflow/read', {
                  ...target(run),
                  threadId: 'other',
                })
              ).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
            await b.waitFor(() =>
              b.frames
                .slice(startAt)
                .find((f) => 'method' in f && f.method === 'jobs/changed'),
            )
          }
          const directory = await a.result('workflow/list', { limit: 5 })
          assert(directory.nextCursor)
          const end = await a.result('workflow/list', {
            cursor: directory.nextCursor,
          })
          expect([...directory.items, ...end.items].map(target)).toEqual(
            saved.map((x) => x.run).reverse(),
          )
          expect(
            (await a.result('jobs/list', {})).items.map((j) => j.kind),
          ).toEqual(['workflow', 'workflow'])
          for (const wire of [a, b]) {
            expect(JSON.stringify(wire.frames)).not.toMatch(
              /private-flow|claimToken|fixture-key|request_json|endpoint|assistantText|toolModelContent|modelContent|arguments|普通对话第/iu,
            )
            expect(Math.max(...wire.sizes)).toBeLessThanOrEqual(8192)
          }
          // 先手动读取，后挂接原连接。撤权应让两条订阅都收到不可用，不能被手动视图保护抢先断开。
          await a.result('jobs/watch', {})
          await env.update('background-v2')
          for (const page of [a, b])
            await page.waitFor(() =>
              page.frames.find(
                (frame) =>
                  'method' in frame &&
                  frame.method === 'jobs/changed' &&
                  JSON.stringify(frame.params).includes('unavailable'),
              ),
            )
          expect((await a.call('workflow/list', {})).error.data).toMatchObject({
            code: 'PERMISSION_DENIED',
          })
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        const mixed = saved.find((x) => x.input.choice === 'summary-measure')
        assert(mixed)
        await restrictedDirectory(path, mixed.run)
        expect(owner(path)).toBeNull()
        const count = env.model.received.length
        const reopened = await start(path, env)
        try {
          const wire = await reopened.connect()
          for (const { input, receipt, run } of saved) {
            expect(
              (await wire.result('workflow/admission/read', locate(input)))
                .receipt,
            ).toEqual(receipt)
            expect((await wire.result('workflow/read', run)).run.status).toBe(
              'completed',
            )
            expect(
              (await wire.call('workflow/submit', input)).error.data,
            ).toMatchObject({ code: 'STALE_RESOURCE' })
          }
          expect(env.model.received).toHaveLength(count)
          expect(env.model.rejected).toBe(0)
        } finally {
          await reopened.close()
        }
        expect(owner(path)).toBeNull()
      }),
    60000,
  )
  test(
    `${composition} 首节点执行中明确取消，第二根没有派发证据，只读授权重开不可重发`,
    () =>
      withSqliteFile(async (path) => {
        using env = await seedNativeWorkflow(path, profileBinding)
        const host = await start(path, env)
        const gate = Promise.withResolvers<void>()
        env.model.hold(gate.promise)
        let run!: WorkflowAddress
        try {
          const a = await host.connect(),
            b = await host.connect()
          const { submitRevision } = await a.result('workflow/list', {})
          assert(submitRevision)
          await a.result('jobs/watch', {})
          const input = request(submitRevision, 'summary-measure')
          const one = await a.result('workflow/submit', input)
          assert(one.mode === 'direct')
          run = target(one)
          await a.waitFor(() => env.model.received[0])
          expect((await b.result('workflow/read', run)).nodes[1]?.status).toBe(
            'waiting',
          )
          let position = a.frames.length
          expect((await b.result('workflow/cancel', run)).status).toBe(
            'cancelling',
          )
          gate.resolve()
          // 只有新提示才能补查。节点 Job 不可单独列出，仍须唤醒其所属的运行。
          const end = AbortSignal.timeout(8000)
          let detail: Awaited<ReturnType<typeof finish>>
          do {
            end.throwIfAborted()
            await a.waitFor(() =>
              a.frames
                .slice(position)
                .find((f) => 'method' in f && f.method === 'jobs/changed'),
            )
            position = a.frames.length
            detail = await a.result('workflow/read', run)
          } while (!isFinalWorkflow(detail.run.status))
          expect(await finish(a, one)).toEqual(detail)
          expect(detail.run.status).toBe('cancelled')
          expect(detail.nodes[1]?.execution).toBeNull()
          expect(detail.cancelRequested).toBeTrue()
        } finally {
          gate.resolve()
          await host.close()
        }
        using locked = await seedNativeWorkflow(path, profileBinding, [
          'workflow/read',
          'workflow/list',
          'jobs/watch',
        ])
        const reopened = await start(path, locked)
        try {
          const wire = await reopened.connect()
          expect((await wire.result('workflow/list', {})).choices).toEqual([])
          expect(
            (await wire.result('workflow/read', run)).canCancel,
          ).toBeFalse()
          expect(
            (await wire.call('workflow/cancel', run)).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect((await wire.call('jobs/list', {})).error.data).toMatchObject({
            code: 'PERMISSION_DENIED',
          })
          expect(locked.model.received).toHaveLength(0)
        } finally {
          await reopened.close()
        }
        expect(owner(path)).toBeNull()
      }),
    24000,
  )
}
