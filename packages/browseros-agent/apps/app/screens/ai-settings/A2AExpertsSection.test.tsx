import { beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { A2AExpert } from '@browseros/shared/schemas/a2a-agent'
import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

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
let A2AExpertsSection: FC
beforeAll(async () => {
  A2AExpertsSection = (await import('./A2AExpertsSection')).A2AExpertsSection
})
beforeEach(() => {
  registry.agents = []
  registry.error = null
})
const render = () => renderToStaticMarkup(createElement(A2AExpertsSection))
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
    expect(render()).toContain('尚未注册专家')
    registry.agents = [
      expert('one', '税务专家'),
      expert('two', '气象专家', false),
    ]
    const html = render()
    expect(html).toContain('税务专家')
    expect(html).toContain('气象专家')
    expect(html).toContain('已停用')
    expect(html).toContain('A2A 1.0')
    expect(html).toContain('编辑 税务专家')
    expect(html).toContain('删除 气象专家')
  })
  it('escapes external expert names and descriptions', () => {
    registry.agents = [expert('one', '<script>alert(1)</script>')]
    const html = render()
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
  it('offers retry when the registry is unavailable', () => {
    registry.error = new Error('Offline')
    expect(render()).toContain('无法加载专家列表')
    expect(render()).toContain('重试')
  })
})
