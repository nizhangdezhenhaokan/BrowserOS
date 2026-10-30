import { describe, expect, it } from 'bun:test'
import {
  financeRagDownloadUrl,
  withFinanceRagDownloadUrl,
} from './source-links'

describe('finance RAG source links', () => {
  it.each([
    'http://files.example.test/download?fileKey=docs/%E5%88%B6%E5%BA%A6.pdf',
    'https://files.example.test/download?fileKey=docs/a%20%26%20b.pdf&signature=a%2Fb%3D',
    'https://another.example.test/制度.pdf#page=2',
  ])('uses the complete URL verbatim: %s', (url) => {
    expect(financeRagDownloadUrl(url)).toBe(url)
    expect(
      withFinanceRagDownloadUrl({
        download_url: url,
        download_url_suffix: '?fileKey=wrong/file.pdf',
      }),
    ).toEqual({
      download_url: url,
      download_url_suffix: '?fileKey=wrong/file.pdf',
    })
  })

  it('does not construct URLs from suffixes, file keys, IDs or names', () => {
    const source = {
      row_id: 'row-1',
      file_id: 1002,
      file_name: 'a.pdf',
      file_key: 'docs/a.pdf',
      download_url_suffix: '?fileKey=docs/a.pdf',
    }
    expect(withFinanceRagDownloadUrl(source)).toEqual(source)
    expect(withFinanceRagDownloadUrl({ ...source, download_url: '' })).toEqual(
      source,
    )
  })

  it.each([
    undefined,
    null,
    '',
    {},
    42,
    '?fileKey=docs/a.pdf',
    '//files.example.test/a',
    '/docs/a.pdf',
    'javascript:alert(1)',
    'data:text/html,test',
    'ftp://files.example.test/a',
    'http://',
    'https://user:password@files.example.test/a',
    'https://files.example.test/a\r\nHeader:x',
    'https://files.example.test/a\\b',
    'https://files.example.test/<script>',
  ])('omits invalid or unsupported URL %j', (value) => {
    expect(financeRagDownloadUrl(value)).toBeUndefined()
    expect(
      withFinanceRagDownloadUrl({ file_name: 'a.pdf', download_url: value }),
    ).toEqual({ file_name: 'a.pdf' })
  })
})
