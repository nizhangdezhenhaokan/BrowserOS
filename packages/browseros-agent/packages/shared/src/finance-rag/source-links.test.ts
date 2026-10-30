import { describe, expect, it } from 'bun:test'
import {
  FINANCE_RAG_OBS_PREFIX,
  financeRagDownloadUrl,
  withFinanceRagDownloadUrl,
} from './source-links'

describe('finance RAG source links', () => {
  it.each([
    ['?fileKey=docs/制度.pdf', '?fileKey=docs/%E5%88%B6%E5%BA%A6.pdf'],
    ['?fileKey=docs/a%20%26%20b.pdf', '?fileKey=docs/a%20%26%20b.pdf'],
    ['?fileKey=docs/a b.pdf', '?fileKey=docs/a%20b.pdf'],
  ])('builds a fixed OBS link from suffix %s', (suffix, encoded) => {
    expect(financeRagDownloadUrl(suffix)).toBe(FINANCE_RAG_OBS_PREFIX + encoded)
    expect(
      withFinanceRagDownloadUrl({
        download_url: 'https://ignored.example/file.pdf',
        download_url_suffix: suffix,
      }),
    ).toEqual({
      download_url: FINANCE_RAG_OBS_PREFIX + encoded,
      download_url_suffix: suffix,
    })
  })

  it('never guesses from keys, IDs or names and ignores supplied download_url', () => {
    const source = {
      row_id: 'row-1',
      file_id: 1002,
      file_name: 'a.pdf',
      file_key: 'docs/a.pdf',
    }
    expect(withFinanceRagDownloadUrl(source)).toEqual(source)
    expect(
      withFinanceRagDownloadUrl({
        ...source,
        download_url: 'https://ignored.example/file.pdf',
      }),
    ).toEqual(source)
  })

  it.each([
    undefined,
    null,
    '',
    {},
    42,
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
    '?fileKey=',
    '?other=docs/a.pdf',
    '?fileKey=docs/a.pdf&redirect=evil',
    '?fileKey=docs/a.pdf&fileKey=other',
    '?fileKey=docs/a.pdf#fragment',
    '?fileKey=docs/a\r\nb.pdf',
    '?fileKey=docs/a%0Ab.pdf',
    '?fileKey=docs/a\\b.pdf',
    '?fileKey=<script>',
  ])('omits invalid or unsupported URL %j', (value) => {
    expect(financeRagDownloadUrl(value)).toBeUndefined()
    expect(
      withFinanceRagDownloadUrl({ file_name: 'a.pdf', download_url: value }),
    ).toEqual({ file_name: 'a.pdf' })
  })
})
