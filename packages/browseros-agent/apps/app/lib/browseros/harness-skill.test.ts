import { expect, test } from 'bun:test'
import { harnessSkillReader } from './harness-skill'

const ref = {
  skillId: 'demo',
  revision: '1'.repeat(64),
  digest: '2'.repeat(64),
}
const item = {
  ...ref,
  name: 'demo',
  description: '',
  modelDisabled: true,
  readable: true,
}
const first = { items: [item], catalogRevision: 3, nextOffset: 1, offset: 0 }
const second = {
  items: [{ ...item, skillId: 'other' }],
  catalogRevision: 3,
  nextOffset: null,
  offset: 1,
}
const locator = { ...ref, catalogRevision: 3 }
const text = { ...locator, body: '<script>', truncated: false }
const signal = new AbortController().signal
function reader(results: unknown[], connected = signal) {
  const sent: unknown[] = []
  const client = {
    request: async (method: string, params: unknown) => {
      sent.push({ method, params })
      return results.shift()
    },
  } as unknown as Parameters<typeof harnessSkillReader>[0]
  return { sent, ...harnessSkillReader(client, connected) }
}
test('原生技能只发固定目录页和精确原版引用', async () => {
  const source = reader([first, second, text])
  expect((await source.list(signal)).items).toEqual([
    ...first.items,
    ...second.items,
  ])
  expect(await source.read(locator, signal)).toEqual(text)
  expect(source.sent).toEqual([
    { method: 'skill/list', params: {} },
    { method: 'skill/list', params: { catalogRevision: 3, offset: 1 } },
    { method: 'skill/read', params: locator },
  ])
})
test('拒绝跨代、重复项、游标倒退、旧文件及迟到正文', async () => {
  for (const patch of [
    { catalogRevision: 4 },
    { offset: 0 },
    { items: [item] },
    { nextOffset: 1 },
  ]) {
    await expect(
      reader([first, { ...second, ...patch }]).list(signal),
    ).rejects.toThrow()
  }
  for (const patch of [
    { skillId: 'other' },
    { revision: ref.digest },
    { digest: ref.revision },
    { catalogRevision: 4 },
  ]) {
    await expect(
      reader([{ ...text, ...patch }]).read(locator, signal),
    ).rejects.toThrow()
  }
  const owner = new AbortController()
  const pending = reader([text], owner.signal).read(locator, signal)
  owner.abort()
  await expect(pending).rejects.toThrow()
})
