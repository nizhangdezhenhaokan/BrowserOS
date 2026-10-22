import { beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import { createElement, type FC } from 'react'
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
let IntegrationsSection: FC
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
  it('renders additions and disabled experts from the current registry', () => {
    expect(render()).not.toContain('税务专家')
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
    expect(html).toMatch(
      /<section aria-label="专业智能体列表" class="[^"]*"><\/section>/,
    )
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
  it('reports health failures separately from the saved enabled state', () => {
    const html = renderToStaticMarkup(
      createElement(ExpertAgentRow, {
        expert: expert('one', '专家'),
        ready: true,
        health: { ok: false, checkedAt: 1 },
        error: '认证失败',
        onConnect() {},
        onCheck() {},
        onEdit() {},
        onDelete() {},
      }),
    )
    expect(html).toContain('连接异常')
    expect(html).toContain('检测失败')
    expect(html).toContain('认证失败')
    expect(html).not.toContain('已连接')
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
  it('keeps the initial frame blank when the registry is unavailable', () => {
    registry.error = new Error('Offline')
    const html = render()
    expect(html).toMatch(
      /<section aria-label="专业智能体列表" class="[^"]*"><\/section>/,
    )
    expect(html).not.toContain('列表暂不可用')
    expect(html).not.toContain('重试')
    expect(html).not.toContain('role="alert"')
  })
})
