import { expect, test } from 'bun:test'
import type { ExpertTaskRoute } from '@browseros/harness-core-api/ports/expert-task'
import { exchangeExpertTask } from '../src/a2a-client/task'

const route: ExpertTaskRoute = {
  expertId: 'expert',
  expertRevision: '1',
  configRevision: '1',
  endpoint: 'https://expert.test/tasks',
  tenant: 'approved-tenant',
  authentication: 'none',
}
const access = {
  principal: { profileId: 'p', subjectId: 's' },
  authorization: { scopeId: 'scope', policyRevision: '1' },
}

function exchange(
  respond: (rpc: { id: string }, init: RequestInit) => Response,
  isCurrent = () => true,
) {
  let count = 0
  let entered = 0
  const result = exchangeExpertTask(
    {
      network: {
        authorize: async () => ({
          hostname: 'expert.test',
          address: '127.0.0.1',
          family: 4,
        }),
      },
      fetch: (async (url, init) => {
        count++
        expect(String(url)).toBe('https://127.0.0.1/tasks')
        expect(new Headers(init?.headers).get('host')).toBe('expert.test')
        expect(init?.redirect).toBe('error')
        return respond(JSON.parse(String(init?.body)), init ?? {})
      }) as typeof fetch,
      isAllowed: () => true,
    },
    {
      access,
      route,
      request: { action: 'send', messageId: 'message-1', text: 'text' },
      signal: new AbortController().signal,
      async revalidate() {
        return true
      },
      isCurrent,
      onDispatched() {
        entered++
      },
    },
  )
  return { result, counts: () => [count, entered] }
}

test('A2A 首次提交拒绝不匹配的 RPC ID 和歧义回执', async () => {
  for (const respond of [
    () => Response.json({ jsonrpc: '2.0', id: 'foreign-call', result: {} }),
    ({ id }: { id: string }) =>
      Response.json({
        jsonrpc: '2.0',
        id,
        result: {},
        error: { message: 'private' },
      }),
    ({ id }: { id: string }) =>
      Response.json({ jsonrpc: '2.0', id, result: { task: {}, message: {} } }),
  ]) {
    const { result, counts } = exchange(respond)
    await expect(result).rejects.toThrow()
    expect(counts()).toEqual([1, 1])
  }
})

test('A2A 单次回执超限时取消原 reader', async () => {
  let cancelled = 0
  const { result, counts } = exchange(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(128 * 1024 + 1))
          },
          cancel() {
            cancelled++
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  )
  await expect(result).rejects.toThrow()
  expect(counts()).toEqual([1, 1])
  expect(cancelled).toBe(1)
})

test('A2A 最终同步复核发现本轮路由变更时零派发', async () => {
  let checks = 0
  const { result, counts } = exchange(
    () => new Response(),
    () => ++checks < 3,
  )
  await expect(result).rejects.toThrow()
  expect(counts()).toEqual([0, 0])
})
