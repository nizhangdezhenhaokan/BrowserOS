import assert from 'node:assert/strict'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { requireSuccess } from './core-sqlite-harness'
import {
  createInteractionHost,
  interactionFixture,
  startInteractionTurn,
  waitForInteraction,
} from './interaction'

const [boundary, path, composition] = process.argv.slice(2)
assert(
  (boundary === 'question-pending' || boundary === 'question-answered') &&
    path &&
    (composition === 'static' || composition === 'cordis'),
)
const blocked = Promise.withResolvers<void>()
const { options, who } = interactionFixture(path, 'question-old', {
  timeoutMs: 30_000,
  beforeStep: (step) => (step === 2 ? blocked.promise : undefined),
})
const { host, control } = await createInteractionHost(
  (input) => createHostLifecycle({ ...input, composition }),
  options,
)
await host.start()
const facade = (await control).getServices()?.facade
const interaction = host.interaction
assert(facade && interaction)
const target = await startInteractionTurn(facade, who)
const question = await waitForInteraction(async () =>
  requireSuccess(await interaction.pending(who, target)),
)
if (boundary === 'question-answered') {
  requireSuccess(
    await interaction.answer(who, {
      ...target,
      questionId: question.questionId,
      expectedRevision: question.revision,
      requestId: 'answer-1',
      optionId: 'report',
    }),
  )
}
process.stdout.write(`${boundary}\n`)
setInterval(() => {}, 1000)
