import assert from 'node:assert/strict'
import type {
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { requireSuccess } from '../fixtures/core-sqlite-harness'
import {
  createInteractionHost,
  interactionFixture,
  interactionShutdown,
  startInteractionTurn,
  waitForInteraction,
} from '../fixtures/interaction'

/** 编译 Host 用可信问答入口驱动原 Native Loop。 */
export async function runCompiledInteraction(
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
) {
  const path = process.argv[3]
  assert(path, 'Interaction 探针需要 SQLite 路径')
  const { options, who, model } = interactionFixture(path, crypto.randomUUID())
  const { host, control } = await createInteractionHost(createHost, options)
  try {
    await host.start()
    const interaction = host.interaction
    const facade = (await control).getServices()?.facade
    assert(interaction && facade)
    const target = await startInteractionTurn(facade, who)
    const { questionId, revision } = await waitForInteraction(async () =>
      requireSuccess(await interaction.pending(who, target)),
    )
    const original = { ...target, questionId }
    assert.equal(
      requireSuccess(await interaction.read(who, original)).status,
      'pending',
    )
    assert.equal(model.requests.length, 1)
    const receipt = requireSuccess(
      await interaction.answer(who, {
        ...original,
        requestId: 'compiled-answer',
        expectedRevision: revision,
        optionId: 'report',
      }),
    )
    await waitForInteraction(async () => {
      const { turn } = requireSuccess(await facade.readTurn(who, target))
      return turn.status === 'completed' ? turn : null
    })
    assert.equal(model.requests.length, 2)
    assert.deepEqual(
      requireSuccess(await interaction.read(who, original)).answer,
      receipt,
    )
  } finally {
    assert.equal((await host.shutdown(interactionShutdown())).status, 'stopped')
  }
}
