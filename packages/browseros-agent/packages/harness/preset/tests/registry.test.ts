import { expect, test } from 'bun:test'
import { browserDefinition } from '../src/agents/browser'
import { orchestratorDefinition } from '../src/agents/orchestrator'
import { createPresetRegistry } from '../src/registry'

const root = {
  presetId: 'orchestrator',
  revision: 'root-1',
  agent: orchestratorDefinition,
}
const child = {
  presetId: 'browser',
  revision: 'browser-1',
  agent: browserDefinition,
}
const batch = {
  revision: 1,
  defaultRootAgentId: 'orchestrator',
  agents: [root, child],
}

test('Profile 明确默认、未知显式选择和整批失败', () => {
  const registry = createPresetRegistry('host')
  const copied = structuredClone(batch)
  registry.publish('p1', copied)
  const entry = registry.select('p1')
  copied.agents[0]?.agent.instructions.splice(0)
  expect(entry?.definition.agent.instructions).toEqual(
    orchestratorDefinition.instructions,
  )
  expect(Object.isFrozen(entry?.definition.agent.instructions)).toBe(true)
  expect(registry.select('p1', 'unknown')).toBeUndefined()
  expect(registry.select('p2', 'orchestrator')).toBeUndefined()
  expect(registry.exact('p2', root)).toBeUndefined()

  for (const invalid of [
    { ...batch, revision: 2, defaultRootAgentId: 'browser' },
    { ...batch, revision: 2, agents: [root, root] },
    {
      ...batch,
      revision: 2,
      agents: [root, { ...child, presetId: '../browser' }],
    },
    {
      ...batch,
      revision: 2,
      agents: [
        root,
        {
          ...child,
          agent: { ...browserDefinition, creation: 'root' as const },
        },
      ],
    },
    {
      ...batch,
      revision: 2,
      agents: [root, { ...child, approvalPolicy: 'never' }],
    },
    { ...batch, revision: 2, agents: [{ ...root, tools: [] }, child] },
  ]) {
    expect(() => registry.publish('p1', invalid)).toThrow()
    expect(registry.select('p1')).toBe(entry)
    expect(entry?.lifetime.aborted).toBe(false)
    expect(registry.exact('p1', child)?.definition).toEqual(child)
  }
})

test('换版显式保留旧版，撤销后不能复活原身份', () => {
  const registry = createPresetRegistry('host')
  registry.publish('p', batch)
  const first = registry.select('p')
  const next = { ...root, revision: 'root-2' }
  const update = {
    ...batch,
    revision: 2,
    agents: [next, child],
    retained: [root],
  }
  const retained = { presetId: root.presetId, revision: root.revision }
  expect(() => registry.publish('p', update)).toThrow()
  registry.publish('p', { ...update, retained: [retained] })
  expect(registry.select('p')?.definition).toEqual(next)
  expect(registry.exact('p', root)).toBe(first)
  let observed: unknown
  first?.lifetime.addEventListener('abort', () => {
    observed = [
      registry.select('p')?.definition.revision,
      registry.exact('p', root),
    ]
  })
  registry.publish('p', { ...batch, revision: 3, agents: [next, child] })
  expect(observed).toEqual(['root-2', undefined])
  expect(first?.lifetime.aborted).toBe(true)
  expect(() => registry.publish('p', { ...batch, revision: 4 })).toThrow()
  registry.publish('p', { revision: 4, defaultRootAgentId: null, agents: [] })
  expect(registry.select('p')).toBeUndefined()
})
