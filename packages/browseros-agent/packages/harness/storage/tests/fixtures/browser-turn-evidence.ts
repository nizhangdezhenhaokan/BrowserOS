import { expect } from 'bun:test'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import type {
  PersistedTurnAdmission,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { readBrowserEvidence } from '../../../boot/src/factories/browser-turn-evidence'
import { sqliteOptions } from './core-sqlite-harness'
import { readPresetTurn } from './preset'

function registration(reference: ToolRegistrationReference) {
  return {
    reference,
    matches: (candidate: ToolRegistrationReference) =>
      isDeepStrictEqual(candidate, reference),
  }
}

/** 读取刚刚完成的真实静态/Cordis 执行。仅替换读视图的返回值，不修改持久记录。 */
async function checkEvidence(
  view: PersistenceReadView,
  admission: PersistedTurnAdmission,
) {
  const { threadId, turnId } = admission.receipt
  const { toolInvocations, delegations, toolApprovals } = view
  assert(toolInvocations.readTask && delegations?.settlement)
  const snapshot = await view.turns.read(threadId, turnId)
  const [edge] = await delegations.children(threadId, turnId)
  const [parent] = await toolInvocations.readTask(threadId, turnId)
  assert(snapshot && edge && parent?.snapshot.status === 'succeeded')
  const { child } = edge
  const [ax] = await toolInvocations.readTask(child.threadId, child.turnId)
  const stored = await view.admissions.find(child.threadId, edge.childRequestId)
  const approval = await toolApprovals.read(edge.parentInvocationId)
  const settled = await delegations.settlement(edge)
  assert(
    ax?.snapshot.status === 'succeeded' &&
      ax.snapshot.origin.source === 'model',
  )
  assert(
    stored?.context.lineage.type === 'delegation' &&
      approval?.consumption &&
      settled,
  )
  expect(parent.claimedRevision).toBe(edge.authorizationRevision)
  expect(ax.claimedRevision).toBeTruthy()
  const original = { snapshot, admission, active: false }
  const read = (overrides: Partial<PersistenceReadView>) =>
    readBrowserEvidence(
      { ...view, ...overrides },
      original,
      { matchesSnapshot: registration(ax.snapshot.tool).matches },
      registration(parent.snapshot.tool),
    )
  expect(await read({})).toMatchObject({
    ok: true,
    value: { summaryAfterSeq: expect.any(Number) },
  })
  async function stale(overrides: Partial<PersistenceReadView>) {
    expect(await read(overrides)).toMatchObject({
      ok: false,
      error: { data: { code: 'STALE_RESOURCE' } },
    })
  }
  for (const children of [
    [],
    [edge, edge],
    [{ ...edge, parentSeq: approval.requestedSeq }],
    [{ ...edge, authorizationRevision: 'foreign-revision' }],
    [{ ...edge, parentInvocationId: 'foreign' }],
    [{ ...edge, parentItemId: 'other' }],
    [{ ...edge, child: { ...child, agentInstanceId: 'another-agent' } }],
    [{ ...edge, parent: { ...edge.parent, agentInstanceId: 'other-root' } }],
  ])
    await stale({
      delegations: { ...delegations, children: async () => children },
    })
  for (const changed of [
    { ...approval, consumption: null },
    { ...approval, decision: null },
    { ...approval, request: { ...approval.request, approvalId: 'other' } },
    { ...approval, itemId: edge.parentItemId },
    { ...approval, requestedSeq: snapshot.turn.acceptedSeq },
  ])
    await stale({
      toolApprovals: { ...toolApprovals, read: async () => changed },
    })
  for (const context of [
    { ...stored.context, hostEpoch: 'another-host' },
    {
      ...stored.context,
      principal: { ...stored.context.principal, subjectId: 'another-owner' },
    },
    {
      ...stored.context,
      lineage: { ...stored.context.lineage, parentTurnId: 'another-turn' },
    },
    {
      ...stored.context,
      lineage: { ...stored.context.lineage, delegationId: 'another-link' },
    },
  ])
    await stale({ admissions: { find: async () => ({ ...stored, context }) } })
  for (const event of [
    null,
    { ...settled, profileId: 'other' },
    { ...settled, seq: edge.parentSeq },
    { ...settled, payload: { ...settled.payload, summary: '另一份结果' } },
    { ...settled, payload: { ...settled.payload, unresolved: ['other'] } },
    { ...settled, payload: { ...settled.payload, childThroughSeq: 1 } },
    {
      ...settled,
      payload: { ...settled.payload, status: 'cancelled' as const },
    },
  ])
    await stale({
      delegations: { ...delegations, settlement: async () => event },
    })

  type Calls = readonly (typeof ax)[]
  const tools = (root: Calls, childCalls: Calls) => ({
    toolInvocations: {
      ...toolInvocations,
      readTask: async (id: string) => (id === threadId ? root : childCalls),
    },
  })
  for (const calls of [
    [ax, ax],
    [
      {
        ...ax,
        snapshot: {
          ...ax.snapshot,
          output: { ...ax.snapshot.output, value: { text: 42 } },
        },
      },
    ],
    [
      {
        ...ax,
        snapshot: {
          ...ax.snapshot,
          authorization: {
            ...ax.snapshot.authorization,
            invocationId: 'forged',
          },
        },
      },
    ],
    [{ ...ax, claimed: false }],
    [{ ...ax, claimedRevision: null }],
    [
      {
        ...ax,
        snapshot: {
          ...ax.snapshot,
          output: {
            ...ax.snapshot.output,
            value: { text: '不匹配的模型反馈' },
          },
        },
      },
    ],
    [{ ...ax, snapshot: { ...ax.snapshot, tool: parent.snapshot.tool } }],
    [
      {
        ...ax,
        snapshot: {
          ...ax.snapshot,
          origin: { ...ax.snapshot.origin, turn: edge.parent },
        },
      },
    ],
    [
      {
        ...ax,
        snapshot: {
          ...ax.snapshot,
          intent: { ...ax.snapshot.intent, resources: [] },
        },
      },
    ],
  ])
    await stale(tools([parent], calls))
  await stale(tools([parent, parent], [ax]))
  await stale(tools([{ ...parent, claimed: false }], [ax]))
  await stale(tools([{ ...parent, claimedRevision: 'wrong-version' }], [ax]))
  await stale(
    tools(
      [
        {
          ...parent,
          snapshot: {
            ...parent.snapshot,
            output: { ...parent.snapshot.output, modelContent: [] },
          },
        },
      ],
      [ax],
    ),
  )
  const output = { ...parent.snapshot.output, value: { childTurnId: 'forged' } }
  await stale(
    tools([{ ...parent, snapshot: { ...parent.snapshot, output } }], [ax]),
  )
  const missing = await read(tools([parent], []))
  expect(missing).toMatchObject({
    ok: true,
    value: { delegation: { child: { axStatus: null } } },
  })
  if (missing.ok) expect(missing.value.summaryAfterSeq).toBeUndefined()
  const { settlement: _settlement, ...withoutSettlement } = delegations
  expect(await read({ delegations: withoutSettlement })).toMatchObject({
    ok: false,
    error: { data: { code: 'CAPABILITY_UNSUPPORTED' } },
  })
  expect(await read({})).toMatchObject({
    ok: true,
    value: { summaryAfterSeq: expect.any(Number) },
  })
}

export async function checkBrowserEvidenceIsolation(
  path: string,
  rootId: string | undefined,
) {
  if (!rootId) return
  const { admission } = readPresetTurn(path, rootId)
  const hostEpoch = 'browser-evidence-verifier'
  const { principal } = admission.context
  const scope = {
    hostEpoch,
    principal,
    access: 'read',
    authorization: { scopeId: 'verification', policyRevision: '1' },
  } as const
  const storage = await createSqliteStorage({
    ...sqliteOptions(path, hostEpoch),
    async resolveAccess(input) {
      assert.deepEqual(input, scope)
      return { type: 'profile' }
    },
  })
  try {
    await storage.persistence.read(scope, (view) =>
      checkEvidence(view, admission),
    )
  } finally {
    await storage.owner.close()
  }
}
