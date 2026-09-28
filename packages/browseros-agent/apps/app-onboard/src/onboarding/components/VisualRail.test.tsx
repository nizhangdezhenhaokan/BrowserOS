import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { VisualRail } from './VisualRail'

describe('VisualRail', () => {
  it('renders the brand from the chromium-allowlisted icon path', () => {
    const html = renderToStaticMarkup(<VisualRail />)

    // A literal /icon/128.png keeps the chromium build allowlist happy; an
    // import would emit a new hashed asset and fail verify-chromium-build.ts.
    expect(html).toContain('src="/icon/128.png"')
    expect(html).toContain('GensideAI')
    expect(html).toContain('智能体浏览器')
    expect(html).toContain('自动完成各种网页任务')
    expect(html).toContain('轻松迁移浏览器数据')
    expect(html).toContain('本地优先，隐私安全。')
  })
})
