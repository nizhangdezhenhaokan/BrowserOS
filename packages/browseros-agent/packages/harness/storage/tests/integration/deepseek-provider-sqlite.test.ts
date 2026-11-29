/** 同一个本地 SSE 对端验证真实网络边界、SQLite 提交与双装配。 */
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { requireSuccess, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  openDeepSeekLoop,
  readDeepSeekAttempts,
} from '../fixtures/deepseek-provider'

const fakeKey = 'test-provider-key'
const options = {
  modelId: 'deepseek-test',
  idleTimeoutMs: 2_000,
  resolveCredential: async () => ({ key: fakeKey, revision: '1' }),
}
const toolStart = {
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, id: 'call-7', function: { arguments: '{"val' } },
        ],
      },
    },
  ],
}
const toolEnd = {
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, function: { name: 'echo-count', arguments: 'ue":7}' } },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
}
const usage = {
  choices: [],
  usage: {
    prompt_tokens: 30,
    completion_tokens: 10,
    prompt_cache_hit_tokens: 5,
  },
}
const done = 'data: [DONE]\n\n'
const sseHeaders = {
  'content-type': 'text/event-stream',
  'x-request-id': 'provider-test-1',
}
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 模型请求先提交，工具参数分片及反馈通过真实 SSE 和 SQLite`, async () => {
    await withSqliteFile(async (path) => {
      const received: {
        body: unknown
        committed: ReturnType<typeof readDeepSeekAttempts>
        authorized: boolean
      }[] = []
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          received.push({
            committed: readDeepSeekAttempts(path),
            body: await request.json(),
            authorized:
              request.headers.get('authorization') === `Bearer ${fakeKey}`,
          })
          const index = received.length
          const text =
            index === 1
              ? frame(toolStart) + frame(toolEnd)
              : frame({ choices: [{ delta: { content: '计数' } }] }) +
                frame({
                  choices: [
                    { delta: { content: '完成' }, finish_reason: 'stop' },
                  ],
                })
          return new Response(text + frame(usage) + done, {
            headers: sseHeaders,
          })
        },
      })
      try {
        const f = await openDeepSeekLoop(path, composition, {
          ...options,
          baseURL: server.url.href,
        })
        try {
          const target = await f.start('请获取计数')
          expect((await f.terminal(target)).status).toBe('completed')
          expect(f.observed).toEqual([7])
          expect(received).toHaveLength(2)
          for (const [index, entry] of received.entries()) {
            expect(entry.authorized).toBe(true)
            expect(entry.committed).toHaveLength(index + 1)
            expect(entry.committed[index]?.settlement).toBeNull()
            expect(entry.committed[index]?.request.call.purpose).toEqual({
              type: 'step',
              step: index + 1,
            })
            expect(entry.committed[index]?.requestJson).not.toContain(fakeKey)
            expect(entry.body).toMatchObject({
              model: options.modelId,
              max_tokens: 128,
              stream: true,
            })
          }
          expect(received[1]?.body).toMatchObject({
            messages: [
              { role: 'user' },
              {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'call-7',
                    function: { name: 'echo-count', arguments: '{"value":7}' },
                  },
                ],
              },
              { role: 'tool', tool_call_id: 'call-7', content: 'count=7' },
            ],
          })
          const results = readDeepSeekAttempts(path).map(
            (row) => row.settlement?.result,
          )
          expect(results[0]).toMatchObject({
            status: 'completed',
            finishReason: 'tool-calls',
            providerRequestId: 'provider-test-1',
            usage: {
              inputTokens: 30,
              cacheReadInputTokens: 5,
              outputTokens: 10,
            },
          })
          expect(results[1]).toMatchObject({
            status: 'completed',
            response: { content: [{ type: 'text', text: '计数完成' }] },
          })
        } finally {
          await f.close()
        }
      } finally {
        await server.stop(true)
      }
    })
  })

  test(`${composition} 截断工具响应与派发前撤权均不执行工具`, async () => {
    for (const revoked of [false, true]) {
      await withSqliteFile(async (path) => {
        let requests = 0
        let checks = 0
        const server = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch() {
            requests++
            return new Response(frame(toolStart) + frame(toolEnd), {
              headers: sseHeaders,
            })
          },
        })
        try {
          const f = await openDeepSeekLoop(path, composition, {
            ...options,
            baseURL: server.url.href,
            resolveCredential: async () =>
              ++checks === 2 && revoked ? null : options.resolveCredential(),
          })
          try {
            expect((await f.terminal(await f.start('调用工具'))).status).toBe(
              'failed',
            )
            expect(f.observed).toEqual([])
            expect(requests).toBe(revoked ? 0 : 1)
            expect(
              readDeepSeekAttempts(path)[0]?.settlement?.result,
            ).toMatchObject({
              status: 'failed',
              error: {
                code: revoked ? 'deepseek-authority' : 'deepseek-truncated',
              },
            })
          } finally {
            await f.close()
          }
        } finally {
          await server.stop(true)
        }
      })
    }
  })

  test(`${composition} attempt 事务回滚时 Provider 零请求`, async () => {
    await withSqliteFile(async (path) => {
      let requests = 0
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          requests++
          return new Response(null, { status: 500 })
        },
      })
      try {
        const f = await openDeepSeekLoop(path, composition, {
          ...options,
          baseURL: server.url.href,
        })
        try {
          using db = new Database(path)
          db.exec(`CREATE TRIGGER reject_model_attempt BEFORE INSERT ON harness_model_attempts
            BEGIN SELECT RAISE(ABORT, 'attempt rollback'); END`)
          expect((await f.terminal(await f.start('测试回滚'))).status).toBe(
            'failed',
          )
          expect(requests).toBe(0)
          expect(f.observed).toEqual([])
          expect(readDeepSeekAttempts(path)).toEqual([])
        } finally {
          await f.close()
        }
      } finally {
        await server.stop(true)
      }
    })
  })

  test(`${composition} 取消等待原 SSE 请求退出，账本记录取消`, async () => {
    await withSqliteFile(async (path) => {
      const opened = Promise.withResolvers<void>()
      const closed = Promise.withResolvers<void>()
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
          request.signal.addEventListener('abort', () => closed.resolve(), {
            once: true,
          })
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    frame({ choices: [{ delta: { content: '前缀' } }] }),
                  ),
                )
                opened.resolve()
              },
              cancel() {
                closed.resolve()
              },
            }),
            { headers: sseHeaders },
          )
        },
      })
      try {
        const f = await openDeepSeekLoop(path, composition, {
          ...options,
          baseURL: server.url.href,
        })
        try {
          const target = await f.start('开始流式响应')
          await opened.promise
          requireSuccess(await f.boot.facade.interruptTurn(f.who, target))
          expect((await f.terminal(target)).status).toBe('cancelled')
          await closed.promise
          expect(readDeepSeekAttempts(path)[0]?.settlement).toMatchObject({
            status: 'cancelled',
            result: { status: 'cancelled' },
          })
          expect(f.observed).toEqual([])
        } finally {
          await f.close()
        }
      } finally {
        await server.stop(true)
      }
    })
  })
}
