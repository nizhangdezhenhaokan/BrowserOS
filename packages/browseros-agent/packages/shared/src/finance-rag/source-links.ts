/** Validate a supplied link without rebuilding, re-encoding or changing its query. */
export function financeRagDownloadUrl(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\//i.test(value) ||
    value.length > 16_384 ||
    /[\p{Cc}<>\\]/u.test(value)
  )
    return undefined
  try {
    const url = new URL(value)
    if (url.username || url.password) return undefined
    return value
  } catch {
    return undefined
  }
}

export function withFinanceRagDownloadUrl(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const { download_url: _suppliedUrl, ...fields } = source
  const url = financeRagDownloadUrl(source.download_url)
  return { ...fields, ...(url ? { download_url: url } : {}) }
}
