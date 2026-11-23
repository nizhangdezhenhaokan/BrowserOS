import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { importPhaseFor, Onboarding } from './Onboarding'

describe('Onboarding', () => {
  it('shows two steps and offers to import data on the welcome page', () => {
    const html = renderToStaticMarkup(<Onboarding />)

    expect(html).toContain('aria-valuemax="2"')
    expect(html).toContain('>导入浏览器数据<')
  })
})

describe('importPhaseFor', () => {
  it('maps the Chromium importer status to a screen phase', () => {
    expect(importPhaseFor('importing')).toBe('importing')
    expect(importPhaseFor('failed')).toBe('failed')
    expect(importPhaseFor('succeeded')).toBe('imported')
  })

  it('treats every pre-import status as the picker', () => {
    expect(importPhaseFor('idle')).toBe('picker')
    expect(importPhaseFor('detecting')).toBe('picker')
    expect(importPhaseFor('ready')).toBe('picker')
  })
})
