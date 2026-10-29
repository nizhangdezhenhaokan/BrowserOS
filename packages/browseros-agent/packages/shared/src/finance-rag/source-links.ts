/** The document service is fixed; retrieved data can supply only its query. */
export const FINANCE_RAG_OBS_PREFIX =
  'http://25.75.5.105:30000/dwp-admin-file/download'

export function financeRagDownloadUrl(suffix: unknown): string | undefined {
  if (
    typeof suffix !== 'string' ||
    !suffix.startsWith('?fileKey=') ||
    suffix.length > 16_384 ||
    /[\p{Cc}#\\]/u.test(suffix)
  )
    return undefined
  const url = new URL(`${FINANCE_RAG_OBS_PREFIX}${suffix}`)
  const keys = [...url.searchParams.keys()]
  const key = url.searchParams.get('fileKey')
  if (
    keys.length !== 1 ||
    keys[0] !== 'fileKey' ||
    !key?.trim() ||
    /\p{Cc}/u.test(key)
  )
    return undefined
  // URL encodes raw Chinese/spaces while preserving already escaped suffixes.
  return url.href
}

export function withFinanceRagDownloadUrl(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const { download_url: _untrustedUrl, ...fields } = source
  const url = financeRagDownloadUrl(source.download_url_suffix)
  return { ...fields, ...(url ? { download_url: url } : {}) }
}
