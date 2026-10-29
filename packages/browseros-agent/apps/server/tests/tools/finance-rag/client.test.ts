import { afterEach, describe, expect, it, mock } from 'bun:test'
import { createServer } from 'node:http'
import {
  FinanceRagClient,
  FinanceRagError,
} from '../../../src/tools/finance-rag/client'

const ROW = '2103048839692328962_excel_13'
const FILE_ID = '2103048839692328962'
const ANSWER = `{"status":"answered","answer":"模拟答案，仅用于测试。","session_id":null,"retrieved":[{"row_id":"${ROW}","file_id":${FILE_ID},"file_name":"模拟差旅费.xlsx","chapter":"模拟章节","clause":"模拟条款","sheet_name":"问题答疑","row_number":13,"answer":"模拟原文","score":0.95}]}`

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function fixture() {
  const calls: Array<{
    method: string
    path: string
    body: Record<string, unknown> | null
    headers: Headers
  }> = []
  let respond = (_request: Request) => new Response(ANSWER)
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      calls.push({
        method: request.method,
        path: new URL(request.url).pathname,
        body: request.method === 'POST' ? await request.json() : null,
        headers: request.headers,
      })
      return respond(request)
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    calls,
    baseUrl: server.url.origin,
    client: new FinanceRagClient({ baseUrl: server.url.origin }),
    respond(handler: (request: Request) => Response) {
      respond = handler
    },
  }
}

async function failure(operation: Promise<unknown>, status: string) {
  try {
    await operation
    throw new Error('Expected failure')
  } catch (error) {
    expect(error).toBeInstanceOf(FinanceRagError)
    expect((error as FinanceRagError).status).toBe(status)
    return error as FinanceRagError
  }
}

describe('FinanceRagClient', () => {
  it('adds each source download link without fetching a file or enabling authentication', async () => {
    const { client, calls, respond } = fixture()
    respond(() =>
      Response.json({
        status: 'answered',
        answer: '模拟答案',
        retrieved: [
          {
            file_name: '制度一.pdf',
            download_url_suffix: '?fileKey=docs/a.pdf',
          },
          {
            file_name: '制度二.xlsx',
            download_url_suffix: '?fileKey=docs/b%20c.xlsx',
          },
          {
            file_name: '旧制度.docx',
            download_url_suffix: '',
            download_url: 'https://untrusted.test/file',
          },
        ],
      }),
    )
    const result = await client.ask('模拟问题')
    expect(result.retrieved.map((source) => source.download_url)).toEqual([
      'http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/a.pdf',
      'http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/b%20c.xlsx',
      undefined,
    ])
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].headers.get('authorization')).toBeNull()
  })

  it('submits once with the exact question and preserves citation IDs before rounding', async () => {
    const { client, calls } = fixture()
    const result = await client.ask(' 中文 & 引号 "测试" ')
    expect(result.status).toBe('answered')
    expect(result.retrieved[0]).toMatchObject({
      file_id: FILE_ID,
      row_id: ROW,
      clause: '模拟条款',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].path).toBe('/api/query')
    expect(calls[0].body).toEqual({
      query: '中文 & 引号 "测试"',
      return_debug: false,
    })
    expect(calls[0].headers.get('x-admin-key')).toBeNull()
    expect(calls[0].headers.get('authorization')).toBeNull()
    expect(result.session_id).toBeNull()
  })

  it('accepts clarify and no_match without claiming an answer or inventing citations', async () => {
    const { client, respond } = fixture()
    for (const status of ['clarify', 'no_match']) {
      respond(() =>
        Response.json({ status, answer: '模拟澄清问题', retrieved: null }),
      )
      expect(await client.ask('模拟问题')).toMatchObject({
        success: true,
        status,
        retrieved: [],
      })
    }
    respond(() =>
      Response.json({ status: 'answered', answer: '没有引用的模拟回答' }),
    )
    expect((await client.ask('模拟问题')).retrieved).toEqual([])
  })

  it('validates the optional success envelope and does not depend on absent code', async () => {
    const { client, respond } = fixture()
    respond(() =>
      Response.json({
        ...JSON.parse(ANSWER),
        code: 0,
        success: true,
        retrieved: [],
      }),
    )
    expect((await client.ask('模拟问题')).success).toBe(true)
    respond(() =>
      Response.json({ code: 1001, message: 'PRIVATE-UPSTREAM-DETAIL' }),
    )
    const result = await failure(client.ask('模拟问题'), 'service_error')
    expect(result.serviceCode).toBe(1001)
    expect(result.message).not.toContain('PRIVATE-UPSTREAM-DETAIL')
    respond(() => Response.json({ code: 0, success: false }))
    await failure(client.ask('模拟问题'), 'service_error')
  })

  it('handles escaped file_id keys, nested metadata, strings and adjacent big integers exactly', async () => {
    const { client, respond } = fixture()
    respond(
      () =>
        new Response(
          `{"id":"${ROW}","metadata":{"file\\u005fid":${FILE_ID},"raw_content":"模拟原表整行"},"answer":"模拟答案","remark":"模拟材料要求","versions":[{"file_id":2103048839692328963},{"file_id":"2103048839692328964"}]}`,
        ),
    )
    const result = await client.getSource(ROW)
    expect(result.source.metadata.file_id).toBe(FILE_ID)
    expect(result.source.metadata.raw_content).toBe('模拟原表整行')
    expect(result.source.remark).toBe('模拟材料要求')
    expect(result.source.versions).toEqual([
      { file_id: '2103048839692328963' },
      { file_id: '2103048839692328964' },
    ])
  })

  it('rejects malformed, non-finite, unsafe and unexpected query responses', async () => {
    const { client, respond } = fixture()
    for (const body of [
      '<html>login</html>',
      '[]',
      'null',
      '{"score":NaN}',
      '{"score":1e999}',
      '{"code":false}',
      '{"success":"true"}',
      '{"status":"future-state","answer":"模拟"}',
      '{"status":"answered","answer":""}',
      '{"status":"answered","answer":"模拟","retrieved":[1]}',
      '{"status":"answered","answer":"模拟","retrieved":[{"file_id":1.5}]}',
      '{"other_id":2103048839692328962}',
      '{/* comment */"status":"answered","answer":"模拟"}',
    ]) {
      respond(() => new Response(body))
      await failure(client.ask('模拟问题'), 'invalid_response')
    }
    respond(() => new Response(new Uint8Array([255])))
    await failure(client.ask('模拟问题'), 'invalid_response')
  })

  it('does not silently switch a requested session', async () => {
    const { client, respond, calls } = fixture()
    respond(() =>
      Response.json({
        status: 'answered',
        answer: '模拟',
        session_id: 'conversation-A',
      }),
    )
    expect(
      (await client.ask('模拟问题', undefined, 'conversation-A')).session_id,
    ).toBe('conversation-A')
    expect(calls[0].body?.session_id).toBe('conversation-A')
    await failure(
      client.ask('模拟问题', undefined, 'conversation-B'),
      'invalid_response',
    )
  })

  it('distinguishes a missing slice and validates source identity and content', async () => {
    const { client, respond } = fixture()
    respond(() => new Response('', { status: 404 }))
    expect(
      (await failure(client.getSource(ROW), 'source_not_found')).httpStatus,
    ).toBe(404)
    for (const body of [
      { id: 'different', metadata: {}, answer: '模拟' },
      { id: ROW, metadata: {} },
    ]) {
      respond(() => Response.json(body))
      await failure(client.getSource(ROW), 'invalid_response')
    }
  })

  it('blocks redirects and never sends a second request to the location', async () => {
    const { client, respond, calls, baseUrl } = fixture()
    respond(
      () =>
        new Response('', {
          status: 302,
          headers: { Location: `${baseUrl}/api/kb/delete` },
        }),
    )
    await failure(client.ask('模拟问题'), 'redirect_blocked')
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toBe('/api/query')
  })

  it('does not echo upstream HTTP error bodies or credentials', async () => {
    const { client, respond, calls } = fixture()
    respond(() => new Response('PRIVATE-UPSTREAM-DETAIL', { status: 500 }))
    const error = await failure(client.ask('模拟问题'), 'http_error')
    expect(error.httpStatus).toBe(500)
    expect(error.message).not.toContain('PRIVATE-UPSTREAM-DETAIL')
    expect(calls).toHaveLength(1)
  })

  it('handles bodyless HTTP statuses without throwing from a response callback', async () => {
    const { client, respond } = fixture()
    respond(() => new Response(null, { status: 204 }))
    expect(
      (await failure(client.ask('模拟问题'), 'http_error')).httpStatus,
    ).toBe(204)
    respond(() => new Response(null, { status: 304 }))
    expect(
      (await failure(client.ask('模拟问题'), 'redirect_blocked')).httpStatus,
    ).toBe(304)
  })

  it('does not replay a POST after the actual host socket is disconnected', async () => {
    let calls = 0
    const server = createServer((request) => {
      calls++
      request.socket.destroy()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => server.close())
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('Missing test port')
    const client = new FinanceRagClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      queryTimeoutMs: 1000,
    })
    await failure(
      client.ask('模拟问题', undefined, 'fixture-session'),
      'service_unreachable',
    )
    expect(calls).toBe(1)
  })

  it('bounds the decoded response and never returns a partial answer', async () => {
    const { client, respond, calls } = fixture()
    respond(() => new Response('x'.repeat(2 * 1024 * 1024 + 1)))
    await failure(client.ask('模拟问题'), 'response_too_large')
    expect(calls).toHaveLength(1)
  })

  it('uses one total deadline even when response headers arrive but the body stalls', async () => {
    let cancelled = false
    const fetchImpl = mock(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"status":'))
            },
            cancel() {
              cancelled = true
            },
          }),
        ),
    )
    const client = new FinanceRagClient({
      fetch: fetchImpl as unknown as typeof fetch,
      queryTimeoutMs: 30,
    })
    await failure(client.ask('模拟问题'), 'request_timeout')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(cancelled).toBe(true)
  })

  it('closes real HTTP connections when headers or body stall past the total deadline', async () => {
    for (const phase of ['headers', 'body']) {
      let calls = 0
      let closed!: () => void
      const disconnected = new Promise<void>((resolve) => {
        closed = resolve
      })
      const server = createServer((_request, response) => {
        calls++
        response.once('close', closed)
        if (phase === 'body') {
          response.writeHead(200, { 'Content-Type': 'application/json' })
          response.write('{"status":')
        }
      })
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      )
      cleanups.push(() => {
        server.closeAllConnections()
        server.close()
      })
      const address = server.address()
      if (!address || typeof address === 'string')
        throw new Error('Missing test port')
      const client = new FinanceRagClient({
        baseUrl: `http://127.0.0.1:${address.port}`,
        queryTimeoutMs: 100,
      })
      await failure(client.ask('模拟问题'), 'request_timeout')
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          disconnected,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Leaked ${phase} connection`)),
              1000,
            )
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      expect(calls).toBe(1)
    }
  })

  it('times out a transport that never returns headers and does not retry', async () => {
    const fetchImpl = mock(() => new Promise<Response>(() => {}))
    const client = new FinanceRagClient({
      fetch: fetchImpl as unknown as typeof fetch,
      queryTimeoutMs: 30,
    })
    await failure(client.ask('模拟问题'), 'request_timeout')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('propagates cancellation before launch and while waiting for the response', async () => {
    const fetchImpl = mock(() => new Promise<Response>(() => {}))
    const client = new FinanceRagClient({
      fetch: fetchImpl as unknown as typeof fetch,
    })
    const controller = new AbortController()
    controller.abort(new Error('Cancelled by user'))
    await expect(client.ask('模拟问题', controller.signal)).rejects.toThrow(
      'Cancelled by user',
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    const active = new AbortController()
    const operation = client.ask('模拟问题', active.signal)
    active.abort(new Error('Cancelled active request'))
    await expect(operation).rejects.toThrow('Cancelled active request')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('only builds the fixed API path and headers', async () => {
    let seen: RequestInit | undefined
    const fetchImpl = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe('http://10.208.211.248:28000/api/query')
        seen = init
        return new Response(ANSWER)
      },
    )
    await new FinanceRagClient({
      baseUrl: 'http://10.208.211.248:28000',
      fetch: fetchImpl as typeof fetch,
    }).ask('模拟问题')
    expect(seen).toMatchObject({
      redirect: 'manual',
      method: 'POST',
    })
    expect(new Headers(seen?.headers).has('Authorization')).toBe(false)
  })

  it('reaches the actual host service while process proxies point to an unavailable port', async () => {
    const { calls, baseUrl } = fixture()
    // Runtime proxy caches must not contaminate other tools/tests. Start a
    // separate process with a hostile proxy environment from the outset.
    const moduleUrl = new URL(
      '../../../src/tools/finance-rag/client.ts',
      import.meta.url,
    ).href
    const code = `const {FinanceRagClient} = await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify(await new FinanceRagClient({baseUrl:process.argv[1]}).ask('模拟问题')));`
    const child = Bun.spawn([process.execPath, '--eval', code, baseUrl], {
      env: {
        ...process.env,
        HTTP_PROXY: 'http://127.0.0.1:1',
        http_proxy: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        ALL_PROXY: 'http://127.0.0.1:1',
        NO_PROXY: '',
        no_proxy: '',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const output = await new Response(child.stdout).text()
    const error = await new Response(child.stderr).text()
    expect(await child.exited).toBe(0)
    expect(error).toBe('')
    expect(JSON.parse(output).status).toBe('answered')
    expect(calls).toHaveLength(1)
  })

  it('validates invalid configuration lazily and sends no requests', async () => {
    const fetchImpl = mock(async () => new Response(ANSWER))
    for (const baseUrl of [
      'file:///a',
      'http://user:password@example.test',
      'http://host/api/query',
      'http://host/?x=1',
      'http://host/#x',
      'http://host\n',
      'http://host:0',
    ]) {
      const client = new FinanceRagClient({
        baseUrl,
        fetch: fetchImpl as unknown as typeof fetch,
      })
      await failure(client.ask('模拟问题'), 'invalid_configuration')
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects invalid questions and traversal before contacting a service', async () => {
    const { client, calls } = fixture()
    await failure(client.ask('  '), 'invalid_input')
    for (const row of ['..', '../health', 'a/b', 'a\\b', 'a?x=1', 'a\r\nb']) {
      await failure(client.getSource(row), 'invalid_input')
    }
    expect(calls).toHaveLength(0)
  })
})
