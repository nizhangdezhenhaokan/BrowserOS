import assert from 'node:assert/strict'
import type {
  HostControlPlaneContext,
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { caller, requireSuccess } from '../fixtures/core-sqlite-harness'
import { jobOptions } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { planRequest } from '../fixtures/plan-request'

/** 在编译产物内从可信 Host 确认内容第二版，退出前等待原执行。 */
export async function runCompiledPlan(
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
) {
  const path = process.argv[3]
  assert(path, 'Plan 探针需要 SQLite 路径')
  const hostEpoch = crypto.randomUUID()
  const model = modelFixture({ finalStep: 1 })
  const { options } = loopFixture(path, model, false, undefined, hostEpoch)
  const control = Promise.withResolvers<HostControlPlaneContext>()
  const host = await createHost({
    bootstrap: { ...options, jobs: jobOptions(hostEpoch) },
    startupRollbackTimeoutMs: 5_000,
    controlPlane: {
      async start(context) {
        control.resolve(context)
      },
      async close() {},
    },
  })
  try {
    await host.start()
    const services = (await control.promise).getServices()
    const plans = host.plans
    assert(services && plans)
    const who = caller(hostEpoch)
    const { thread } = requireSuccess(
      await services.facade.createThread(who, {}),
    )
    const request = planRequest(thread.threadId)
    const { planId, threadId, revision } = requireSuccess(
      await plans.create(who, request),
    )
    const target = { planId, threadId }
    const edited = requireSuccess(
      await plans.edit(who, {
        ...target,
        expectedRevision: revision,
        node: {
          ...request.node,
          input: [{ type: 'text', text: '编译产物执行第二版' }],
        },
      }),
    )
    assert.equal(model.requests.length, 0)
    const receipt = requireSuccess(
      await plans.confirm(who, {
        ...target,
        expectedRevision: edited.revision,
        requestId: 'compiled-confirm',
      }),
    )
    const deadline = performance.now() + 5_000
    let snapshot = requireSuccess(await plans.read(who, target))
    while (
      snapshot.workflow?.status !== 'completed' &&
      performance.now() < deadline
    ) {
      await Bun.sleep(10)
      snapshot = requireSuccess(await plans.read(who, target))
    }
    assert.equal(
      snapshot.workflow?.status,
      'completed',
      JSON.stringify(snapshot),
    )
    assert.equal(snapshot.workflow.workflowRunId, receipt.workflowRunId)
    assert.equal(snapshot.workflow.jobId, receipt.jobId)
    assert.equal(model.requests.length, 1)
  } finally {
    const outcome = await host.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    })
    assert.equal(outcome.status, 'stopped')
  }
}
