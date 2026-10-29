import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { abortable } from '@browseros/browser-mcp/tools/framework'
import { withFinanceRagDownloadUrl } from '@browseros/shared/finance-rag/source-links'
import { createScanner, SyntaxKind } from 'jsonc-parser'
import { z } from 'zod/v4'

const DEFAULT_BASE_URL = 'http://10.208.211.248:28000'
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_REQUEST_BYTES = 1024 * 1024

// Bun 1.4.2 does not support fetch's newer proxy:false option; proxy:'' still
// reads process proxies. A private Node HTTP request avoids that global state,
// and agent:false also avoids reusing a connection or replaying a stale one.
function directFetch(url: URL, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(
      url,
      {
        method: init.method,
        headers: Object.fromEntries(new Headers(init.headers)),
        agent: false,
        signal: init.signal ?? undefined,
        ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
      },
      (incoming) => {
        try {
          const status = incoming.statusCode ?? 500
          if (status < 200 || status > 599) invalidResponse()
          if (status !== 200) {
            // Do not consume error bodies; 204/304 also forbid a Response body.
            incoming.destroy()
            resolve(new Response(null, { status }))
            return
          }
          const headers = new Headers()
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item)
            } else if (value !== undefined) headers.set(name, value)
          }
          // Node and DOM declarations differ for the same WHATWG stream API.
          const body = Readable.toWeb(
            incoming,
          ) as unknown as ReadableStream<Uint8Array>
          resolve(new Response(body, { status, headers }))
        } catch (error) {
          incoming.destroy()
          reject(error)
        }
      },
    )
    request.once('error', reject)
    request.end(init.body)
  })
}

export const querySchema = z.string().trim().min(1).max(100_000)
export const rowIdSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (id) => !['.', '..'].includes(id) && !/[\s/\\?#\p{Cc}]/u.test(id),
    'Use the exact row_id returned by finance_rag_ask',
  )

const queryResponse = z.object({
  status: z.enum(['answered', 'clarify', 'no_match']),
  answer: z.string().nullish(),
  session_id: z.string().nullish(),
  retrieved: z.array(z.record(z.string(), z.unknown())).nullish(),
})
const sourceResponse = z
  .object({
    id: z.string(),
    metadata: z.record(z.string(), z.unknown()),
    answer: z.string().nullish(),
    remark: z.string().nullish(),
  })
  .passthrough()

export class FinanceRagError extends Error {
  constructor(
    readonly status: string,
    message: string,
    readonly httpStatus?: number,
    readonly serviceCode?: number,
  ) {
    super(message)
    this.name = 'FinanceRagError'
  }
}

function invalidResponse(): never {
  throw new FinanceRagError(
    'invalid_response',
    '财务 RAG 返回的内容不符合问答接口约定，未将其作为有效答案。',
  )
}

/** Quote integer file_id tokens before JSON.parse can round int64 values. */
function parseResponse(text: string): Record<string, unknown> {
  const scanner = createScanner(text, true)
  const parts: string[] = []
  let copied = 0
  let keyCandidate = false
  let idValue = false
  for (
    let token = scanner.scan();
    token !== SyntaxKind.EOF;
    token = scanner.scan()
  ) {
    if (idValue && token === SyntaxKind.NumericLiteral) {
      const start = scanner.getTokenOffset()
      const end = start + scanner.getTokenLength()
      const literal = text.slice(start, end)
      if (!/^-?\d+$/.test(literal)) invalidResponse()
      parts.push(text.slice(copied, start), JSON.stringify(literal))
      copied = end
    }
    idValue = keyCandidate && token === SyntaxKind.ColonToken
    keyCandidate =
      token === SyntaxKind.StringLiteral &&
      scanner.getTokenValue() === 'file_id'
  }
  parts.push(text.slice(copied))
  let result: unknown
  try {
    result = JSON.parse(parts.join(''), (_key, value: unknown) => {
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value)))
      ) {
        invalidResponse()
      }
      return value
    })
  } catch {
    invalidResponse()
  }
  if (!result || typeof result !== 'object' || Array.isArray(result))
    invalidResponse()
  const payload = result as Record<string, unknown>
  if ('code' in payload) {
    if (typeof payload.code !== 'number' || !Number.isInteger(payload.code))
      invalidResponse()
    if (payload.code !== 0) {
      throw new FinanceRagError(
        'service_error',
        '财务 RAG 返回业务错误，未自动重试。',
        undefined,
        payload.code,
      )
    }
  }
  if ('success' in payload && payload.success !== true) {
    if (payload.success !== false) invalidResponse()
    throw new FinanceRagError(
      'service_error',
      '财务 RAG 返回失败状态，未自动重试。',
    )
  }
  return payload
}

async function readResponse(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) invalidResponse()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await abortable(reader.read(), signal)
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        throw new FinanceRagError(
          'response_too_large',
          '财务 RAG 响应超过 2 MiB，未将其作为完整答案。',
        )
      }
      chunks.push(chunk.value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      invalidResponse()
    }
    return parseResponse(text)
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function serviceOrigin(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new FinanceRagError(
      'invalid_configuration',
      '财务 RAG 服务地址配置无效。',
    )
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.port === '0' ||
    /[\s\\\p{Cc}]/u.test(value)
  ) {
    throw new FinanceRagError(
      'invalid_configuration',
      '财务 RAG 地址须为不含凭据、路径或查询参数的 HTTP(S) 根地址。',
    )
  }
  return url
}

export interface FinanceRagClientOptions {
  baseUrl?: string
  fetch?: typeof fetch
  queryTimeoutMs?: number
  sourceTimeoutMs?: number
}

/** Network and configuration are lazy: RAG failure never blocks chat creation. */
export class FinanceRagClient {
  constructor(private readonly options: FinanceRagClientOptions = {}) {}

  async ask(query: string, signal?: AbortSignal, sessionId?: string) {
    const parsed = querySchema.safeParse(query)
    if (!parsed.success)
      throw new FinanceRagError(
        'invalid_input',
        '请提供非空且不超过 100000 字符的问题。',
      )
    const payload = {
      query: parsed.data,
      return_debug: false,
      ...(sessionId ? { session_id: sessionId } : {}),
    }
    const data = queryResponse.safeParse(
      await this.request(
        '/api/query',
        this.options.queryTimeoutMs ?? 120_000,
        signal,
        payload,
      ),
    )
    if (!data.success) invalidResponse()
    if (data.data.status === 'answered' && !data.data.answer?.trim())
      invalidResponse()
    if (data.data.session_id != null && data.data.session_id !== sessionId)
      invalidResponse()
    return {
      success: true as const,
      status: data.data.status,
      answer: data.data.answer ?? '',
      session_id: data.data.session_id ?? null,
      retrieved: (data.data.retrieved ?? []).map(withFinanceRagDownloadUrl),
    }
  }

  async getSource(rowId: string, signal?: AbortSignal) {
    if (!rowIdSchema.safeParse(rowId).success)
      throw new FinanceRagError(
        'invalid_input',
        '请使用问答结果返回的单个 row_id。',
      )
    const data = sourceResponse.safeParse(
      await this.request(
        `/api/slice/${encodeURIComponent(rowId)}`,
        this.options.sourceTimeoutMs ?? 20_000,
        signal,
      ),
    )
    if (!data.success || data.data.id !== rowId) invalidResponse()
    if (
      ![data.data.metadata.raw_content, data.data.answer].some(
        (value) => typeof value === 'string' && value.trim(),
      )
    )
      invalidResponse()
    return {
      success: true as const,
      status: 'source_found' as const,
      source: data.data,
    }
  }

  private async request(
    path: string,
    timeoutMs: number,
    signal?: AbortSignal,
    payload?: unknown,
  ) {
    signal?.throwIfAborted()
    const origin = serviceOrigin(
      this.options.baseUrl ??
        process.env.CAIWU_RAG_BASE_URL ??
        DEFAULT_BASE_URL,
    )
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
      throw new FinanceRagError(
        'invalid_configuration',
        '财务 RAG 请求期限配置无效。',
      )
    }
    const body = payload === undefined ? undefined : JSON.stringify(payload)
    if (body && Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES)
      throw new FinanceRagError('invalid_input', '问题请求不能超过 1 MiB。')
    const deadline = new AbortController()
    const timer = setTimeout(
      () =>
        deadline.abort(
          new DOMException('Finance RAG deadline', 'TimeoutError'),
        ),
      timeoutMs,
    )
    const requestSignal = signal
      ? AbortSignal.any([signal, deadline.signal])
      : deadline.signal
    try {
      const response = await abortable(
        (this.options.fetch ?? directFetch)(new URL(path, origin), {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Accept-Encoding': 'identity',
          },
          body,
          redirect: 'manual',
          signal: requestSignal,
        }),
        requestSignal,
      )
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {})
        if (response.status >= 300 && response.status < 400) {
          throw new FinanceRagError(
            'redirect_blocked',
            '财务 RAG 返回重定向，已停止请求。',
            response.status,
          )
        }
        if (response.status === 404 && path.startsWith('/api/slice/')) {
          throw new FinanceRagError(
            'source_not_found',
            '引用原文未查到，服务端备份可能已清理。',
            404,
          )
        }
        throw new FinanceRagError(
          'http_error',
          '财务 RAG 接口返回 HTTP 错误，未自动重试。',
          response.status,
        )
      }
      return await readResponse(response, requestSignal)
    } catch (error) {
      signal?.throwIfAborted()
      if (deadline.signal.aborted)
        throw new FinanceRagError(
          'request_timeout',
          '财务 RAG 查询超时，未自动重试。',
        )
      if (error instanceof FinanceRagError) throw error
      throw new FinanceRagError(
        'service_unreachable',
        '无法连接财务 RAG 或连接已中断，请检查内网服务；未自动重试。',
      )
    } finally {
      clearTimeout(timer)
      deadline.abort()
    }
  }
}
