import { describe, expect, it } from 'bun:test'
import { readA2AResponse } from './a2a-response'

describe('A2A local server responses', () => {
  it('explains private network authorization separately from page access permissions', async () => {
    await expect(
      readA2AResponse(
        Response.json(
          {
            error: {
              code: 'A2A_PRIVATE_NETWORK_BLOCKED',
              message: 'A2A private destination is not on the server allowlist',
            },
          },
          { status: 403 },
        ),
      ),
    ).rejects.toThrow('BROWSEROS_A2A_PRIVATE_HOSTS')
  })
  it('explains missing local routes instead of parsing the plain-text 404 as JSON', async () => {
    await expect(
      readA2AResponse(new Response('404 Not Found', { status: 404 })),
    ).rejects.toThrow('当前 GensideAI 本地服务没有提供 A2A 接口')
  })
  it('preserves structured A2A failures including a missing expert', async () => {
    for (const status of [401, 403, 404, 502]) {
      await expect(
        readA2AResponse(
          Response.json(
            {
              error: {
                message: 'Expert is not registered',
                code: 'A2A_EXPERT_NOT_FOUND',
              },
            },
            { status },
          ),
        ),
      ).rejects.toThrow('Expert is not registered')
    }
  })
  it('handles HTML, malformed responses and permission failures without exposing response contents', async () => {
    await expect(
      readA2AResponse(
        new Response('<html>private upstream details</html>', { status: 502 }),
      ),
    ).rejects.toThrow('HTTP 502')
    await expect(
      readA2AResponse(new Response('Forbidden', { status: 403 })),
    ).rejects.toThrow('没有访问')
    for (const body of ['not json', 'null', '[]', '123']) {
      await expect(readA2AResponse(new Response(body))).rejects.toThrow(
        '无效响应',
      )
    }
  })
  it('returns valid registration and list responses', async () => {
    expect(await readA2AResponse(Response.json({ agents: [] }))).toEqual({
      agents: [],
    })
    expect(
      await readA2AResponse(
        Response.json({ agent: { id: 'expert' } }, { status: 201 }),
      ),
    ).toEqual({ agent: { id: 'expert' } })
  })
})
