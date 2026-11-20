import { beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createElement, type FC, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import type { UseAgentServerUrlResult } from '@/modules/browseros/agent-server-url.hooks'
import type { SkillCatalog } from '@/modules/skills/skills.api'

let server: UseAgentServerUrlResult = {
  baseUrl: 'http://127.0.0.1:9105',
  isLoading: false,
  error: null,
}
const catalog = {
  data: undefined as SkillCatalog | undefined,
  error: null as Error | null,
  isError: false,
  isFetching: false,
  refetch: async () => {},
}
let queryOptions: {
  enabled: boolean
  retry: boolean
  refetchInterval: (query: { state: { status: string } }) => number | false
}
mock.module('@/modules/browseros/agent-server-url.hooks', () => ({
  useAgentServerUrl: () => server,
}))
mock.module('@tanstack/react-query', () => ({
  useQuery: (options: typeof queryOptions) => {
    queryOptions = options
    return catalog
  },
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
  useMutation: () => ({ isPending: false, mutate: () => {} }),
}))
const container = ({ children }: { children?: ReactNode }) =>
  createElement('div', null, children)
mock.module('@/components/ui/collapsible', () => ({
  Collapsible: container,
  CollapsibleTrigger: container,
  CollapsibleContent: container,
}))
let SkillsSection: FC
beforeAll(async () => {
  SkillsSection = (await import('./SkillsSection')).SkillsSection
})
beforeEach(() => {
  server = { baseUrl: 'http://127.0.0.1:9105', isLoading: false, error: null }
  catalog.data = undefined
  catalog.error = null
  catalog.isError = false
  catalog.isFetching = false
})
const render = () =>
  renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(SkillsSection)),
  )

describe('skills loading feedback', () => {
  it('distinguishes server discovery from a skill scan', () => {
    server = { isLoading: true, error: null }
    const html = render()
    expect(html).toContain('正在连接智能体服务')
    expect(html).not.toContain('正在扫描技能')
    expect(html).not.toContain('animate-spin')
    expect(queryOptions.enabled).toBe(false)
  })

  it('shows a connection error when server discovery fails', () => {
    server = { isLoading: false, error: new Error('Failed to discover server') }
    const html = render()
    expect(html).toContain('无法连接智能体服务')
    expect(html).toContain('role="alert"')
    expect(html).not.toContain('正在扫描技能')
    expect(html).not.toContain('Failed to discover server')
  })

  it('only scans while a catalog request is active', () => {
    catalog.isFetching = true
    const html = render()
    expect(html).toContain('正在扫描技能')
    expect(html).toContain('读取中')
    expect(html).not.toContain('等待服务连接')
    expect(queryOptions.retry).toBe(false)
  })

  it('stops polling after failure and leaves refresh available', () => {
    catalog.isError = true
    catalog.error = new Error('技能服务请求超时，请点击刷新重试。')
    const html = render()
    expect(html).toContain('技能服务请求超时')
    expect(html).toContain('暂不可用')
    expect(html).not.toContain('正在扫描技能')
    expect(html).not.toContain('animate-spin')
    const refresh = html.match(/<button[^>]*aria-label="刷新技能"[^>]*>/)?.[0]
    expect(refresh).toBeDefined()
    expect(refresh).not.toContain(' disabled=')
    expect(queryOptions.refetchInterval({ state: { status: 'error' } })).toBe(
      false,
    )
    expect(queryOptions.refetchInterval({ state: { status: 'success' } })).toBe(
      10_000,
    )
  })

  it('preserves the catalog during background refresh', () => {
    catalog.data = {
      directory: 'D:/skills',
      skills: [
        {
          id: 'one',
          name: '内容提取',
          description: '提取网页内容',
          path: 'D:/skills/one',
          enabled: true,
        },
      ],
      errors: [],
    }
    catalog.isFetching = true
    const html = render()
    expect(html).toContain('内容提取')
    expect(html).toContain('D:/skills')
    expect(html).not.toContain('正在扫描技能')
    expect(html).not.toContain('等待服务连接')
  })
})
