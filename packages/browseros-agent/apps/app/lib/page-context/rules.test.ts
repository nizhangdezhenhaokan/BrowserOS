import { describe, expect, it } from 'bun:test'
import { matchPrerequisitePage, prerequisitePageRules } from './rules'

describe('prerequisite page matching', () => {
  it('keeps origins separate from document paths in every configured rule', () => {
    for (const rule of prerequisitePageRules) {
      expect(new URL(rule.origin).origin).toBe(rule.origin)
    }
  })

  for (const rule of prerequisitePageRules) {
    const hash = rule.hashPath ? `#${rule.hashPath}` : ''
    const url = `${rule.origin}${rule.pathname}${hash}`
    it(`matches ${rule.id} with dynamic parameters on either side of the hash`, () => {
      for (const candidate of [
        url,
        `${rule.origin}${rule.pathname}?_d=123#${rule.hashPath}?_d=456`,
        `${url}?_d=new&filter=test`,
      ]) {
        expect(matchPrerequisitePage(candidate)?.id).toBe(rule.id)
      }
    })
    it(`rejects other origins, documents and hash paths for ${rule.id}`, () => {
      for (const candidate of [
        url.replace(
          /^https?:/,
          rule.origin.startsWith('https:') ? 'http:' : 'https:',
        ),
        url.replace(rule.origin, `${rule.origin}:8080`),
        url.replace(rule.origin, `${rule.origin}.evil.test`),
        `${rule.origin}${rule.pathname}other.html${hash}`,
        `${rule.origin}${rule.pathname}#/other`,
        `${url}/child`,
        `${url}/`,
        ...(rule.hashPath ? [url.split('#')[0]] : []),
      ])
        expect(matchPrerequisitePage(candidate)).toBeUndefined()
    })
  }
  it('fails closed for invalid URLs', () => {
    expect(matchPrerequisitePage('not a URL')).toBeUndefined()
    expect(matchPrerequisitePage('javascript:alert(1)')).toBeUndefined()
  })
})
