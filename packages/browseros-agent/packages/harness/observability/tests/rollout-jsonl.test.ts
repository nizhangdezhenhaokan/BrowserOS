import { expect, test } from 'bun:test'
import { RolloutManifestSchema } from '@browseros/harness-protocol/app/rollout'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import streamFixture from '../../protocol/tests/app/fixtures/event-stream.json'
import fixture from '../../protocol/tests/app/fixtures/rollout.json'
import { createRolloutJsonl } from '../src/rollout/export-jsonl'

test('逐事件保留 UTF-8 行，manifest 也占用字节预算', async () => {
  const manifest = RolloutManifestSchema.parse(fixture.manifest)
  const events = streamFixture.read.response.result.events.map((event) =>
    HarnessLifecycleEventSchema.parse(event),
  )
  const expected =
    [manifest, ...events].map((value) => JSON.stringify(value)).join('\n') +
    '\n'
  const bytes = Buffer.byteLength(expected, 'utf8')
  for (const limit of [bytes - 1, bytes]) {
    const writer = createRolloutJsonl(limit)
    for (const event of events) expect(writer.append(event)).toBe(true)
    const result = writer.finish(manifest)
    if (limit < bytes) expect(result).toBeNull()
    else {
      expect(result?.size).toBe(bytes)
      expect(await result?.text()).toBe(expected)
    }
  }
  const tooSmall = createRolloutJsonl(1)
  const first = events[0]
  if (!first) throw new Error('缺少测试事件')
  expect(tooSmall.append(first)).toBe(false)
  expect(() => tooSmall.finish(manifest)).toThrow()
})
