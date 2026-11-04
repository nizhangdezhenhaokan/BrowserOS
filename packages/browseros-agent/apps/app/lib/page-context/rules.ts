export interface PageReadiness {
  rootSelector?: string
  readySelector?: string
  loadingSelector?: string
  minTextLength: number
  minElements: number
  settleMs: number
  stableSamples: number
  intervalMs: number
  maxAttempts: number
}

export interface PrerequisitePageRule {
  id: string
  origin: string
  pathname: string
  hashPath: string
  readiness: PageReadiness
}

const readiness: PageReadiness = {
  rootSelector: '#app, #root',
  loadingSelector: '[aria-busy="true"], .el-loading-mask, .ant-spin-spinning',
  minTextLength: 20,
  minElements: 5,
  settleMs: 1_500,
  stableSamples: 3,
  intervalMs: 500,
  maxAttempts: 24,
}

/** Keep dynamic query parameters (including _d) out of these rules. */
export const prerequisitePageRules: readonly PrerequisitePageRule[] = [
  {
    id: 'icise-center-enter',
    origin: 'http://icise.sgcc.com.cn',
    pathname: '/fmp-grm/fmp-fts-bizcomponent/dap/mapp/homepageweb/index.html',
    hashPath: '/centerEnter',
    readiness,
  },
  {
    id: 'icise-workbench-dynamic',
    origin: 'http://icise.sgcc.com.cn',
    pathname:
      '/fmp-grm/fmp-fts-bizcomponent/dap/mapp/dccweb/bizcomponent/index.html',
    hashPath: '/workbench/dynamic',
    readiness,
  },
]

export function matchPrerequisitePage(
  url: string,
): PrerequisitePageRule | undefined {
  try {
    const parsed = new URL(url)
    const hashPath = parsed.hash.slice(1).split('?')[0]
    return prerequisitePageRules.find(
      (rule) =>
        parsed.origin === rule.origin &&
        parsed.pathname === rule.pathname &&
        hashPath === rule.hashPath,
    )
  } catch {
    return undefined
  }
}
