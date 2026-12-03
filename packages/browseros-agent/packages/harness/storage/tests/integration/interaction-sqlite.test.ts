import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import type { QuestionSnapshot } from '@browseros/harness-protocol/domain/question'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import type { HostRuntimeOptions } from '../../../boot/src/lifecycle/host-runtime'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import {
  caller,
  loseSqliteCommitAcknowledgement,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  createInteractionHost,
  interactionFixture,
  interactionShutdown,
  startInteractionTurn,
  waitForInteraction,
} from '../fixtures/interaction'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = fileURLToPath(
  new URL('../fixtures/sqlite-interaction-crash-child.ts', import.meta.url),
)

function readDb<T>(path: string, read: (db: Database) => T) {
  using db = new Database(path, { readonly: true })
  return read(db)
}

function answerFor({
  threadId,
  turnId,
  questionId,
  revision,
}: QuestionSnapshot) {
  return {
    threadId,
    turnId,
    questionId,
    expectedRevision: revision,
    requestId: 'answer-1',
    optionId: 'report',
  }
}

function expectError(result: unknown, code: string) {
  expect(result).toMatchObject({ ok: false, error: { data: { code } } })
}

describe.each(['static', 'cordis'] as const)(
  'Interaction SQLite %s',
  (composition) => {
    const createHost = (options: HostRuntimeOptions) =>
      createHostLifecycle({ ...options, composition })

    test('重新查询原问题并授权答复后，只有原 Turn 消费一次持久答案', () =>
      withSqliteFile(async (path) => {
        const answering = { allowed: true }
        const reading = { allowed: true }
        const fixture = interactionFixture(path, 'question-main', {
          answering,
          reading,
        })
        const { host, control } = await createInteractionHost(
          createHost,
          fixture.options,
        )
        expect(host.interaction).toBeNull()
        try {
          await host.start()
          const services = (await control).getServices()
          const interaction = host.interaction
          if (!services || !interaction) throw new Error('Host 未就绪')
          expect(Object.hasOwn(services, 'interaction')).toBe(false)
          const { facade } = services
          const { who, model } = fixture
          const target = await startInteractionTurn(facade, who)
          const question = await waitForInteraction(async () =>
            requireSuccess(
              await interaction.pending(caller(who.hostEpoch), target),
            ),
          )
          const request = answerFor(question)
          const original = { ...target, questionId: question.questionId }
          expect(question).toMatchObject({
            ...original,
            prompt: fixture.prompt,
            revision: 1,
            status: 'pending',
            answer: null,
          })
          expect(
            requireSuccess(
              await interaction.read(caller(who.hostEpoch), original),
            ),
          ).toEqual(question)
          expect(model.requests).toHaveLength(1)
          expect(
            requireSuccess(await facade.readTurn(who, target)).turn.status,
          ).toBe('running')
          const evidence = readDb(path, (db) =>
            db
              .query(`
          SELECT q.thread_id AS threadId, q.turn_id AS turnId, q.invocation_id AS invocationId,
                 i.dispatch_claimed AS claimed, i.claimed_revision AS claimedRevision,
                 json_extract(q.binding_json, '$.snapshot.itemId') AS itemId,
                 json_extract(q.binding_json, '$.claimRevision') AS claimRevision,
                 json_extract(i.snapshot_json, '$.origin.itemId') AS claimedItem
          FROM harness_questions q JOIN harness_tool_invocations i USING (profile_id, thread_id, turn_id, invocation_id)
        `)
              .get(),
          )
          expect(evidence).toMatchObject({
            ...target,
            invocationId: question.invocationId,
            claimed: 1,
            itemId: question.itemId,
            claimedItem: question.itemId,
            claimRevision: (evidence as { claimedRevision: number })
              .claimedRevision,
          })
          for (const principal of [
            { ...who.principal, profileId: 'other-profile' },
            { ...who.principal, subjectId: 'other-subject' },
          ]) {
            const other = { ...who, principal }
            expectError(
              await interaction.read(other, original),
              'PERMISSION_DENIED',
            )
            expectError(
              await interaction.answer(other, request),
              'PERMISSION_DENIED',
            )
          }
          expectError(
            await interaction.read(caller('other-host'), original),
            'PERMISSION_DENIED',
          )
          reading.allowed = false
          expectError(
            await interaction.pending(who, target),
            'PERMISSION_DENIED',
          )
          reading.allowed = true
          answering.allowed = false
          expectError(
            await interaction.answer(who, request),
            'PERMISSION_DENIED',
          )
          answering.allowed = true
          expectError(
            await interaction.answer(who, {
              ...request,
              threadId: 'other-thread',
            }),
            'STALE_RESOURCE',
          )
          expectError(
            await interaction.answer(who, { ...request, expectedRevision: 2 }),
            'STALE_RESOURCE',
          )
          expectError(
            await interaction.answer(who, {
              ...request,
              optionId: 'unoffered',
            }),
            'CAPABILITY_UNSUPPORTED',
          )
          expect(model.requests).toHaveLength(1)
          const receipts = await Promise.all([
            interaction.answer(who, request),
            interaction.answer(caller(who.hostEpoch), request),
          ])
          const [receipt, replay] = receipts.map(requireSuccess)
          expect(replay).toEqual(receipt)
          expect(receipt).toMatchObject({
            ...original,
            requestId: request.requestId,
            optionId: 'report',
            revision: 2,
          })
          expectError(
            await interaction.answer(who, { ...request, optionId: 'summary' }),
            'REQUEST_ID_CONFLICT',
          )
          expectError(
            await interaction.answer(who, {
              ...request,
              requestId: 'different',
            }),
            'STALE_RESOURCE',
          )
          const final = await waitForInteraction(async () => {
            const { turn } = requireSuccess(await facade.readTurn(who, target))
            return turn.status === 'completed' ? turn : null
          })
          expect(final.status).toBe('completed')
          expect(
            requireSuccess(await interaction.pending(who, target)),
          ).toBeNull()
          expect(
            requireSuccess(await interaction.read(who, original)),
          ).toMatchObject({ status: 'answered', answer: receipt })
          expect(model.requests).toHaveLength(2)
          expect(
            model.requests[1]?.input.messages.filter(
              ({ role }) => role === 'tool',
            ),
          ).toEqual([
            {
              role: 'tool',
              modelCallId: 'proposal-1',
              invocationId: question.invocationId,
              status: 'succeeded',
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    questionId: question.questionId,
                    optionId: 'report',
                    label: '报告',
                  }),
                },
              ],
            },
          ])
          readDb(path, (db) => {
            expect(
              db
                .query(
                  'SELECT turn_id AS turnId FROM harness_model_attempts ORDER BY recorded_at',
                )
                .all(),
            ).toEqual([{ turnId: target.turnId }, { turnId: target.turnId }])
            expect(
              db
                .query(
                  "SELECT seq, json_extract(event_json, '$.snapshot.status') AS status FROM harness_question_events ORDER BY seq",
                )
                .all(),
            ).toEqual([
              { seq: 1, status: 'pending' },
              { seq: 2, status: 'answered' },
            ])
          })
        } finally {
          expect(await host.shutdown(interactionShutdown())).toMatchObject({
            status: 'stopped',
          })
        }
        expect(host.interaction).toBeNull()
      }))

    test('丢失提问和答复各自的提交回执后核对原记录并继续', () =>
      withSqliteFile(async (path) => {
        const { options, who, model } = interactionFixture(path, 'question-ack')
        const { host, control } = await createInteractionHost(
          createHost,
          options,
        )
        try {
          await host.start()
          const facade = (await control).getServices()?.facade
          const interaction = host.interaction
          if (!facade || !interaction) throw new Error('Host 未就绪')
          const question = await (async () => {
            using ack = loseSqliteCommitAcknowledgement(
              "SELECT 1 FROM harness_questions WHERE status = 'pending'",
            )
            const target = await startInteractionTurn(facade, who)
            const result = await waitForInteraction(async () =>
              requireSuccess(await interaction.pending(who, target)),
            )
            expect(ack.lost()).toBe(true)
            return result
          })()
          const request = answerFor(question)
          {
            using ack = loseSqliteCommitAcknowledgement(
              "SELECT 1 FROM harness_questions WHERE status = 'answered'",
            )
            const answer = requireSuccess(
              await interaction.answer(who, request),
            )
            expect(ack.lost()).toBe(true)
            expect(
              requireSuccess(await interaction.answer(who, request)),
            ).toEqual(answer)
          }
          await waitForInteraction(async () => {
            const { turn } = requireSuccess(
              await facade.readTurn(who, {
                threadId: question.threadId,
                turnId: question.turnId,
              }),
            )
            return turn.status === 'completed' ? turn : null
          })
          expect(model.requests).toHaveLength(2)
          expect(
            readDb(path, (db) =>
              db.query('SELECT count(*) AS count FROM harness_questions').get(),
            ),
          ).toEqual({ count: 1 })
        } finally {
          expect(await host.shutdown(interactionShutdown())).toMatchObject({
            status: 'stopped',
          })
        }
      }))

    test.each(['cancelled', 'expired'] as const)(
      '原调用关闭后拒绝答复：%s',
      (closure) =>
        withSqliteFile(async (path) => {
          const settings = closure === 'expired' ? { timeoutMs: 500 } : {}
          const { options, who, model } = interactionFixture(
            path,
            'question-closure',
            settings,
          )
          const { host, control } = await createInteractionHost(
            createHost,
            options,
          )
          try {
            await host.start()
            const facade = (await control).getServices()?.facade
            const interaction = host.interaction
            if (!facade || !interaction) throw new Error('Host 未就绪')
            const target = await startInteractionTurn(facade, who)
            const question = await waitForInteraction(async () =>
              requireSuccess(await interaction.pending(who, target)),
            )
            if (closure === 'cancelled')
              requireSuccess(await facade.interruptTurn(who, target))
            const request = answerFor(question)
            const original = { ...target, questionId: question.questionId }
            const exposed = await waitForInteraction(async () => {
              const state = requireSuccess(
                await interaction.read(who, original),
              )
              return state.status === closure ? state : null
            })
            expect(exposed).toMatchObject({ revision: 2, answer: null })
            expectError(
              await interaction.answer(who, request),
              'STALE_RESOURCE',
            )
            const expected = closure === 'cancelled' ? 'cancelled' : 'completed'
            await waitForInteraction(async () => {
              const { turn } = requireSuccess(
                await facade.readTurn(who, target),
              )
              return turn.status === expected ? turn : null
            })
            expect(model.requests).toHaveLength(closure === 'cancelled' ? 1 : 2)
          } finally {
            expect(await host.shutdown(interactionShutdown())).toMatchObject({
              status: 'stopped',
            })
          }
        }),
    )

    test.each(['read-only', 'revoked', 'tool-limit'] as const)(
      '原执行权限拒绝提问且零写入：%s',
      (reason) =>
        withSqliteFile(async (path) => {
          let allowed = true
          const { options, who, model } = interactionFixture(
            path,
            'question-denied',
            {
              readOnly: reason === 'read-only',
              maxTools: reason === 'tool-limit' ? 1 : 2,
              canAsk: () => allowed,
              beforeStep(step) {
                if (step === 1 && reason === 'revoked') allowed = false
                return undefined
              },
            },
          )
          const { host, control } = await createInteractionHost(
            createHost,
            options,
          )
          try {
            await host.start()
            const facade = (await control).getServices()?.facade
            const interaction = host.interaction
            if (!facade || !interaction) throw new Error('Host 未就绪')
            const target = await startInteractionTurn(facade, who)
            await waitForInteraction(async () => {
              const { turn } = requireSuccess(
                await facade.readTurn(who, target),
              )
              return turn.status === 'completed' || turn.status === 'failed'
                ? turn
                : null
            })
            expect(model.requests.length).toBeGreaterThan(0)
            expect(
              requireSuccess(await interaction.pending(who, target)),
            ).toBeNull()
            expect(
              readDb(path, (db) =>
                db
                  .query('SELECT count(*) AS count FROM harness_questions')
                  .get(),
              ),
            ).toEqual({ count: 0 })
            expect(
              readDb(path, (db) =>
                db
                  .query(
                    'SELECT count(*) AS count FROM harness_tool_invocations WHERE dispatch_claimed = 1',
                  )
                  .get(),
              ),
            ).toEqual({ count: 0 })
          } finally {
            expect(await host.shutdown(interactionShutdown())).toMatchObject({
              status: 'stopped',
            })
          }
        }),
    )

    test.each(['question-pending', 'question-answered'] as const)(
      '硬退出保留原问答且零重派发：%s',
      (boundary) =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(child, boundary, path, composition)
          const before = readDb(path, (db) =>
            db
              .query<{ binding_json: string }, []>(
                'SELECT binding_json FROM harness_questions',
              )
              .get(),
          )
          if (!before) throw new Error('旧 Host 未持久化问题')
          const original = (
            JSON.parse(before.binding_json) as { snapshot: QuestionSnapshot }
          ).snapshot
          const request = { ...answerFor(original), expectedRevision: 1 }
          const { threadId, turnId, questionId } = original
          const epoch = 'question-recovered'
          const { options, model, who } = interactionFixture(path, epoch)
          let fenced = false
          const recovery = createBootStartupRecovery({
            clock: { now: Date.now },
            maxTargets: 5,
            maxRecoveryFacts: 20,
            async resolveScope() {
              return scope(epoch, 'write')
            },
            async verifyRecovery() {
              expect(fenced).toBe(true)
              return { ok: true, value: null }
            },
          })
          const { host, control } = await createInteractionHost(createHost, {
            ...options,
            storage: {
              ...options.storage,
              async verifyPreviousHost(previous) {
                fenced = previous.hostEpoch === 'question-old'
                return fenced
              },
            },
            core: { ...options.core, checkStartup: recovery.checkStartup },
          })
          try {
            await host.start()
            const interaction = host.interaction
            const facade = (await control).getServices()?.facade
            if (!interaction || !facade) throw new Error('Host 未就绪')
            const question = requireSuccess(
              await interaction.read(who, { threadId, turnId, questionId }),
            )
            if (boundary === 'question-answered') {
              expect(question).toEqual(original)
              expect(question.status).toBe('answered')
              if (!original.answer) throw new Error('旧 Host 未持久化答复')
              expect(
                requireSuccess(await interaction.answer(who, request)),
              ).toEqual(original.answer)
            } else {
              expect(question).toMatchObject({
                ...original,
                status: 'interrupted',
                revision: 2,
                updatedAt: question.updatedAt,
              })
              expectError(
                await interaction.answer(who, request),
                'STALE_RESOURCE',
              )
            }
            expect(
              requireSuccess(
                await interaction.pending(who, { threadId, turnId }),
              ),
            ).toBeNull()
            expect(
              requireSuccess(await facade.readTurn(who, { threadId, turnId }))
                .turn.status,
            ).toBe('interrupted')
            expect(model.requests).toHaveLength(0)
            expect(
              readDb(path, (db) =>
                db
                  .query(
                    'SELECT count(*) AS count FROM harness_tool_invocations',
                  )
                  .get(),
              ),
            ).toEqual({ count: 1 })
          } finally {
            expect(await host.shutdown(interactionShutdown())).toMatchObject({
              status: 'stopped',
            })
          }
        }),
      20_000,
    )
  },
)
