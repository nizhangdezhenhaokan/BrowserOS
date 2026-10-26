import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { TIMEOUTS } from '@browseros/shared/constants/timeouts'
import { requestSkills, type SkillCatalog } from './skills-api'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  mock.restore()
})

describe('skills requests', () => {
  it('bounds a stalled request and reports a Chinese timeout', async () => {
    const timeout = new AbortController()
    const createTimeout = spyOn(AbortSignal, 'timeout').mockReturnValue(
      timeout.signal,
    )
    globalThis.fetch = mock(
      (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason),
            { once: true },
          )
        }),
    ) as unknown as typeof fetch

    const pending = requestSkills('http://127.0.0.1:9105')
    timeout.abort(new DOMException('timed out', 'TimeoutError'))
    await expect(pending).rejects.toThrow('技能服务请求超时')
    expect(createTimeout).toHaveBeenCalledWith(TIMEOUTS.LOCAL_SERVICE_REQUEST)
  })

  it('also bounds a response whose body stalls', async () => {
    const timeout = new AbortController()
    spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    globalThis.fetch = mock(async () => ({
      ok: true,
      json: async () => {
        timeout.abort(new DOMException('timed out', 'TimeoutError'))
        throw timeout.signal.reason
      },
    })) as unknown as typeof fetch
    await expect(requestSkills('http://127.0.0.1:9105')).rejects.toThrow(
      '技能服务请求超时',
    )
  })

  it('cancels an obsolete query without reporting a connection failure', async () => {
    const cancellation = new AbortController()
    globalThis.fetch = mock(
      (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason),
            { once: true },
          )
        }),
    ) as unknown as typeof fetch
    const pending = requestSkills(
      'http://127.0.0.1:9105',
      '',
      'GET',
      undefined,
      cancellation.signal,
    )
    const reason = new DOMException('query cancelled', 'AbortError')
    cancellation.abort(reason)
    await expect(pending).rejects.toBe(reason)
  })

  it('reports connection failures in Chinese', async () => {
    globalThis.fetch = mock(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(requestSkills('http://127.0.0.1:9105')).rejects.toThrow(
      '无法连接技能服务',
    )
  })

  it('preserves service errors and explains missing interfaces', async () => {
    globalThis.fetch = mock(async () =>
      Response.json({}, { status: 404 }),
    ) as unknown as typeof fetch
    await expect(requestSkills('http://127.0.0.1:9105')).rejects.toThrow(
      '未提供技能管理接口',
    )
    globalThis.fetch = mock(async () =>
      Response.json({ message: '技能内容格式错误' }, { status: 400 }),
    ) as unknown as typeof fetch
    await expect(
      requestSkills('http://127.0.0.1:9105', '/test', 'PUT', {
        content: 'invalid',
      }),
    ).rejects.toThrow('技能内容格式错误')
  })

  it('loads a catalog and sends skill changes as JSON', async () => {
    const catalog: SkillCatalog = {
      directory: 'D:/skills',
      skills: [],
      errors: [],
    }
    const fetchMock = mock(async () => Response.json(catalog))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    expect(await requestSkills<SkillCatalog>('http://127.0.0.1:9105')).toEqual(
      catalog,
    )
    await requestSkills('http://127.0.0.1:9105', '/example', 'PATCH', {
      enabled: true,
    })
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:9105/skills/example',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ enabled: true }),
        headers: { 'Content-Type': 'application/json' },
        signal: expect.any(AbortSignal),
      }),
    )
  })
})
