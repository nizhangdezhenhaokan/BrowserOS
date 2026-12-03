import assert from 'node:assert/strict'
import type {
  HostControlPlaneContext,
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { caller, requireSuccess } from '../fixtures/core-sqlite-harness'
import { goalRequest, goalText } from '../fixtures/goal-request'
import { jobOptions } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

/** 同一 exe 的可信 Host 探针，以独立数据库执行 Goal 并关闭。 */
export async function runCompiledGoal(
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
) {
  const path = process.argv[3]
  assert(path, 'Goal 探针需要 SQLite 路径')
  const hostEpoch = crypto.randomUUID()
  const model = modelFixture({ finalStep: 1, finalText: () => goalText })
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
    const goals = host.goals
    assert(services && goals)
    const who = caller(hostEpoch)
    const { thread } = requireSuccess(
      await services.facade.createThread(who, {}),
    )
    const { goalId, threadId } = requireSuccess(
      await goals.create(who, goalRequest(thread.threadId)),
    )
    const deadline = performance.now() + 5_000
    let snapshot = requireSuccess(await goals.read(who, { goalId, threadId }))
    while (snapshot.status !== 'succeeded' && performance.now() < deadline) {
      await Bun.sleep(10)
      snapshot = requireSuccess(await goals.read(who, { goalId, threadId }))
    }
    assert.equal(snapshot.status, 'succeeded', JSON.stringify(snapshot))
    assert.equal(model.requests.length, 1)
  } finally {
    const outcome = await host.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    })
    assert.equal(outcome.status, 'stopped')
  }
}
