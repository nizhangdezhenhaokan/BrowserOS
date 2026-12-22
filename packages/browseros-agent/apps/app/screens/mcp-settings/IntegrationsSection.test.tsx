import { beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExpertAgentRow } from './ExpertAgentRow'

const mutation = { isPending: false, mutateAsync: async () => ({}) }
const registry = {
  agents: [] as A2AExpert[],
  ready: true,
  loading: false,
  error: null as Error | null,
  refetch: async () => {},
  create: mutation,
  update: mutation,
  refresh: mutation,
  remove: mutation,
}
mock.module('@/modules/agents/a2a-agents.hooks', () => ({
  useA2AExperts: () => registry,
}))
let IntegrationsSection: typeof import('./IntegrationsSection').IntegrationsSection
beforeAll(async () => {
  IntegrationsSection = (await import('./IntegrationsSection'))
    .IntegrationsSection
})
beforeEach(() => {
  registry.agents = []
  registry.error = null
  registry.ready = true
  registry.loading = false
})
const render = () => renderToStaticMarkup(createElement(IntegrationsSection))
function expert(id: string, name: string, enabled = true): A2AExpert {
  return {
    id,
    type: 'a2a',
    name,
    enabled,
    remote: { baseUrl: 'https://expert.example.com' },
    credentialHeaders: ['Authorization'],
    card: {
      name,
      description: '专业分析能力',
      version: '1',
      streaming: true,
      skills: [
        { id: 'analyze', name: '分析', description: '提供专业分析', tags: [] },
      ],
    },
    protocol: { binding: 'JSONRPC', version: '1.0' },
    createdAt: 0,
    updatedAt: 0,
    discoveredAt: 0,
  }
}
describe('A2A expert settings', () => {
  it('keeps the published legacy service on Chromium with the ticket API and separates Native registration', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
    const getHarnessConnection = mock(() => {})
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: { browserOS: { getHarnessConnection } },
    })
    try {
      registry.agents = [expert('legacy', 'Legacy expert')]
      const waiting = renderToStaticMarkup(
        createElement(IntegrationsSection, { resolvingEndpoint: true }),
      )
      expect(waiting).toMatch(/<button[^>]*disabled[^>]*aria-haspopup="dialog"/)
      const native = render()
      expect(native).toContain('已授权的 A2A 专家')
      expect(native).not.toContain('Legacy expert')
      const legacy = renderToStaticMarkup(
        createElement(IntegrationsSection, { legacyReady: true }),
      )
      expect(legacy).toContain('Legacy expert')
      expect(legacy).not.toContain('已授权的 A2A 专家')
      expect(getHarnessConnection).not.toHaveBeenCalled()
    } finally {
      if (original) Object.defineProperty(globalThis, 'chrome', original)
      else Reflect.deleteProperty(globalThis, 'chrome')
    }
  })
  it('renders additions and disabled experts from the current registry', () => {
    const empty = render()
    expect(empty).not.toContain('税务专家')
    expect(empty).toContain('尚未注册专业智能体，点击右上角“注册”添加。')
    registry.agents = [
      expert('one', '税务专家'),
      expert('two', '气象专家', false),
    ]
    const html = render()
    expect(html).toContain('税务专家')
    expect(html).toContain('气象专家')
    expect(html).toContain('未连接')
    expect(html).toContain('已连接')
    expect(html).toContain('健康检测 税务专家')
    expect(html).toContain('断开 税务专家')
    expect(html).toContain('连接 气象专家')
    expect(html).toContain('https://expert.example.com')
    expect(html).toContain('A2A 1.0')
    expect(html).toContain('编辑 税务专家')
    expect(html).toContain('删除 气象专家')
    expect(html).not.toContain('尚未注册专业智能体')
  })
  it('leaves an unregistered list empty during loading, without a spinner or counters', () => {
    registry.loading = true
    registry.ready = false
    const html = render()
    expect(html).not.toContain('正在加载专业智能体')
    expect(html).not.toContain('尚未注册专业智能体')
    expect(html).not.toContain('animate-spin')
    expect(html).not.toContain('已注册')
    expect(html).not.toContain('已连接')
    expect(html).not.toContain('aria-label="专业智能体列表"')
  })
  it('keeps registered rows visible while a list request is pending', () => {
    registry.agents = [expert('one', '税务专家')]
    registry.loading = true
    const html = render()
    expect(html).toContain('税务专家')
    expect(html).not.toContain('正在加载专业智能体')
    expect(html).not.toContain('已注册')
  })
  it('shows registration and agent center actions instead of the retired placeholder', () => {
    const html = render()
    expect(html).toContain('>注册</button>')
    expect(html).toContain('>智能体中心</button>')
    expect(html).toContain('disabled="" title="智能体中心暂未开放"')
    expect(html).not.toContain('A2A 接入即将开放')
    expect(html).not.toContain('后续可在此配置专业智能体服务')
  })
  it('shows one failure message without changing the saved enabled state', () => {
    const html = renderToStaticMarkup(
      createElement(ExpertAgentRow, {
        expert: expert('one', '专家'),
        ready: true,
        feedback: {
          action: 'health',
          ok: false,
          healthy: false,
          checkedAt: 1,
          message: '认证失败，请检查认证信息。',
        },
        onConnect() {},
        onCheck() {},
        onEdit() {},
        onDelete() {},
      }),
    )
    expect(html).toContain('连接异常')
    expect(html.match(/role="alert"/g)).toHaveLength(1)
    expect(html).toContain('认证失败，请检查认证信息。')
    expect(html).not.toContain('检测失败 · 请检查服务地址和认证信息')
    expect(html).not.toContain('已连接')
  })
  it('keeps the previous failure in the same feedback area during a retry', () => {
    for (const action of ['connect', 'health'] as const) {
      const html = renderToStaticMarkup(
        createElement(ExpertAgentRow, {
          expert: expert('one', '专家', false),
          ready: true,
          action,
          feedback: {
            action: 'health',
            ok: false,
            healthy: false,
            checkedAt: 1,
            message: '无法连接专业智能体服务，请检查服务地址和认证信息。',
          },
          onConnect() {},
          onCheck() {},
          onEdit() {},
          onDelete() {},
        }),
      )
      expect(html.match(/role="alert"/g)).toHaveLength(1)
      expect(html).toContain('无法连接专业智能体服务')
      expect(html).toContain('aria-busy="true"')
      expect(html.match(/disabled=""/g)).toHaveLength(4)
    }
  })
  it('disables actions on the row during a health check', () => {
    const html = renderToStaticMarkup(
      createElement(ExpertAgentRow, {
        expert: expert('one', '专家'),
        ready: true,
        action: 'health',
        onConnect() {},
        onCheck() {},
        onEdit() {},
        onDelete() {},
      }),
    )
    expect(html).toContain('检测中…')
    expect(html.match(/disabled=""/g)).toHaveLength(4)
  })
  it('escapes external expert names and descriptions', () => {
    registry.agents = [expert('one', '<script>alert(1)</script>')]
    const html = render()
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
  it('hides the empty card when the registry is unavailable', () => {
    registry.error = new Error('Offline')
    const html = render()
    expect(html).not.toContain('aria-label="专业智能体列表"')
    expect(html).not.toContain('尚未注册专业智能体')
    expect(html).not.toContain('列表暂不可用')
    expect(html).not.toContain('重试')
    expect(html).not.toContain('role="alert"')
  })
})
