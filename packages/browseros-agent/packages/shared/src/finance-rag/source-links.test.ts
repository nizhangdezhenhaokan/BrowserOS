import { describe, expect, it } from 'bun:test'
import {
  FINANCE_RAG_OBS_PREFIX,
  financeRagDownloadUrl,
  withFinanceRagDownloadUrl,
} from './source-links'

describe('finance RAG source links', () => {
  it('builds each URL from the fixed prefix and preserves encoded file keys', () => {
    expect(financeRagDownloadUrl('?fileKey=documents/a.pdf')).toBe(
      `${FINANCE_RAG_OBS_PREFIX}?fileKey=documents/a.pdf`,
    )
    const suffix =
      '?fileKey=docs/%E5%88%B6%E5%BA%A6%20%26%20%E6%8A%A5%E9%94%80.xlsx'
    expect(financeRagDownloadUrl(suffix)).toBe(
      `${FINANCE_RAG_OBS_PREFIX}${suffix}`,
    )
    const chinese = financeRagDownloadUrl('?fileKey=docs/差旅费 办法.pdf')
    if (!chinese) throw new Error('Expected a source URL')
    expect(new URL(chinese).searchParams.get('fileKey')).toBe(
      'docs/差旅费 办法.pdf',
    )
    expect(chinese).not.toContain('%25E5')
  })

  it('does not infer links from IDs or trust an upstream absolute URL', () => {
    const record = {
      file_name: 'a.pdf',
      file_id: '2103048839692328962',
      row_id: 'row-1',
      download_url: 'https://untrusted.test/a',
    }
    expect(withFinanceRagDownloadUrl(record)).not.toHaveProperty('download_url')
    expect(
      withFinanceRagDownloadUrl({
        ...record,
        download_url_suffix: '?fileKey=docs/a.pdf',
      }).download_url,
    ).toBe(`${FINANCE_RAG_OBS_PREFIX}?fileKey=docs/a.pdf`)
  })

  it.each([
    undefined,
    null,
    '',
    {},
    'https://untrusted.test/file',
    '//untrusted.test',
    '/other?fileKey=a',
    '?fileKey=',
    '?fileKey= ',
    '?fileKey=a&fileKey=b',
    '?fileKey=a&url=https://untrusted.test',
    '?fileKey=a#fragment',
    '?fileKey=a\r\nHeader:x',
    '?fileKey=a%00b',
    '?fileKey=a\\b',
  ])('omits invalid or missing suffix %j', (suffix) => {
    expect(financeRagDownloadUrl(suffix)).toBeUndefined()
  })
})
