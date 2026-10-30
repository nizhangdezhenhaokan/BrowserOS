export const FINANCE_RAG_OBS_PREFIX =
  'http://25.75.5.105:30000/dwp-admin-file/download'

/** Only the query comes from the expert; the document service origin is fixed. */
export function financeRagDownloadUrl(suffix: unknown): string | undefined {
  if (
    typeof suffix !== 'string' ||
    !suffix.startsWith('?fileKey=') ||
    suffix.length > 16_384 ||
    /[\p{Cc}#<>\\]/u.test(suffix)
  )
    return undefined
  const url = new URL(`${FINANCE_RAG_OBS_PREFIX}${suffix}`)
  const keys = [...url.searchParams.keys()]
  const fileKey = url.searchParams.get('fileKey')
  if (
    keys.length !== 1 ||
    keys[0] !== 'fileKey' ||
    !fileKey?.trim() ||
    /\p{Cc}/u.test(fileKey)
  )
    return undefined
  // Encode Chinese and spaces once, preserving existing percent escapes.
  return url.href
}

export function withFinanceRagDownloadUrl(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const { download_url: _ignored, ...fields } = source
  const url = financeRagDownloadUrl(source.download_url_suffix)
  return { ...fields, ...(url ? { download_url: url } : {}) }
}
