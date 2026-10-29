/// <reference path="./chrome-browser-os.d.ts" />

/** Only opaque context/ref identifiers cross HTTP; secrets use the native API. */
export async function getTemporaryCredentialContext(): Promise<
  string | undefined
> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.browserOS?.getTemporaryCredentialContext !== 'function'
  )
    return undefined
  return new Promise((resolve) => {
    chrome.browserOS.getTemporaryCredentialContext((value) => {
      if (chrome.runtime.lastError) resolve(undefined)
      else resolve(value || undefined)
    })
  })
}

export async function clearTemporaryCredentials(
  conversationId: string,
): Promise<void> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.browserOS?.clearTemporaryCredentials !== 'function'
  )
    return
  return new Promise((resolve) => {
    chrome.browserOS.clearTemporaryCredentials(conversationId, () => {
      void chrome.runtime.lastError
      resolve()
    })
  })
}
